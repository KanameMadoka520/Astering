<script lang="ts">
	import {
		ChevronDown,
		FileInput,
		FilePlus,
		LogOut,
		Mic,
		PencilLine,
		Sparkles,
		UserMinus,
		UserPlus,
	} from '@lucide/svelte'
	import type { NoteActivity } from '@sdk/types.gen'
	import type { Lang } from '../board/types'
	import { localize } from '../i18n/messages.svelte'
	import { groupActivity } from './collabPanel'
	import { dateTime } from './model'

	let { items, zh, zone }: { items: NoteActivity[]; zh: boolean; zone: string } = $props()
	let groups = $derived(groupActivity(items))
	let lang: Lang = $derived(zh ? 'zh-CN' : 'en')
	let number = $derived(new Intl.NumberFormat(lang))
	const origins = {
		created: [FilePlus, '创建笔记', 'Created note'],
		edit: [PencilLine, '编辑笔记', 'Edited note'],
		voice: [Mic, '实时录音', 'Live recording'],
		import: [FileInput, '导入转录', 'Imported transcript'],
		assistant: [Sparkles, '阿罗娜', 'Arona'],
		grant: [UserPlus, '授予权限', 'Granted access'],
		revoke: [UserMinus, '移除权限', 'Removed access'],
		leave: [LogOut, '退出协作', 'Left the note'],
	} as const
	const person = (user: NoteActivity['author']) =>
		user.name ||
		(user.username && '@' + user.username) ||
		localize('notes.collaboration.member.unnamed', zh ? '成员' : 'Member')
	const timestamp = (item: NoteActivity) => dateTime(item.created, zone, lang, true)
	const characters = (amount: number) => {
		const label =
			amount === 1
				? localize('notes.collaboration.activity.character', zh ? '%1 个字符' : '%1 character')
				: localize('notes.collaboration.activity.characters', zh ? '%1 个字符' : '%1 characters')
		return label.replace('%1', () => number.format(amount))
	}
</script>

{#snippet details(item: NoteActivity)}
	{#if item.subject}
		<p class="subject">
			<strong>{person(item.subject)}</strong>
			{#if item.subject.name && item.subject.username && item.subject.name !== item.subject.username}
				<span>@{item.subject.username}</span>
			{/if}
			{#if item.kind === 'grant' && item.role}
				<span class="role">
					{item.role === 'viewer'
						? localize('notes.collaboration.member.viewer', zh ? '查看者' : 'Viewer')
						: localize('notes.collaboration.member.editor', zh ? '编辑者' : 'Editor')}
				</span>
			{/if}
		</p>
	{/if}
	{#if item.added || item.removed || item.title_changed || item.pin_changed || item.segment_id}
		<ul
			class="changes"
			aria-label={localize('notes.collaboration.activity.summary', zh ? '更改摘要' : 'Change summary')}
		>
			{#if item.added}<li class="added">
					{localize('notes.collaboration.activity.added', zh ? '新增' : 'Added')}
					{characters(item.added)}
				</li>{/if}
			{#if item.removed}<li class="removed">
					{localize('notes.collaboration.activity.removed', zh ? '删除' : 'Removed')}
					{characters(item.removed)}
				</li>{/if}
			{#if item.title_changed}<li>
					{localize('notes.collaboration.activity.titleChanged', zh ? '修改标题' : 'Title changed')}
				</li>{/if}
			{#if item.pin_changed}<li>
					{localize('notes.collaboration.activity.pinChanged', zh ? '修改置顶状态' : 'Pin changed')}
				</li>{/if}
			{#if item.segment_id}<li>
					{localize(
						'notes.collaboration.activity.segment',
						zh ? '保存原始转录分段' : 'Saved transcript segment',
					)}
				</li>{/if}
			{#if item.appended}<li>
					{localize('notes.collaboration.activity.appended', zh ? '追加到正文' : 'Appended to note')}
				</li>{/if}
		</ul>
	{/if}
	{#if item.before || item.after}
		<dl class="excerpts">
			{#if item.before}
				<div class="before">
					<dt>{localize('notes.collaboration.activity.before', zh ? '修改前' : 'Before')}</dt>
					<dd>{item.before}</dd>
				</div>
			{/if}
			{#if item.after}
				<div class="after">
					<dt>
						{item.before || item.kind === 'edit'
							? localize('notes.collaboration.activity.after', zh ? '修改后' : 'After')
							: localize('notes.collaboration.activity.excerpt', zh ? '片段' : 'Excerpt')}
					</dt>
					<dd>{item.after}</dd>
				</div>
			{/if}
		</dl>
	{/if}
{/snippet}

{#snippet heading(item: NoteActivity, count: number)}
	{const [Icon, cn, en] = $derived(origins[item.kind])}
	<span class={['origin', { permission: ['grant', 'revoke', 'leave'].includes(item.kind) }]}>
		<Icon size={16} aria-hidden="true" />
	</span>
	<span class="when">
		<span class="event">
			<strong>{person(item.author)}</strong>
			{#if item.author.name && item.author.username && item.author.name !== item.author.username}
				<span>@{item.author.username}</span>
			{/if}
			<span>
				{item.kind === 'assistant' && item.revision === 1
					? localize('notes.writing.createdWithAI', zh ? '通过阿罗娜创建' : 'Created with Arona')
					: localize('notes.collaboration.activity.kind.' + item.kind, zh ? cn : en)}
			</span>
		</span>
		<time datetime={item.created}>{timestamp(item)}</time>
	</span>
	{#if count > 1}
		<span class="count">
			{localize('notes.collaboration.activity.changes', zh ? '%1 条' : '%1 changes').replace('%1', () =>
				number.format(count),
			)}
		</span>
		<ChevronDown class="event-toggle" size={17} aria-hidden="true" />
	{/if}
{/snippet}

<ol class="activity-stream">
	{#each groups as group (group[0].id)}
		{const item = $derived(group[0])}
		<li>
			{#if group.length === 1}
				<div class="event-head">{@render heading(item, 1)}</div>
				<div class="event-detail">{@render details(item)}</div>
			{:else}
				<details>
					<summary class="event-head">{@render heading(item, group.length)}</summary>
					<ol class="items">
						{#each group as change (change.id)}
							<li>
								<time datetime={change.created}>{timestamp(change)}</time>
								{@render details(change)}
							</li>
						{/each}
					</ol>
				</details>
			{/if}
		</li>
	{/each}
</ol>

<style>
	.activity-stream,
	.items,
	.changes {
		margin: 0;
		padding: 0;
		list-style: none;
		min-width: 0;
	}
	.activity-stream > li {
		position: relative;
		padding-bottom: 12px;
	}
	.activity-stream > li:not(:last-child)::before {
		content: '';
		position: absolute;
		inset: 20px auto -15px 15px;
		width: 1px;
		background: var(--line);
	}
	.event-head {
		position: relative;
		display: flex;
		align-items: flex-start;
		gap: 9px;
		min-width: 0;
	}
	summary.event-head {
		align-items: center;
		min-height: 46px;
		cursor: pointer;
		list-style: none;
	}
	summary::-webkit-details-marker {
		display: none;
	}
	summary:focus-visible {
		outline: 2px solid var(--blue);
		outline-offset: 3px;
	}
	.origin {
		display: grid;
		place-items: center;
		width: 31px;
		height: 31px;
		flex: 0 0 31px;
		color: var(--blue);
		background: var(--paper);
		border: 1px solid var(--line);
		border-radius: 6px;
	}
	.origin.permission {
		color: var(--ink);
	}
	.when {
		flex: 1;
		min-width: 0;
	}
	.event {
		display: flex;
		flex-wrap: wrap;
		gap: 0 7px;
		line-height: 1.35;
	}
	.event span,
	time,
	.subject span {
		color: var(--muted);
	}
	.event strong,
	.event span,
	.subject strong,
	.subject span,
	dd {
		overflow-wrap: anywhere;
	}
	time,
	.count,
	.role {
		font-size: 0.755rem;
		font-variant-numeric: tabular-nums;
	}
	.count,
	.role {
		padding: 2px 6px;
		border: 1px solid var(--line);
		border-radius: 4px;
		font-weight: 650;
		white-space: nowrap;
	}
	.event-head :global(.event-toggle) {
		flex: none;
		color: var(--muted);
	}
	details[open] .event-head :global(.event-toggle) {
		transform: rotate(180deg);
	}
	.event-detail,
	.items {
		position: relative;
		margin-inline-start: 40px;
	}
	.items {
		margin-block: 4px;
		padding-inline-start: 9px;
		border-inline-start: 1px solid var(--line);
	}
	.items > li + li {
		margin-top: 9px;
	}
	.changes,
	.subject {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 5px 9px;
		margin: 5px 0 0;
	}
	.changes li {
		font-size: 0.79rem;
		font-variant-numeric: tabular-nums;
		color: var(--muted);
	}
	.changes .added {
		color: var(--success);
	}
	.changes .removed {
		color: var(--error);
	}
	.excerpts {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 150px), 1fr));
		gap: 5px 11px;
		margin: 6px 0 0;
	}
	.excerpts > div {
		min-width: 0;
		background: var(--paper);
		border-inline-start: 2px solid var(--line);
		border-radius: 0 4px 4px 0;
		padding: 4px 8px;
	}
	.excerpts .before {
		border-inline-start-color: var(--error);
	}
	.excerpts .after {
		border-inline-start-color: var(--success);
	}
	dt {
		color: var(--muted);
		font-weight: 650;
		font-size: 0.765rem;
	}
	dd {
		margin: 1px 0 0;
		font-size: 0.85rem;
		line-height: 1.5;
		white-space: pre-wrap;
	}
</style>
