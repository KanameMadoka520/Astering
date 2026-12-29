<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount } from 'svelte'
	import { ArrowUpRight, ShieldCheck, Check } from '@lucide/svelte'
	import type { Session } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Lang } from '../board/types'
	import { suggestions, actions, batchEntries, explain, type Entry, type Action } from './model'
	import { inspect, perform, type Result } from './batch'
	import { invalidateDrive } from './service'
	import Modal from './Modal.svelte'
	let {
		session,
		nav,
		lang,
		action,
		items,
		categories,
		onclose,
	}: {
		session: Session
		nav?: Navigation
		lang: Lang
		action: Action
		items: Entry[]
		categories: string[]
		onclose: (reset: boolean, inspect?: Entry) => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let title = $derived(actions[action][zh ? 0 : 1])
	let rows = $state.raw<Entry[]>([])
	let results = $state<Result[]>([])
	let ready = $state.raw<number[]>([])
	let stage = $state<'checking' | 'review' | 'sending' | 'done'>('checking')
	let category = $state(''),
		confirmed = $state(false)
	let sent = $derived(
		results.filter(
			(r) => r.step === 'ok' || r.step === 'failed' || r.step === 'unknown' || r.step === 'protected',
		).length,
	)
	let successful = $derived(results.filter((r) => r.step === 'ok').length)
	let protectedCount = $derived(results.filter((r) => r.step === 'protected').length)
	let locked = $derived(stage === 'sending')
	$effect(() => nav?.guard(() => !locked))
	let validCategory = $derived(Array.from(category.trim()).length <= 120)
	let canSubmit = $derived(
		stage === 'review' && validCategory && ready.length > 0 && (action !== 'trash' || confirmed),
	)
	let names = $derived(
		zh
			? {
					pending: '等待检查',
					ready: '可操作',
					sending: '正在提交',
					checking: '检查引用…',
					protected: '已保护',
					failed: '未成功',
					ok: '已完成',
					unknown: '结果不明',
					skipped: '已跳过',
				}
			: {
					pending: 'Pending',
					ready: 'Ready',
					checking: 'Checking…',
					sending: 'Sending…',
					protected: 'Protected',
					failed: 'Failed',
					ok: 'Done',
					unknown: 'Unconfirmed',
					skipped: 'Skipped',
				},
	)
	const lifetime = new AbortController()
	let signal = $derived(AbortSignal.any([lifetime.signal, session.signal]))
	function update(i: number, r: Result) {
		results[i] = r
	}
	function close() {
		if (!locked) onclose(stage === 'done')
	}
	async function review() {
		try {
			ready = await inspect(session, signal, rows, update)
			if (!signal.aborted) stage = 'review'
		} catch {
			if (!signal.aborted) onclose(true)
		}
	}
	onMount(() => {
		rows = batchEntries(items)
		results = rows.map(() => ({ step: action === 'trash' ? 'pending' : 'ready' }))
		if (action === 'trash') void review()
		else {
			ready = rows.map((_, i) => i)
			stage = 'review'
		}
		return () => lifetime.abort()
	})
	async function run() {
		if (!canSubmit) return
		const owner = session
		const requestSignal = signal
		stage = 'sending'
		try {
			await perform(owner, requestSignal, rows, ready, action, category, update)
		} catch {
			if (requestSignal.aborted || owner !== session) return
			results = results.map((result) =>
				result.step === 'sending'
					? { step: 'unknown', reason: 'unknown' }
					: result.step === 'ready'
						? { step: 'skipped' }
						: result,
			)
		} finally {
			if (!requestSignal.aborted && owner === session) stage = 'done'
			void invalidateDrive(owner).catch(() => undefined)
		}
	}
</script>

<Modal {lang} {title} {locked} {close} kicker={'BATCH / ' + rows.length}>
	{#if stage === 'checking'}
		<p role="status">
			{zh ? '正在核实使用位置' : 'Checking references'} · {results.filter(
				(r) => r.step === 'ready' || r.step === 'protected',
			).length} / {rows.length}
		</p>
	{:else if stage === 'done'}
		<p role="status">
			{zh ? '已完成' : 'Done'}
			{successful} / {rows.length} · {zh ? '已保护' : 'Protected'}
			{protectedCount}
		</p>
		{#if successful + protectedCount < rows.length}<p class="notice">
				{zh
					? '有文件未成功或结果不明。请先核对刷新后的列表，需要时重新选择。'
					: 'Check the refreshed list before selecting failed or unconfirmed items again.'}
			</p>{/if}
	{:else if locked}
		<p role="status">{zh ? '已处理' : 'Processed'} {sent} / {rows.length}</p>
		<progress max={rows.length} value={sent}></progress>
	{:else}
		<p>
			{zh ? '可操作' : 'Ready'}
			{ready.length} / {rows.length} · {zh ? '已保护' : 'Protected'}
			{protectedCount}
		</p>
		{#if action === 'category'}
			<label class="field">
				{zh ? '新分类' : 'New category'}<input
					maxlength="240"
					list="drive-categories"
					aria-invalid={!validCategory}
					placeholder={zh ? '留空会清除现有分类' : 'Leave blank to remove the category'}
					bind:value={category}
				/>
			</label>
			{#if !validCategory}<p class="issue">
					{zh ? '分类最多 120 个字符。' : 'A category can have up to 120 characters.'}
				</p>{/if}
			<datalist id="drive-categories">
				{#each suggestions(categories, category) as text}<option value={text}></option>{/each}
			</datalist>
			{#if !category.trim()}<p class="hint">
					{zh ? '这将清除所选文件的分类。' : 'This will clear the category of all selected files.'}
				</p>{/if}
		{:else if action === 'trash'}
			<p class="notice">
				{zh
					? '有引用或未能核实的文件会跳过。移入回收站后仍然占用空间，可随时恢复。'
					: 'Files in use or not verified will be skipped. Trashed files still use storage and can be restored.'}
			</p>
		{/if}
	{/if}
	<ul>
		{#each rows as row, i (row.file_id)}
			{const result = $derived(results[i])}
			<li>
				<span class="row-name" dir="auto">{row.file.name}</span>
				<span class="step" data-status={result.step}>
					{#if result.step === 'protected'}<ShieldCheck size={16} />{:else if result.step === 'ok'}<Check
							size={16}
						/>{/if}
					{names[result.step]}{result.count ? ' · ' + result.count : ''}
					{#if !locked && stage !== 'checking' && result.step === 'protected'}
						<button class="action" onclick={() => onclose(true, row)}>
							{zh ? '详情' : 'Details'}<ArrowUpRight size={14} />
						</button>
					{/if}
				</span>
				{#if result.reason}<small class="hint">{explain(result.reason, lang)}</small>{/if}
			</li>
		{/each}
	</ul>
	{#snippet footer()}
		{#if action === 'trash' && stage === 'review' && ready.length}
			<label class="check">
				<input type="checkbox" bind:checked={confirmed} />{zh
					? '仅回收已核实无引用的文件'
					: 'Move only verified, unused files to trash'}
			</label>
		{/if}
		<button class="action frame" disabled={locked} onclick={close}>
			{stage === 'done' ? (zh ? '完成' : 'Done') : localize('misc.cancel', zh ? '取消' : 'Cancel')}
		</button>
		{#if stage !== 'done' && ready.length}
			<button class={['action', action === 'trash' ? 'danger' : 'solid']} disabled={!canSubmit} onclick={run}>
				{zh ? '确认' : 'Confirm '}
				{title} · {ready.length}
			</button>
		{/if}
	{/snippet}
</Modal>

<style>
	p {
		margin: 0 0 10px;
	}
	ul {
		list-style: none;
		padding: 0;
		margin: 16px 0 0;
	}
	li {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 4px 8px;
		padding: 8px 0;
		min-height: 44px;
		border-top: 1px solid var(--dim);
	}
	.row-name {
		flex: 1 1 9rem;
	}
	.step {
		color: var(--muted);
		font-size: 0.813rem;
		display: flex;
		gap: 4px;
		align-items: center;
	}
	.step[data-status='ok'] {
		color: var(--success);
	}
	.step[data-status='failed'],
	.step[data-status='unknown'] {
		color: var(--error);
	}
	.step[data-status='protected'] {
		color: var(--warn);
	}
	.step button {
		color: var(--blue);
	}
	.check {
		flex-basis: 100%;
	}
	small {
		flex-basis: 100%;
	}
</style>
