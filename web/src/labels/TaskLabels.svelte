<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { shortcut } from '../board/shortcut'
	import OnDemand from '../tasks/OnDemand.svelte'
	import { Plus, Tags, X, Check, ChevronRight, ChevronLeft } from '@lucide/svelte'
	import { tick } from 'svelte'
	import { safeColor } from '../board/cards'
	import type { Lang, Task } from '../board/types'
	import type { Session } from '../core/session'
	import { lookup, assign, defaultLabelColor, save } from './data'
	let { session, lang, task, writable }: { session: Session; lang: Lang; task: Task; writable: boolean } =
		$props()
	let zh = $derived(lang === 'zh-CN')
	let open = $state(false),
		page = $state(1),
		input = $state(''),
		q = $state(''),
		busy = $state(false),
		error = $state('')
	let search = $state<HTMLInputElement>()
	let choices = $state<HTMLDivElement>()
	let ids = $derived(new Set((task.labels ?? []).map((l) => l.id)))
	$effect(() => {
		if (!open || !writable) return
		const term = input.trim()
		if (term === q) return
		const timer = setTimeout(() => {
			page = 1
			q = term
		}, 175)
		return () => clearTimeout(timer)
	})

	function navigate(event: KeyboardEvent) {
		if (
			event.isComposing ||
			event.keyCode === 229 ||
			event.shiftKey ||
			event.metaKey ||
			event.altKey ||
			event.ctrlKey
		)
			return
		const direction = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
		if (!direction && event.key !== 'Escape') return
		const buttons = Array.from(choices?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [])
		const index = buttons.findIndex((button) => button === event.currentTarget)
		if (!direction && index < 0) return
		const next = index < 0 ? buttons.at(direction === 1 ? 0 : -1) : (buttons[index + direction] ?? search)
		const target = direction ? next : search
		if (!target) return
		event.preventDefault()
		event.stopPropagation()
		target.focus()
	}
	function choose(id?: number) {
		if (busy) return
		search?.focus()
		search?.select()
		void update(id)
	}
	async function update(id?: number) {
		if (busy || !writable || (id === undefined && session.guest)) return
		busy = true
		error = ''
		let created = false
		try {
			if (id === undefined) {
				id = (await save(session, { title: q, hex_color: defaultLabelColor, description: '' })).id
				created = true
			}
			await assign(session, task, id!, created || !ids.has(id))
		} catch {
			error = created
				? zh
					? '标签已创建。请检查任务是否已添加。'
					: 'Label created. Check whether it was applied.'
				: zh
					? '未能确认修改。请刷新后核对。'
					: 'Could not confirm changes. Reload to check.'
		} finally {
			busy = false
		}
	}
</script>

{#if writable || ids.size}
	<div class="applied">
		<Tags size={16} /> <strong>{localize('label.title', zh ? '标签' : 'Labels')}</strong>
		{#each task.labels ?? [] as label (label.id)}
			<span style:--swatch={safeColor(label.hex_color)}>
				{label.title}
				{#if writable}<button
						class="icon-key"
						aria-label={(zh ? '移除标签 ' : 'Unlink label ') + label.title}
						disabled={busy}
						onclick={() => update(label.id)}
					>
						<X size={14} />
					</button>{/if}
			</span>
		{/each}
		{#if writable}<button
				class="action"
				{@attach shortcut('labels')}
				aria-expanded={open}
				onclick={async () => {
					open = !open
					if (open) {
						await tick()
						search?.focus()
					}
				}}
			>
				{#if open}<X size={15} />{localize('misc.close', zh ? '收起' : 'Close')}{:else}<Plus size={15} />{zh
						? '添加标签'
						: 'Add label'}{/if}
			</button>{/if}
	</div>
	{#if open && writable}
		<div class="picker">
			<input
				bind:this={search}
				bind:value={input}
				type="search"
				maxlength="250"
				aria-label={zh ? '搜索标签' : 'Find labels'}
				onkeydown={navigate}
				placeholder={session.guest
					? zh
						? '查找已有标签'
						: 'Find an existing label'
					: zh
						? '搜索或输入新标签名'
						: 'Find or name a new label'}
			/>
			<OnDemand options={() => lookup(session, q, page)}>
				{#snippet children(tags)}
					{#if tags.isError}<button class="action" onclick={() => tags.refetch()}>
							{zh ? '读取失败，重试' : 'Could not load. Retry'}
						</button>
					{:else if tags.isPending || q !== input.trim()}<p role="status">
							{zh ? '查找标签中…' : 'Finding labels…'}
						</p>
					{:else}
						<div class="choices" bind:this={choices}>
							{#each tags.data.items ?? [] as tag (tag.id)}
								<button
									class="action"
									style:--swatch={safeColor(tag.hex_color)}
									aria-pressed={ids.has(tag.id)}
									disabled={busy}
									onkeydown={navigate}
									onclick={() => choose(tag.id)}
								>
									{#if ids.has(tag.id)}<Check size={14} />{/if}{tag.title}
								</button>
							{/each}
							{#if !tags.data.total}
								{#if session.guest}<p role="status">
										{zh ? '共享链接不能创建新标签。' : 'New labels cannot be created from a shared link.'}
									</p>{:else if q}<button
										class="action solid"
										disabled={busy}
										onkeydown={navigate}
										onclick={() => choose()}
									>
										<Plus size={15} />{zh ? '创建并添加' : 'Create and add'} “{q}”
									</button>
								{:else}<p>
										{zh ? '输入名称就能创建第一个标签。' : 'Type a name to create your first label.'}
									</p>{/if}
							{/if}
						</div>
						{#if (tags.data.total_pages ?? 0) > 1 || page > 1}
							<button
								class="icon-key"
								disabled={page === 1}
								aria-label={localize('misc.previous', zh ? '上一页' : 'Previous')}
								onclick={() => page--}
							>
								<ChevronLeft size={16} />
							</button>{page}
							<button
								class="icon-key"
								disabled={page >= (tags.data.total_pages ?? 1)}
								aria-label={localize('misc.next', zh ? '下一页' : 'Next')}
								onclick={() => page++}
							>
								<ChevronRight size={16} />
							</button>
						{/if}
					{/if}
				{/snippet}
			</OnDemand>
		</div>
	{/if}
	{#if error}<p class="issue" role="alert">{error}</p>{/if}
{/if}

<style>
	.applied,
	.choices {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		align-items: center;
		margin-block: 8px;
		font-size: 0.86rem;
	}
	span,
	.choices .action {
		display: inline-flex;
		align-items: center;
		background: var(--paper);
		border: 1px solid var(--line);
		border-left: 4px solid var(--swatch, var(--muted));
		padding-inline: 8px 4px;
		max-width: 100%;
		overflow-wrap: anywhere;
		white-space: normal;
		min-height: 32px;
	}
	.choices .action[aria-pressed='true'] {
		background: var(--ink);
		color: var(--paper);
	}
	.icon-key {
		flex: none;
	}
	.picker {
		border: 1px solid var(--line);
		padding: 10px;
	}
	input {
		padding: 9px;
		width: 100%;
		background: var(--paper);
		border: 1px solid var(--line);
		font-size: 1rem;
		color: var(--ink);
	}
</style>
