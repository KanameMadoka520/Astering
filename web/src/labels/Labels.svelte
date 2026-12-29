<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { openView } from '../core/viewLoader'
	import {
		Search,
		Plus,
		ChevronLeft,
		ChevronRight,
		ChevronDown,
		Tag,
		ArrowUpRight,
		Trash2,
		X,
	} from '@lucide/svelte'
	import { tick } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import * as api from '@sdk/sdk.gen'
	import type { LabelReadBody } from '@sdk/types.gen'
	import type { Lang } from '../board/types'
	import type { Navigation } from '../core/navigation.svelte'
	import { Failure, type Session } from '../core/session'
	import { safeColor } from '../board/cards'
	import { defaultLabelColor, lookup, remove, save } from './data'
	import Palette from '../editor/Palette.svelte'
	import Document from '../editor/Document.svelte'
	import Issue from '../shell/Issue.svelte'

	let { session, lang, nav }: { session: Session; lang: Lang; nav: Navigation } = $props()
	let zh = $derived(lang === 'zh-CN')
	let title = $derived(localize('label.title', zh ? '标签' : 'Labels'))
	let filter = $state(''),
		q = $state(''),
		page = $state(1),
		selected = $state(0),
		editing = $state(false),
		draft = $state(''),
		color = $state(''),
		description = $state(''),
		confirm = $state(false),
		busy = $state(false),
		error = $state(''),
		discard = $state(false)
	let source = $state.raw<LabelReadBody>()
	let creating = $derived(nav.url.pathname === '/labels/new')
	let modal: HTMLDialogElement
	let searchBox: HTMLInputElement
	let name = $state<HTMLInputElement>()
	$effect(() => {
		const term = filter.trim()
		const timer = setTimeout(() => {
			page = 1
			q = term
		}, 175)
		return () => clearTimeout(timer)
	})
	const list = createQuery(() => lookup(session, q, page))
	const detail = createQuery(() => ({
		queryKey: ['labels', 'entry', selected],
		enabled: selected > 0,
		staleTime: 0,
		queryFn: async ({ signal }) =>
			(await api.labelsRead({ client: session.client, path: { id: selected }, signal })).data,
	}))
	let changed = $derived(
		editing &&
			((source?.title ?? '') !== draft ||
				(source ? (source.hex_color ?? '') : defaultLabelColor) !== color ||
				(source?.description ?? '') !== description),
	)
	let canSave = $derived(!busy && !discard && !!draft.trim() && changed)
	function edit(label?: LabelReadBody) {
		source = label
		draft = label?.title ?? ''
		description = label?.description ?? ''
		color = label ? (label.hex_color ?? '') : defaultLabelColor
		error = ''
		discard = false
		confirm = false
		editing = true
		if (matchMedia('(min-width: 770px)').matches) void tick().then(() => name?.focus())
	}
	$effect(() => {
		if (creating) {
			edit()
			selected = 0
			modal.showModal()
		} else if (!selected) modal.close()
	})
	function open(id: number) {
		selected = id
		editing = false
		confirm = false
		error = ''
		discard = false
		modal.showModal()
	}
	function openTasks(event: MouseEvent & { currentTarget: HTMLAnchorElement }) {
		if (event.button !== 0 || event.shiftKey || event.metaKey || event.altKey || event.ctrlKey) return
		event.preventDefault()
		nav.go(event.currentTarget.href)
	}
	function saveOnEnter(event: KeyboardEvent) {
		if (
			event.key !== 'Enter' ||
			event.isComposing ||
			event.keyCode === 229 ||
			event.shiftKey ||
			event.metaKey ||
			event.altKey ||
			event.ctrlKey
		)
			return
		event.preventDefault()
		if (canSave) void commit()
	}
	function dismiss() {
		if (busy) return
		if (changed && !discard) {
			discard = true
			return
		}
		close()
	}
	function close() {
		if (creating) nav.go('/labels', true)
		selected = 0
		editing = false
		error = ''
		source = undefined
		draft = ''
		description = ''
		modal.close()
	}
	async function commit() {
		if (busy || (!confirm && !canSave)) return
		busy = true
		error = ''
		try {
			if (confirm) {
				if (detail.data?.max_permission !== 2) return
				await remove(session, selected)
				if (page > 1 && !list.data?.items?.length) page--
			} else {
				const result = await save(session, { title: draft.trim(), hex_color: color, description }, source)
				if (!source) {
					filter = result.title ?? ''
					page = 1
					q = filter.trim()
				}
			}
			close()
		} catch (e) {
			error =
				e instanceof Failure && e.status === 409
					? zh
						? '标签已更新。请复制你的改动，再重新打开核对。'
						: 'Label changed. Copy your changes and reopen to compare.'
					: e instanceof Failure && e.status === 403
						? zh
							? '当前账号无权更改此标签。'
							: 'You cannot change this label.'
						: zh
							? '未能确认修改。请刷新后核对。'
							: 'Could not confirm changes. Reload to check.'
		} finally {
			busy = false
		}
	}
</script>

<div class="sheet">
	<div class="frame">
		<header>
			<div>
				<span class="digits">AST / INDEX</span>
				<h1>{title} <small class="digits">{list.data?.total ?? '–'}</small></h1>
			</div>
			<button class="action solid" onclick={() => nav.go('/labels/new')}>
				<Plus size={18} />{localize('label.create.header', zh ? '新建标签' : 'New label')}
			</button>
		</header>
		<div class="tools">
			<label>
				<Search size={16} /><input
					bind:this={searchBox}
					type="search"
					aria-label={zh ? '搜索标签' : 'Find labels'}
					placeholder={zh ? '搜索名称、描述或编号' : 'Find by name, description or ID'}
					bind:value={filter}
				/>
			</label>
			<div>
				<button
					class="icon-key"
					disabled={page <= 1}
					onclick={() => page--}
					aria-label={localize('misc.previous', zh ? '上一页' : 'Previous page')}
				>
					<ChevronLeft size={17} />
				</button>
				<span class="digits">{page} / {list.data ? Math.max(page, list.data.total_pages ?? 1) : '–'}</span>
				<button
					class="icon-key"
					disabled={page >= (list.data?.total_pages ?? 0)}
					onclick={() => page++}
					aria-label={localize('misc.next', zh ? '下一页' : 'Next page')}
				>
					<ChevronRight size={17} />
				</button>
			</div>
		</div>
		{#if list.isError}<Issue {lang} error={list.error} retry={() => list.refetch()} />
		{:else if list.isPending || q !== filter.trim()}<p role="status">
				{zh ? '正在查找标签…' : 'Looking up labels…'}
			</p>
		{:else if !list.data.items?.length}
			<p>
				{q
					? zh
						? '找不到匹配的标签。'
						: 'No labels found.'
					: zh
						? '还没有标签。可以用标签把不同项目的任务归到一起。'
						: 'Use a label to group tasks across projects.'}
			</p>
			{#if q}<button
					class="action"
					onclick={() => {
						filter = ''
						searchBox.focus()
					}}
				>
					{zh ? '清除搜索' : 'Clear search'}
				</button>{/if}
		{:else}
			<div class="grid">
				{#each list.data.items as tag (tag.id)}
					<div class="ticket" style:--paint={safeColor(tag.hex_color)}>
						<button class="tag-detail" onclick={() => open(tag.id!)} aria-label={tag.title}>
							<span class="ref">
								<span class="digits">#{String(tag.id).padStart(4, '0')}</span><ChevronDown size={16} />
							</span>
							<strong dir="auto">{tag.title}</strong>
							<span class="owner">{tag.created_by?.name || tag.created_by?.username}</span>
						</button>
						<a
							href={'/?labels=' + tag.id}
							aria-label={(zh ? '查看待办任务 · ' : 'View open tasks · ') + tag.title}
							onclick={openTasks}
						>
							{zh ? '查看待办任务' : 'View open tasks'}<ArrowUpRight size={15} />
						</a>
					</div>
				{/each}
			</div>
		{/if}
	</div>
</div>
<dialog
	bind:this={modal}
	aria-label={title}
	oncancel={(e) => {
		e.preventDefault()
		dismiss()
	}}
>
	<header>
		<h2>
			<Tag size={20} />{editing
				? source
					? localize('label.edit.header', zh ? '编辑标签' : 'Edit label')
					: localize('label.create.header', zh ? '新建标签' : 'New label')
				: title}
		</h2>
		<button
			class="icon-key"
			disabled={busy}
			aria-label={localize('misc.close', zh ? '关闭' : 'Close')}
			onclick={dismiss}
		>
			<X size={18} />
		</button>
	</header>
	{#if editing}
		<label>
			{localize('label.attributes.title', zh ? '名称' : 'Name')}<input
				type="text"
				bind:this={name}
				bind:value={draft}
				maxlength="250"
				disabled={busy}
				onkeydown={saveOnEnter}
			/>
		</label>
		<Palette {lang} bind:color name={localize('label.attributes.color', zh ? '颜色' : 'Color')} />
		<p>{localize('label.attributes.description', zh ? '描述' : 'Description')}</p>
		{#await openView('editor/Editor', () => import('../editor/Editor.svelte'))}
			<p role="status">{zh ? '正在准备编辑器…' : 'Loading editor…'}</p>
		{:then page}
			<page.default
				{lang}
				label={localize('label.attributes.description', zh ? '描述' : 'Description')}
				initial={description}
				disabled={busy}
				change={(value) => (description = value)}
			/>
		{:catch}
			<p class="issue">{zh ? '无法打开编辑器，请检查网络。' : 'Check your connection to load the editor.'}</p>
		{/await}
		{#if discard}
			<p role="alert">{zh ? '放弃未保存的更改？' : 'Discard unsaved changes?'}</p>
			<footer>
				<button class="action" onclick={() => (discard = false)}>
					{zh ? '继续编辑' : 'Keep editing'}
				</button><button class="action solid" onclick={close}>{zh ? '放弃' : 'Discard'}</button>
			</footer>
		{:else}
			<footer>
				<button class="action" disabled={busy} onclick={dismiss}>
					{localize('misc.cancel', zh ? '取消' : 'Cancel')}
				</button><button class="action primary" disabled={!canSave} onclick={commit}>
					{busy
						? localize('misc.saving', zh ? '保存中…' : 'Saving…')
						: localize('misc.save', zh ? '保存' : 'Save')}
				</button>
			</footer>
		{/if}
	{:else if selected}
		{#if detail.isError}<Issue {lang} error={detail.error} retry={() => detail.refetch()} />
		{:else if !detail.data || detail.isFetching}<p role="status">
				{localize('misc.loading', zh ? '正在读取…' : 'Loading…')}
			</p>
		{:else}
			<h3 style:--paint={safeColor(detail.data.hex_color)}>{detail.data.title}</h3>
			<Document html={detail.data.description ?? ''} />
			<p class="owner">
				{localize('task.attributes.createdBy', zh ? '创建者' : 'Created by')} · {detail.data.created_by
					?.name || detail.data.created_by?.username}
			</p>
			{#if detail.data.max_permission === 2}
				{#if confirm}
					<p role="alert">
						{zh
							? '删除后，所有使用该标签的任务都会移除它，任务本身保留。'
							: 'This removes the label from all tasks. The tasks will be kept.'}
					</p>
					<footer>
						<button class="action" disabled={busy} onclick={() => (confirm = false)}>
							{localize('misc.cancel', zh ? '取消' : 'Cancel')}
						</button>
						<button class="action solid" disabled={busy} onclick={commit}>
							{zh ? '确认删除' : 'Delete now'}
						</button>
					</footer>
				{:else}
					<footer>
						<button class="action" onclick={() => (confirm = true)}>
							<Trash2 size={16} />{localize('misc.delete', zh ? '删除' : 'Delete')}
						</button><button class="action solid" onclick={() => edit(detail.data)}>
							{localize('label.edit.header', zh ? '编辑标签' : 'Edit label')}
						</button>
					</footer>
				{/if}
			{/if}
		{/if}
	{/if}
	{#if error}<p class="issue" role="alert">{error}</p>{/if}
</dialog>

<style>
	.sheet {
		flex: 1;
		overflow: auto;
		padding: clamp(12px, 3vw, 44px);
		background-image: radial-gradient(var(--line) 0.6px, transparent 0.6px);
		background-size: 18px 18px;
	}
	.frame {
		max-width: 1390px;
		margin: auto;
	}
	header,
	footer,
	.ref,
	h2,
	.tools,
	.tools div,
	.tools label {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}
	header {
		border-top: 5px solid var(--ink);
		border-bottom: 1px solid var(--ink);
		padding: 10px 0;
	}
	h1,
	h2 {
		margin: 0;
		font: 800 clamp(1.7rem, 4vw, 3rem)/1.2 var(--display);
	}
	h2 {
		font-size: 1.28rem;
	}
	h3 {
		font-size: 1.4rem;
		border-left: 7px solid var(--paint, var(--ink));
		padding-left: 12px;
	}
	.digits,
	.owner,
	.ref {
		font-size: 0.82rem;
		color: var(--muted);
	}
	.tools {
		margin: 14px 0;
		flex-wrap: wrap;
	}
	.tools label {
		flex: 1;
		min-width: min(210px, 100%);
		background: var(--surface);
		padding: 0 10px;
		border: 1px solid var(--line);
		border-bottom-color: var(--ink);
	}
	input {
		padding: 10px;
		width: 100%;
		font-size: 1rem;
		color: var(--ink);
		background: transparent;
		min-width: 0;
		border: none;
	}
	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(235px, 100%), 1fr));
		gap: 10px;
	}
	.ticket {
		display: grid;
		grid-template-rows: 1fr auto;
		min-width: 0;
		background: var(--surface);
		border: 1px solid var(--line);
		border-left: 7px solid var(--paint, var(--muted));
	}
	.ticket:hover {
		border-color: var(--ink);
	}
	.tag-detail {
		display: grid;
		grid-template-rows: auto 1fr auto;
		gap: 8px;
		min-width: 0;
		padding: 12px 14px 10px;
		text-align: start;
		overflow-wrap: anywhere;
	}
	.ticket a {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		min-height: 44px;
		padding-inline: 14px;
		border-top: 1px solid var(--line);
		font-size: 0.84rem;
	}
	.ticket strong {
		font-size: 1.15rem;
		line-height: 1.35;
	}
	dialog {
		background: var(--surface);
		color: var(--ink);
		width: min(590px, 100% - 18px);
		max-width: none;
		max-height: calc(100dvh - 26px);
		border: 1px solid var(--ink);
		padding: 14px;
		overflow-wrap: anywhere;
	}
	dialog::backdrop {
		background: #12182264;
	}
	dialog label {
		display: block;
		margin-top: 12px;
	}
	dialog input {
		border: 1px solid var(--line);
		margin-top: 5px;
		background: var(--paper);
	}
	footer {
		margin-top: 14px;
		border-top: 1px solid var(--line);
		padding-top: 12px;
	}
</style>
