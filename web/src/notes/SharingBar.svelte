<script lang="ts">
	import { History, LockKeyhole, UsersRound, UserRoundPlus, Eye, PencilLine } from '@lucide/svelte'
	import type { NoteContributor, NotePeer } from '@sdk/types.gen'
	import { localize } from '../i18n/messages.svelte'
	import type { Article } from './model'
	import type { CollaborationTab } from './collabPanel'
	let {
		note,
		zh,
		me,
		peers,
		open,
	}: {
		note: Article
		zh: boolean
		me: number
		peers: NotePeer[]
		open: (tab: CollaborationTab, button: HTMLButtonElement) => void
	} = $props()
	let role = $derived(note.role || 'owner')
	let active = $derived(peers.filter((peer) => peer.editing))
	function person(user: NoteContributor) {
		return user.id === me
			? localize('notes.writing.you', zh ? '你' : 'You')
			: user.name || user.username || '#' + user.id
	}
	let summary = $derived.by(() => {
		if (!note.shared) return localize('notes.writing.private', zh ? '仅自己可见' : 'Private')
		if (role === 'viewer') return localize('notes.writing.viewer', zh ? '仅查看' : 'View only')
		if (role === 'editor') return localize('notes.writing.editor', zh ? '可编辑' : 'Can edit')
		return localize('notes.writing.owner', zh ? '所有者' : 'Owner')
	})
	let activity = $derived.by(() => {
		if (!note.shared) return ''
		if (active.length)
			return localize('notes.writing.typing', zh ? '%1 正在编辑' : '%1 is editing').replace('%1', () =>
				person(active[0].user),
			)
		if (peers.length)
			return localize('notes.writing.online', zh ? '%1 位协作者在线' : '%1 online').replace(
				'%1',
				String(peers.length),
			)
		if (note.last_editor)
			return localize('notes.writing.by', zh ? '最后编辑 · %1' : 'Last edit · %1').replace('%1', () =>
				person(note.last_editor!),
			)
		return ''
	})
</script>

<div class={['sharing', { shared: note.shared }]}>
	<div class="scope" data-note-scope>
		{#if !note.shared}<LockKeyhole size={14} />
		{:else if role === 'viewer'}<Eye size={14} />
		{:else if role === 'editor'}<PencilLine size={14} />
		{:else}<UsersRound size={15} />{/if}
		<span>{summary}</span>
	</div>
	{#if note.shared}
		{#if peers.length}
			<span class="peers" data-note-peers>
				{#each peers.slice(0, 3) as peer (peer.user.id)}
					<span
						class={['peer', 'ink-' + (peer.user.id % 5), { writing: peer.editing }]}
						title={person(peer.user)}
						aria-label={person(peer.user)}
						role="img"
					>
						{Array.from(person(peer.user))[0]?.toLocaleUpperCase()}
					</span>
				{/each}
			</span>
		{/if}
		<span class="detail" data-note-latest title={activity}>{activity}</span>
	{/if}
	<div class="tools">
		<button
			class="action history"
			data-note-activity
			aria-haspopup="dialog"
			aria-label={localize('notes.writing.activity', zh ? '协作记录' : 'Activity')}
			onclick={(event) => open('activity', event.currentTarget)}
		>
			<History size={15} /><span>{localize('notes.writing.activity', zh ? '协作记录' : 'Activity')}</span>
		</button>
		<button
			class="action share"
			data-note-members
			aria-haspopup="dialog"
			aria-label={role === 'owner'
				? localize('notes.writing.share', zh ? '共享' : 'Share')
				: localize('notes.writing.members', zh ? '成员' : 'Members')}
			onclick={(event) => open('members', event.currentTarget)}
		>
			{#if role === 'owner'}<UserRoundPlus size={16} />{localize(
					'notes.writing.share',
					zh ? '共享' : 'Share',
				)}
			{:else}<UsersRound size={16} />{localize('notes.writing.members', zh ? '成员' : 'Members')}{/if}
			{#if note.shared}<span class="digits">{note.member_count}</span>{/if}
		</button>
	</div>
</div>

<style>
	.sharing,
	.scope,
	.tools,
	.peers,
	.peer {
		display: flex;
		align-items: center;
	}
	.sharing {
		margin-inline: max(clamp(14px, 2cqw, 35px), (100% - 51rem) / 2);
		gap: 10px;
		padding-block: 0 7px;
		font-size: 0.79rem;
		color: var(--muted);
		border-bottom: 1px solid var(--line);
	}
	.scope {
		gap: 5px;
		flex: none;
		font-weight: 600;
	}
	.shared .scope {
		color: var(--blue);
	}
	.detail {
		flex: 1;
		min-width: 0;
		text-overflow: ellipsis;
		white-space: nowrap;
		overflow: hidden;
	}
	.tools {
		gap: 5px;
		margin-left: auto;
	}
	.tools .action {
		min-height: 34px;
		font-size: inherit;
		padding: 6px 11px;
		gap: 6px;
		font-weight: 650;
	}
	.tools .share {
		font-weight: 720;
		color: var(--hot);
		background: var(--accent);
		border: 1px solid color-mix(in srgb, var(--ink) 8%, transparent);
	}
	.tools .share:hover {
		background: #ffdf00;
	}
	.share .digits {
		border-inline-start: 1px solid currentColor;
		padding-inline-start: 6px;
	}
	.history {
		color: var(--ink);
		background: var(--paper);
		border: 1px solid var(--line);
	}
	.peer {
		width: 25px;
		height: 25px;
		color: white;
		font-size: 0.75rem;
		font-weight: 700;
		justify-content: center;
		background: var(--peer);
		border: 2px solid var(--surface);
		border-radius: 50%;
	}
	.peer + .peer {
		margin-inline-start: -5px;
	}
	.peer.writing {
		box-shadow: 0 0 0 1px var(--peer);
	}
	@container notes (max-width: 610px) {
		.sharing {
			gap: 6px;
			margin-inline: 12px;
			padding-block: 0 4px;
			font-size: 0.75rem;
		}
		.tools .action {
			min-height: 44px;
			padding: 5px 8px;
			gap: 4px;
		}
		.tools {
			gap: 4px;
		}
		.peers {
			display: none;
		}
	}
	@container notes (max-width: 450px) {
		.shared {
			display: grid;
			grid-template-columns: minmax(0, 1fr) max-content;
			grid-template-rows: auto auto;
			row-gap: 0;
		}
		.shared .scope {
			grid-column: 1;
			grid-row: 1;
		}
		.shared .detail {
			grid-column: 1;
			grid-row: 2;
			font-size: 0.7rem;
		}
		.shared .tools {
			grid-column: 2;
			grid-row: 1 / span 2;
		}
	}
	@container notes (max-width: 365px) {
		.tools .action :global(svg) {
			display: none;
		}
		.tools .action {
			padding-inline: 7px;
		}
	}
</style>
