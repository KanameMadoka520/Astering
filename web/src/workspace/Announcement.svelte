<script lang="ts">
	import { cloudValue, saveCloud, seedCloud, watchCloud } from '../core/cloudPreferences'
	import { openView } from '../core/viewLoader'
	import { tick, untrack } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { Megaphone, X, Pencil, Trash2, ArrowRight, ChevronDown, ChevronUp } from '@lucide/svelte'
	import * as api from '@sdk/sdk.gen'
	import type { Lang, Project } from '../board/types'
	import type { Session } from '../core/session'
	import { Failure } from '../core/session'
	import { dateLocale, localize } from '../i18n/messages.svelte'
	let {
		session,
		lang,
		project,
		inline = false,
		emptyOnly = false,
	}: { session: Session; lang: Lang; project: Project; inline?: boolean; emptyOnly?: boolean } = $props()
	let zh = $derived(lang === 'zh-CN')
	let title = $state(''),
		content = $state(''),
		revision = $state(0),
		editing = $state(false),
		busy = $state(false),
		problem = $state(''),
		conflict = $state(false),
		clear = $state(false),
		discard = $state(false),
		dirty = $state(false)
	let dialog: HTMLDialogElement
	let opened = $state(false)
	let bodyAttempt = $state(0)
	let titleInput = $state<HTMLInputElement>()
	let editorVersion = $state(0)
	let path = $derived({ project: project.id! })
	let key = $derived(['announcement', project.id])
	// Remember only the revision whose display was collapsed.
	const preferenceKey = 'catalog.announcement-folds'
	const projectId = untrack(() => String(project.id))
	const revisionNumber = (value: unknown) =>
		typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0
	type Fold = { revision: number; used: number }
	function folds(value = cloudValue(session, preferenceKey)) {
		return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, Fold>) : {}
	}
	let folded = $state(
		untrack(() => {
			const choices = folds()
			if (
				!session.guest &&
				!session.signal.aborted &&
				!Object.hasOwn(choices, projectId) &&
				Object.keys(choices).length < 40
			) {
				try {
					const legacy = revisionNumber(
						Number(
							localStorage.getItem('astering.ui.person.' + session.user.id + '.announcement.' + projectId),
						),
					)
					if (legacy) seedCloud(session, preferenceKey, { [projectId]: { revision: legacy, used: 0 } })
				} catch {
					// Old browser storage may be unavailable.
				}
			}
			return revisionNumber(folds()[projectId]?.revision)
		}),
	)
	let incoming = $state<number>()
	$effect(() =>
		watchCloud(
			session,
			preferenceKey,
			(value) => (incoming = revisionNumber(folds(value)[projectId]?.revision)),
		),
	)
	$effect(() => {
		const next = incoming
		if (next === undefined || opened || editing) return
		folded = next
		incoming = undefined
	})
	const announcement = createQuery(() => ({
		queryKey: key,
		staleTime: 15000,
		refetchOnWindowFocus: 'always' as const,
		refetchOnReconnect: 'always' as const,
		queryFn: async ({ signal }) =>
			(await api.projectAnnouncementRead({ client: session.client, path, signal })).data,
	}))
	let doc = $derived(announcement.isError ? null : announcement.data)
	let shown = $derived(!!doc && (!!doc.title || !!doc.content))
	let canEdit = $derived(!project.is_archived && (doc?.max_permission ?? 0) > 0)
	let label = $derived(zh ? '项目公告' : 'Announcement')
	let collapsed = $derived(!!doc?.revision && doc.revision === folded)
	let ownRevision = $derived(!session.guest && !!doc?.updated_by_id && doc.updated_by_id === session.user.id)
	function toggle() {
		if (session.signal.aborted) return
		folded = collapsed ? 0 : revisionNumber(doc?.revision)
		const patch: Record<string, Fold | null> = { [projectId]: { revision: folded, used: Date.now() } }
		const others = Object.entries(folds()).filter(([id]) => id !== projectId)
		others.sort(([, a], [, b]) => (b?.used ?? 0) - (a?.used ?? 0))
		for (const [id] of others.slice(39)) patch[id] = null
		saveCloud(session, preferenceKey, patch)
	}
	function open(startEditing = false) {
		if ((startEditing || !shown) && canEdit) edit()
		opened = true
		dialog.showModal()
	}
	async function hide() {
		opened = false
		dialog.close()
		await tick()
		if (!dialog?.isConnected || session.signal.aborted || document.activeElement !== document.body) return
		document.querySelector<HTMLButtonElement>('[data-announcement-open="' + project.id + '"]')?.focus()
	}
	function edit() {
		title = doc?.title ?? ''
		content = doc?.content ?? ''
		revision = doc?.revision ?? 0
		editing = true
		dirty = false
		problem = ''
		conflict = false
		clear = false
		discard = false
		editorVersion += 1
	}
	async function resolveConflict(useLatest: boolean) {
		if (busy || !doc || doc.revision === revision) return
		if (useLatest) edit()
		else {
			revision = doc.revision ?? 0
			conflict = false
		}
		await tick()
		titleInput?.focus()
	}
	function close() {
		if (busy) return
		if (dirty && !discard) {
			discard = true
			return
		}
		dirty = false
		editing = false
		clear = false
		discard = false
		conflict = false
		problem = ''
		void hide()
	}
	async function publish() {
		if (!canEdit || busy || conflict || (!clear && !dirty)) return
		if (!clear && !title.trim() && !content) {
			if (shown) clear = true
			return
		}
		busy = true
		problem = ''
		try {
			const { data } = await api.projectAnnouncementUpdate({
				client: session.client,
				path,
				body: { title: clear ? '' : title, content: clear ? '' : content, revision },
			})
			session.check()
			await session.cache.cancelQueries({ queryKey: key })
			session.check()
			session.cache.setQueryData(key, { ...doc, ...data })
			editing = false
			dirty = false
			clear = false
			conflict = false
			void session.cache.invalidateQueries({ queryKey: ['projects'] })
			if (!data.title && !data.content) void hide()
		} catch (err) {
			if (err instanceof Failure && err.status === 409) {
				conflict = editing
				clear = false
				await announcement.refetch()
				if (!editing)
					problem = zh
						? '公告已更新，请先查看最新版本。'
						: 'The announcement changed. Review the latest version first.'
			} else if (err instanceof Failure && err.status === 422)
				problem = zh ? '内容过长或格式有误，请检查后再试。' : 'Check the length and formatting.'
			else
				problem = zh ? '保存结果待核对，草稿已保留。' : 'The change is unconfirmed. Your draft is still here.'
		} finally {
			busy = false
		}
	}
</script>

{#snippet body(html: string | undefined, summary?: string)}
	{#if html}
		{#key bodyAttempt}
			{#await openView('workspace/AnnouncementBody', () => import('./AnnouncementBody.svelte'), bodyAttempt > 0)}
				{summary ?? localize('misc.loading', zh ? '正在载入…' : 'Loading…')}
			{:then module}
				<module.default {html} {summary} />
			{:catch}
				{#if summary !== undefined}
					{summary}
				{:else}
					<button type="button" class="action" onclick={() => bodyAttempt++}>
						{zh ? '重新载入公告正文' : 'Reload announcement text'}
					</button>
				{/if}
			{/await}
		{/key}
	{/if}
{/snippet}

{#if inline && shown}
	<section class="announcement" aria-label={label}>
		<div class="announcement-head">
			<Megaphone size={18} />
			<h2>
				{#if !doc?.title && collapsed && doc?.content}
					{@render body(doc.content, label)}
				{:else}{doc?.title || label}{/if}
			</h2>
			{#if ownRevision}<span class="announcement-author">{zh ? '由你发布' : 'by you'}</span>{/if}
			<button
				class="icon-key"
				aria-label={label}
				data-announcement-open={project.id}
				title={zh ? '打开公告' : 'Open announcement'}
				onclick={() => open()}
			>
				<ArrowRight size={17} />
			</button>
			{#if canEdit}
				<button
					class="icon-key"
					aria-label={zh ? '编辑公告' : 'Edit announcement'}
					title={zh ? '编辑公告' : 'Edit announcement'}
					onclick={() => open(true)}
				>
					<Pencil size={17} />
				</button>
			{/if}
			<button
				class="icon-key"
				aria-label={collapsed
					? zh
						? '展开公告'
						: 'Expand announcement'
					: zh
						? '收起公告'
						: 'Collapse announcement'}
				aria-expanded={!collapsed}
				onclick={toggle}
			>
				{#if collapsed}<ChevronDown size={18} />{:else}<ChevronUp size={18} />{/if}
			</button>
		</div>
		{#if !collapsed && doc?.content}
			<div class="announcement-preview">{@render body(doc.content)}</div>
		{/if}
	</section>
{:else if !inline && (!emptyOnly || !shown) && (shown || canEdit || announcement.isError)}
	<button
		class={['action', 'notice', { shown }]}
		aria-label={label}
		data-announcement-open={project.id}
		onclick={() => open()}
		title={doc?.title || label}
	>
		<Megaphone size={17} /><span>{doc?.title || label}</span>{#if shown}<ArrowRight size={14} />{/if}
	</button>
{/if}
<dialog
	bind:this={dialog}
	aria-label={label}
	oncancel={(e) => {
		e.preventDefault()
		close()
	}}
>
	<header>
		<h2><Megaphone size={19} />{label}</h2>
		<button class="icon-key" aria-label={localize('misc.close', zh ? '关闭' : 'Close')} onclick={close}>
			<X size={20} />
		</button>
	</header>
	{#if announcement.isError}
		<p>{zh ? '暂时无法读取公告。' : 'Could not load this announcement.'}</p>
		<button class="action" onclick={() => announcement.refetch()}>
			{localize('sharing.retry', zh ? '重试' : 'Retry')}
		</button>
	{:else if editing}
		<label>
			{zh ? '标题' : 'Title'}<input
				bind:this={titleInput}
				type="text"
				maxlength="160"
				bind:value={title}
				oninput={() => (dirty = true)}
				disabled={busy}
			/>
		</label>
		{#await openView('editor/Editor', () => import('../editor/Editor.svelte'))}
			<p role="status">{zh ? '正在打开编辑器…' : 'Loading editor…'}</p>
		{:then page}
			{#key editorVersion}
				<page.default
					{lang}
					label={zh ? '公告正文' : 'Announcement text'}
					initial={content}
					disabled={busy}
					change={(html) => {
						content = html
						dirty = true
					}}
				/>
			{/key}
		{:catch}
			<p class="issue">{zh ? '编辑器未能加载，请检查网络。' : 'Check your connection to load the editor.'}</p>
		{/await}
		{#if conflict && doc}
			<div class="review">
				<p role="alert">
					{zh
						? '有成员已更新公告。下面是最新版本，请对照上方草稿。'
						: 'The announcement changed. Compare the latest version below with your draft above.'}
				</p>
				<strong>{doc.title}</strong>{@render body(doc.content)}
				<div class="review-actions">
					<button
						class="action"
						disabled={busy || doc.revision === revision}
						onclick={() => resolveConflict(false)}
					>
						{zh ? '已对照，继续修改草稿' : 'Keep editing my draft'}
					</button>
					<button
						class="action"
						disabled={busy || doc.revision === revision}
						onclick={() => resolveConflict(true)}
					>
						{zh ? '用最新版本替换草稿' : 'Replace my draft with the latest version'}
					</button>
				</div>
			</div>
		{/if}
	{:else if shown && opened}
		<h3>{doc?.title}</h3>
		{@render body(doc?.content)}
		<p class="meta">
			{zh ? '修订' : 'Revision'}
			{doc?.revision} · {new Intl.DateTimeFormat(dateLocale(lang), {
				dateStyle: 'medium',
				timeStyle: 'short',
				timeZone: session.user.settings?.timezone || 'UTC',
			}).format(new Date(doc!.updated!))}
		</p>
	{:else}
		<p>{zh ? '暂无公告。' : 'No announcement yet.'}</p>
	{/if}
	{#if problem}<p class="issue" role="alert">{problem}</p>{/if}
	{#if discard || clear}
		<p role="alert">
			{discard
				? zh
					? '丢弃未发布的修改？'
					: 'Discard unpublished changes?'
				: zh
					? '清除后，所有成员将不再看到该公告。'
					: 'Clear this announcement for all members?'}
		</p>
		<footer>
			<button
				class="action"
				disabled={busy}
				onclick={() => {
					clear = false
					discard = false
				}}
			>
				{localize('misc.cancel', zh ? '取消' : 'Cancel')}
			</button>
			<button class="action solid" disabled={busy} onclick={() => (discard ? close() : publish())}>
				{discard ? (zh ? '丢弃' : 'Discard') : zh ? '确认清除' : 'Clear now'}
			</button>
		</footer>
	{:else if canEdit}
		<footer>
			{#if editing}
				<button class="action" disabled={busy} onclick={close}>
					{localize('misc.cancel', zh ? '取消' : 'Cancel')}
				</button>
				<button
					class="action primary"
					disabled={busy || conflict || !dirty || (!shown && !title.trim() && !content)}
					onclick={publish}
				>
					{busy ? (zh ? '发布中…' : 'Publishing…') : zh ? '发布公告' : 'Publish'}
				</button>
			{:else}
				{#if shown}<button
						class="action"
						onclick={() => {
							revision = doc?.revision ?? 0
							clear = true
						}}
					>
						<Trash2 size={16} />{zh ? '清除' : 'Clear'}
					</button>{/if}
				<button class="action solid" onclick={edit}><Pencil size={16} />{zh ? '编辑公告' : 'Edit'}</button>
			{/if}
		</footer>
	{/if}
</dialog>

<style>
	.announcement {
		margin: 6px 12px 0;
		padding-inline: 8px;
		min-width: 0;
		flex: none;
		border: 1px solid var(--line);
		background: var(--surface);
	}
	.announcement-head {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 40px;
	}
	.announcement-head h2 {
		display: block;
		flex: 1;
		min-width: 0;
		font-size: 0.96rem;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.announcement-head button {
		flex: none;
		width: 44px;
		height: 44px;
	}
	.announcement-author {
		color: var(--muted);
		font-size: 0.75rem;
		white-space: nowrap;
	}
	.announcement-preview {
		max-height: min(112px, 18dvh);
		min-width: 0;
		overflow: auto;
		overflow-wrap: anywhere;
		padding: 0 4px 5px;
	}
	@media (max-width: 560px) {
		.announcement {
			margin-inline: 6px;
		}
		.announcement-preview {
			max-height: 78px;
		}
	}
	.notice {
		max-width: min(38vw, 460px);
		min-width: 0;
		padding: 0 8px;
		gap: 6px;
	}
	.notice span {
		min-width: 0;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.notice.shown {
		border-inline-start: 4px solid var(--accent);
	}
	.notice :global(svg) {
		flex: none;
	}
	dialog {
		background: var(--surface);
		color: var(--ink);
		width: min(660px, calc(100vw - 22px));
		max-width: none;
		max-height: calc(100dvh - 26px);
		border: 1px solid var(--ink);
		padding: 12px 18px;
		overflow-wrap: anywhere;
	}
	dialog::backdrop {
		background: #12182264;
	}
	header,
	footer,
	h2 {
		display: flex;
		align-items: center;
		gap: 8px;
		justify-content: space-between;
	}
	h2 {
		font-size: 1.14rem;
		margin: 0;
	}
	h3 {
		font-size: 1.4rem;
		margin-bottom: 0;
	}
	label {
		display: block;
		margin: 10px 0;
		font-size: 0.875rem;
	}
	input {
		display: block;
		width: 100%;
		margin-top: 5px;
		padding: 8px;
		font-size: 1rem;
		background: var(--paper);
		border: 1px solid var(--line);
		border-bottom-color: var(--ink);
		color: var(--ink);
	}
	header {
		border-top: 4px solid var(--ink);
		border-bottom: 1px solid var(--line);
	}
	footer {
		margin-top: 18px;
		border-top: 1px solid var(--line);
		padding-top: 10px;
	}
	.review {
		border-inline-start: 4px solid var(--accent);
		padding: 6px 12px;
		background: var(--dim);
		margin-top: 12px;
	}
	.review-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.meta {
		color: var(--muted);
		font-size: 0.8rem;
	}
	@media (max-width: 600px) {
		.notice {
			max-width: 28vw;
		}
		.notice :global(svg:last-child) {
			display: none;
		}
	}
	@media (max-width: 32rem) {
		.notice span {
			display: none;
		}
		.notice {
			min-width: 44px;
			min-height: 44px;
			justify-content: center;
			padding: 0;
		}
	}
</style>
