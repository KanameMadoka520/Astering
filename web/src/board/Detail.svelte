<script lang="ts">
	import DOMPurify from 'dompurify'
	import {
		Check,
		ChevronLeft,
		ChevronRight,
		Copy,
		GitBranch,
		Paperclip,
		Pencil,
		RotateCcw,
		Target,
	} from '@lucide/svelte'
	import { tick } from 'svelte'
	import { completed, dueTime, safeColor } from './cards'
	import { hasId, trail, type Card } from './hierarchy'
	import type { BoardModel } from './model.svelte'
	import Drawer from './Drawer.svelte'
	import TitleEdit from './TitleEdit.svelte'
	import Cover from './Cover.svelte'

	let { board }: { board: BoardModel } = $props()
	let t = $derived(board.t)
	let task = $derived(board.detail)
	let done = $derived(task && completed(task))
	let due = $derived(task && dueTime(task))
	let editing = $state<number | null>(null)
	let writable = $derived(task && board.editable(task))
	let key = $derived('task:' + task?.id)
	let pending = $derived(board.pending.has(key))
	let parent = $derived(task && board.index.display.get(task.id))
	let path = $derived(task ? trail(board.index, task.id) : '')
	let lane = $derived(
		board.columns.find(
			(col) => col.lane.id === board.lastCard?.lane && col.cards.some((card) => card.id === task?.id),
		) ?? board.columns.find((col) => col.cards.some((card) => card.id === task?.id)),
	)
	let pos = $derived(lane?.cards.findIndex((card) => card.id === task?.id) ?? -1)
	let children = $derived(task?.related_tasks?.subtask?.filter(hasId) ?? [])
	let editButton = $state<HTMLButtonElement>()
	let error = $derived(board.errors.get(key))
	let copyStatus = $state('')
	let body = $derived.by(() => {
		if (!task?.description) return null
		// The panel does not load external embeds or arbitrary images. Attachment access goes through the host.
		const root = DOMPurify.sanitize(task.description, {
			RETURN_DOM_FRAGMENT: true,
			ALLOWED_TAGS: [
				'p',
				'br',
				'em',
				'strong',
				'sub',
				'sup',
				's',
				'u',
				'code',
				'pre',
				'ul',
				'ol',
				'li',
				'h1',
				'h2',
				'h3',
				'h4',
				'h5',
				'h6',
				'blockquote',
				'a',
				'table',
				'thead',
				'tr',
				'td',
				'th',
				'tbody',
				'hr',
			],
			ALLOWED_ATTR: ['href', 'title', 'colspan', 'rowspan'],
			ALLOW_DATA_ATTR: false,
			ALLOW_ARIA_ATTR: false,
		})
		if (!root) return null
		for (const link of root.querySelectorAll<HTMLAnchorElement>('a[href]')) {
			try {
				const url = new URL(link.getAttribute('href')!, location.href)
				if (!['https:', 'http:', 'mailto:'].includes(url.protocol)) link.removeAttribute('href')
				else {
					link.target = '_blank'
					link.rel = 'noopener noreferrer'
				}
			} catch {
				link.removeAttribute('href')
			}
		}
		return root
	})
	function attachBody(element: HTMLElement) {
		const safe = body
		if (safe) element.replaceChildren(safe.cloneNode(true))
	}

	function select(card?: Card) {
		if (!card || !board.index.loaded.has(card.id)) return
		board.lastCard = { task: card.id, lane: board.index.loaded.get(card.id)!.lanes[0] }
		board.props.onselect(card.id, true)
		copyStatus = ''
		editing = null
	}
	async function finish() {
		editing = null
		await tick()
		editButton?.focus({ preventScroll: true })
	}
	async function copy(card: Card) {
		try {
			await navigator.clipboard.writeText(card.title ?? '')
			if (task?.id === card.id) copyStatus = t('copied')
		} catch {
			if (task?.id === card.id) copyStatus = t('copyError')
		}
	}
</script>

<Drawer title={t('details')} closeLabel={t('close')} dismiss={() => board.closeDetail()} detail>
	{#if task}
		{const current = $derived(task)}
		<div class="ba-row navigation">
			<span class="id" style:--mark={safeColor(task.hex_color)}>
				{task.identifier || '#' + (task.index || task.id)}
			</span>
			<span class="where">{lane?.lane.title}</span>
			{#if lane && pos >= 0}
				<button
					class="ba-control"
					aria-disabled={pos === 0}
					title={t('previousTask')}
					aria-label={t('previousTask')}
					onclick={() => select(lane?.cards[pos - 1])}
				>
					<ChevronLeft size={18} />
				</button>
				<button
					class="ba-control"
					aria-disabled={pos === lane.cards.length - 1}
					title={t('nextTask')}
					aria-label={t('nextTask')}
					onclick={() => select(lane?.cards[pos + 1])}
				>
					<ChevronRight size={18} />
				</button>
			{/if}
		</div>
		{#key task.id}
			{#if path && parent !== undefined}
				{#if board.index.loaded.has(parent)}
					<button class="ba-control path" onclick={() => select(board.index.loaded.get(parent!)?.task)}>
						<GitBranch size={16} />
						{path}
					</button>
				{:else}
					<p class="path">{path}</p>
				{/if}
			{/if}
			{#if writable && (editing === task.id || board.drafts.has(task.id))}
				<TitleEdit {board} {task} onfinish={finish} />
			{:else}
				<h3>{task.title}</h3>
			{/if}
			<div class="ba-row tools">
				{#if writable}
					{#if !task.routine?.enabled || (board.props.oncheckin && !task.routine.paused)}
						<button class="ba-control ba-solid" aria-disabled={pending} onclick={() => board.toggle(current)}>
							{#if done}<RotateCcw size={15} />{:else}<Check size={15} />{/if}
							{task.routine?.enabled ? t(done ? 'uncheck' : 'checkin') : t(done ? 'reopen' : 'done')}
						</button>
					{/if}
					{#if editing !== task.id && !board.drafts.has(task.id)}
						<button class="ba-control" bind:this={editButton} onclick={() => (editing = current.id)}>
							<Pencil size={15} />
							{t('rename')}
						</button>
					{/if}
				{/if}
				<button class="ba-control" title={t('copy')} aria-label={t('copy')} onclick={() => copy(current)}>
					<Copy size={15} />
				</button>
				{#if board.index.loaded.has(task.id)}
					<button
						class="ba-control"
						title={t('locate')}
						aria-label={t('locate')}
						onclick={() => {
							board.lastCard = { task: current.id, lane: lane?.lane.id ?? 0 }
							board.closeDetail()
						}}
					>
						<Target size={16} />
					</button>
				{/if}
				<span role="status">{pending ? t('saving') : copyStatus}</span>
			</div>
			{#if error}<p class="ba-issue" role="alert">{t(error)}</p>{/if}
			{#if task.cover_image_attachment_id && board.props.getcover}
				<Cover {task} {board} fetchCover={board.props.getcover} />
			{/if}
			<dl>
				<dt>{t('status')}</dt>
				<dd>{t(done ? 'complete' : 'incomplete')}</dd>
				{#if due !== undefined && Number.isFinite(due)}
					<dt>{t('due')}</dt>
					<dd><time datetime={task.due_date}>{board.date.format(due)}</time></dd>
				{/if}
				{#if task.priority}<dt>{t('priority')}</dt>
					<dd>{task.priority}</dd>{/if}
				{#if task.percent_done}<dt>{t('progress')}</dt>
					<dd>{Math.round(task.percent_done * 100)}%</dd>{/if}
				{#if task.assignees?.length}
					<dt>{t('assignees')}</dt>
					<dd>{task.assignees.map((person) => person.name || person.username).join(' · ')}</dd>
				{/if}
				{#if task.labels?.length}
					<dt>{t('labels')}</dt>
					<dd>{task.labels.map((tag) => tag.title).join(' · ')}</dd>
				{/if}
			</dl>
			{#if body}
				<h4>{t('body')}</h4>
				<div class="prose" {@attach attachBody}></div>
			{/if}
			{#if children.length}
				<h4>{t('allChildren')} · {children.length}</h4>
				{#each children as child}
					{#if board.index.loaded.has(child.id)}
						<button class="child ba-control" onclick={() => select(child)}>
							<GitBranch size={15} />
							{child.title}
						</button>
					{:else}
						<p>{child.title} · {t('notLoaded')}</p>
					{/if}
				{/each}
			{/if}
			{#if task.attachments?.length}
				<h4>{t('attachments')} · {task.attachments.length}</h4>
				{#each task.attachments as attachment}
					<p><Paperclip size={14} /> {attachment.file?.name}</p>
				{/each}
			{/if}
		{/key}
	{:else}
		<p class="ba-issue" role="alert">{t('gone')}</p>
	{/if}
</Drawer>

<style>
	.navigation {
		margin-bottom: 12px;
	}
	.id {
		font: 700 0.9rem var(--ba-mono);
		border-inline-start: 4px solid var(--mark, var(--accent));
		padding-inline-start: 0.5rem;
	}
	.where {
		flex: 1;
		min-width: 0;
		color: var(--muted);
		font-size: 0.875rem;
	}
	h3 {
		font-size: clamp(1.25rem, 3vw, 1.65rem);
		line-height: 1.35;
		margin: 0.75rem 0 1rem;
		text-wrap: pretty;
	}
	h4 {
		border-top: 1px solid var(--line);
		padding-top: 1rem;
		font-size: 0.9rem;
	}
	.path {
		color: var(--muted);
		text-align: start;
		font-size: 0.875rem;
	}
	.tools {
		margin-bottom: 1.25rem;
	}
	.tools span {
		font-size: 0.8125rem;
	}
	dl {
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 0.75rem 1.5rem;
		font-size: 0.9375rem;
		margin-block: 1.5rem;
	}
	dt {
		color: var(--muted);
	}
	dd {
		margin: 0;
	}
	.prose {
		line-height: 1.75;
		overflow: auto;
	}
	.prose :global(a) {
		color: var(--blue);
		text-decoration: underline;
	}
	.prose :global(pre) {
		white-space: pre-wrap;
	}
	.child {
		width: 100%;
		justify-content: flex-start;
		text-align: start;
		border-bottom: 1px solid var(--line);
	}
</style>
