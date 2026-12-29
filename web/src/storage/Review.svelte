<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount, tick } from 'svelte'
	import { ArrowRight, CircleCheck, Info, ShieldAlert } from '@lucide/svelte'
	import { inspect, execute } from './service'
	import { size, formatDate } from '../drive/model'
	import { zoneFor } from '../history/dates'
	import { invalidateDrive } from '../drive/service'
	import Modal from '../drive/Modal.svelte'
	import Usage from './Usage.svelte'
	import { good, key, labels, reason, type Context, type Selection, type Outcome } from './model'
	let {
		nav,
		session,
		lang,
		selection,
		close,
		changed,
	}: Context & { selection: Selection[]; close: () => void; changed: () => void } = $props()
	let zh = $derived(lang === 'zh-CN')
	let zone = $derived(zoneFor(session.user.settings?.timezone))
	let stage = $state<'loading' | 'ready' | 'confirm' | 'processing' | 'done' | 'error'>('loading')
	let reviewed = $state.raw<Awaited<ReturnType<typeof inspect>>>()
	let rows = $derived(reviewed?.rows ?? [])
	let ok = $derived(rows.filter((item) => item.allowed))
	let permit = $derived(!!ok.length && ok.some((item) => item.action === 'purge' || item.action === 'delete'))
	let action = $derived(selection[0]!.action)
	let locked = $derived(stage === 'processing')
	let title = $derived(
		locked
			? zh
				? '正在清理'
				: 'Cleaning up'
			: stage === 'done'
				? zh
					? '清理结果'
					: 'Results'
				: stage === 'confirm'
					? zh
						? '确认永久删除'
						: 'Confirm deletion'
					: zh
						? '核对清单'
						: 'Review cleanup',
	)
	let answer = $state(false),
		typed = $state(''),
		expired = $state(false),
		paused = $state(false),
		planned = $state(0)
	let receipts = $state.raw<Outcome[]>([])
	let completed = $derived(receipts.filter(good).length)
	let reclaimed = $derived(receipts.reduce((n, r) => n + r.freed_bytes, 0))
	let first = $state<HTMLInputElement>(),
		main = $state<HTMLElement>(),
		done = $state<HTMLButtonElement>()
	let controller = new AbortController()
	function reset() {
		typed = ''
		answer = false
	}
	function top() {
		tick().then(() => {
			const target = first ?? done
			main?.scrollIntoView({ block: 'start' })
			target?.focus({ preventScroll: true })
		})
	}
	async function load() {
		if (locked) return
		controller.abort()
		controller = new AbortController()
		const { signal } = controller
		reviewed = undefined
		receipts = []
		reset()
		stage = 'loading'
		expired = false
		paused = false
		planned = 0
		try {
			const result = await inspect(session, selection, signal)
			if (signal.aborted) return
			reviewed = result
			expired = result.expires <= Date.now()
			stage = 'ready'
		} catch {
			if (!signal.aborted) stage = 'error'
		}
	}
	$effect(() => {
		if (!reviewed || !(stage === 'ready' || stage === 'confirm')) return
		const stop = reviewed.expires
		const timer = setTimeout(() => (expired = true), Math.max(0, stop - Date.now()))
		return () => clearTimeout(timer)
	})
	onMount(() => {
		const leave = nav.guard(() => !locked)
		void load()
		return () => {
			leave()
			controller.abort()
			reviewed = undefined
		}
	})
	async function proceed() {
		if (locked || expired || !reviewed || !ok.length || !['ready', 'confirm'].includes(stage)) return
		if (Date.now() >= reviewed.expires) {
			expired = true
			return
		}
		if (permit) {
			if (stage === 'ready') {
				stage = 'confirm'
				top()
				return
			}
			if (!answer || typed !== 'DELETE') return
		}
		const { signal } = controller
		const accepted = ok
		planned = accepted.length
		stage = 'processing'
		reset()
		top()
		try {
			for (const item of accepted) {
				if (signal.aborted || session.signal.aborted || paused || Date.now() >= reviewed.expires) break
				const receipt = await execute(session, item, signal)
				receipts = [...receipts, receipt]
				// Never replay a destructive request after an ambiguous acknowledgment.
				if (receipt.status === 'unknown') break
			}
		} catch {
			// A closed session aborts the current request. Never issue more requests
			// under a different identity, or replace unknown results with success.
			if (signal.aborted || session.signal.aborted) return
		} finally {
			if (!signal.aborted && !session.signal.aborted) {
				stage = 'done'
				reviewed = undefined
				changed()
				void invalidateDrive(session)
				top()
			}
		}
	}
</script>

<Modal {title} {lang} {locked} {close} kicker="A / PERSONAL STORAGE">
	<section class="review" bind:this={main}>
		{#if stage === 'loading'}
			<p role="status">
				{zh ? '正在核对版本、所有权和使用位置…' : 'Checking versions, ownership and usage…'}
			</p>
		{:else if stage === 'error'}
			<p role="alert">
				{zh ? '预览不可用。尚未执行任何清理。' : 'Could not load preview. Nothing was cleaned.'}
			</p>
		{:else if stage === 'processing' || stage === 'done'}
			<div class="estimate" role="status">
				<strong>{size(reclaimed)}</strong>
				<span>
					{zh ? '已确认释放' : 'Verified freed'} · {zh ? '已完成' : 'Done'}
					{completed} / {planned}
					{#if selection.length > planned}
						· {zh ? '预览时保留' : 'Excluded at review'} {selection.length - planned}
					{/if}
				</span>
			</div>
			{#if locked}
				<progress aria-label={title} max={planned} value={receipts.length}></progress>
				<p>
					{paused
						? zh
							? '完成当前项后停止。'
							: 'Stopping after the current item.'
						: zh
							? '逐项核实并执行，请勿关闭页面。'
							: 'Checking each item. Keep this page open.'}
				</p>
			{/if}
			{#if !locked && receipts.length < planned}<p role="alert">
					{zh
						? `操作提前停止，还有 ${planned - receipts.length} 项未处理。请刷新清单，核对结果后重新选择。`
						: `Stopped early with ${planned - receipts.length} left. Refresh and verify results before selecting again.`}
				</p>{/if}
			{#each receipts as receipt (key(receipt))}
				<article>
					<div><bdi>{receipt.name}</bdi><small>{size(receipt.freed_bytes)}</small></div>
					{#if good(receipt)}
						<span>
							<CircleCheck size={15} />{receipt.status === 'already_done'
								? zh
									? '之前已完成'
									: 'Already done'
								: zh
									? '已完成'
									: 'Completed'}
						</span>
						{#if !receipt.bytes_complete}<small>
								{zh ? '部分占用仍未核实。' : 'Some bytes could not be verified.'}
							</small>{/if}
					{:else}
						<span class="stop"><ShieldAlert size={15} />{reason(receipt.reason, zh)}</span>
					{/if}
				</article>
			{/each}
		{:else}
			<div class="estimate">
				<strong>{size(reviewed?.total)}</strong>
				<span>
					{zh ? '预计释放' : 'Estimated freed'} · {zh ? '可执行' : 'Ready'}
					{ok.length} / {rows.length}
				</span>
			</div>
			<p><b>{labels[action][zh ? 0 : 1]}</b> · {labels[action][zh ? 2 : 3]}</p>
			{#if expired}<p class="stop" role="alert">
					{zh ? '预览已到期，请重新核对。' : 'Preview expired. Review again.'}
				</p>
			{:else if ok.length && reviewed}
				{const validUntil = $derived(new Date(reviewed.expires).toISOString())}
				<p class="expiry">
					<span>{zh ? '确认有效至' : 'Review valid until'}</span>
					<time datetime={validUntil}>{formatDate(validUntil, lang, zone, true)} · <bdi>{zone}</bdi></time>
				</p>{/if}
			{#if stage === 'confirm'}
				<label class="statement">
					<input type="checkbox" bind:this={first} bind:checked={answer} />
					{zh
						? '我已逐项核对，了解所选的 ' + ok.length + ' 项删除后无法恢复。'
						: ok.length === 1
							? 'I reviewed this item and understand deletion is permanent.'
							: 'I reviewed these ' + ok.length + ' items and understand deletion is permanent.'}
				</label>
				<label class="proof">
					{zh ? '输入 DELETE 确认' : 'Type DELETE to confirm'}<input
						type="text"
						autocomplete="off"
						spellcheck="false"
						bind:value={typed}
					/>
				</label>
			{:else if !ok.length}
				<p class="stop">
					{zh
						? '没有符合条件的项目。请先处理下面标明的问题。'
						: 'No eligible items. Check the reasons below.'}
				</p>
			{:else if ok.length !== rows.length}
				<p class="stop">
					{zh ? '只处理标记为可执行的项目，其余内容保持不变。' : 'Only eligible items will change.'}
				</p>
			{/if}
			{#each rows as row (key(row))}
				{#if stage !== 'confirm' || row.allowed}
					<article>
						<div><bdi>{row.name || '#' + row.id}</bdi><small>{size(row.bytes)}</small></div>
						{#if row.allowed}
							<span>
								<CircleCheck size={15} />{zh ? '可执行' : 'Eligible'} · {zh ? '预计释放' : 'Est. freed'}
								{size(row.expected_freed_bytes)}
							</span>
						{:else}
							<span class="stop"><Info size={15} />{reason(row.reason, zh)}</span>
							{#if row.usages?.length}<Usage {lang} {nav} rows={row.usages} />{/if}
						{/if}
					</article>
				{/if}
			{/each}
		{/if}
	</section>
	{#snippet footer()}
		{#if locked}
			<button class="action" disabled={paused} onclick={() => (paused = true)}>
				{zh ? '停止后续操作' : 'Stop after this item'}
			</button>
		{:else if stage === 'done'}
			<button class="action solid" bind:this={done} onclick={close}>{zh ? '完成' : 'Done'}</button>
		{:else}
			{#if stage === 'confirm' && !expired}
				<button
					class="action"
					onclick={() => {
						stage = 'ready'
						reset()
						top()
					}}
				>
					{zh ? '上一步' : 'Back'}
				</button>
			{:else}
				<button class="action" onclick={close}>{localize('misc.cancel', zh ? '取消' : 'Cancel')}</button>
			{/if}
			{#if expired || stage === 'error'}
				<button class="action solid" onclick={load}>{zh ? '重新预览' : 'Review again'}</button>
			{:else if stage === 'confirm'}
				<button class="action erase" disabled={!answer || typed !== 'DELETE'} onclick={proceed}>
					{zh ? '永久删除' : 'Delete permanently'} · {ok.length}
				</button>
			{:else if ok.length}
				<button class="action solid" onclick={proceed}>
					{permit ? (zh ? '继续确认' : 'Review deletion') : zh ? '确认清理' : 'Confirm cleanup'} · {ok.length}<ArrowRight
						size={14}
					/>
				</button>
			{/if}
		{/if}
	{/snippet}
</Modal>

<style>
	.review {
		font-size: 0.92rem;
		line-height: 1.55;
		overflow-wrap: anywhere;
	}
	.review bdi {
		font-weight: 680;
	}
	.estimate {
		background: var(--ink);
		color: var(--surface);
		padding: 13px 15px;
		display: grid;
		gap: 4px;
	}
	.estimate strong {
		font: 670 1.8rem var(--mono);
	}
	.estimate span,
	.expiry {
		font-size: 0.8rem;
	}
	.expiry {
		color: var(--muted);
		display: flex;
		flex-wrap: wrap;
		gap: 0 6px;
	}
	article {
		display: grid;
		gap: 6px;
		border-top: 1px solid var(--line);
		padding-block: 10px;
	}
	article div {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		gap: 10px;
	}
	article div small {
		flex: none;
		font: 680 0.78rem var(--mono);
	}
	article span,
	.statement {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 0.84rem;
	}
	article span :global(svg) {
		flex: none;
	}
	.stop {
		color: var(--error);
	}
	progress {
		width: 100%;
		margin-top: 12px;
		accent-color: var(--blue);
	}
	.statement {
		cursor: pointer;
		align-items: flex-start;
		font-weight: 600;
		line-height: 1.55;
	}
	input[type='checkbox'] {
		width: 18px;
		height: 18px;
		flex-shrink: 0;
		margin: 1px 3px;
		accent-color: var(--blue);
	}
	.proof {
		display: grid;
		gap: 5px;
		margin: 12px 0;
	}
	.proof input {
		min-width: 0;
		background: var(--surface);
		color: inherit;
		border: 1px solid var(--ink);
		padding: 9px;
		font: 1rem var(--mono);
	}
	.erase {
		color: #fff;
		background: #b12222;
	}
	.erase:hover {
		background: #971c1c;
	}
</style>
