<script lang="ts">
	import { MessagesSquare } from '@lucide/svelte'
	import { stageDriveFiles } from '../conversations/driveHandoff'
	import { limit } from '../conversations/transfers'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Session } from '../core/session'
	import type { Entry } from './model'

	let { nav, session, items, disabled, zh }: {
		nav: Navigation
		session: Session
		items: Entry[]
		disabled: boolean
		zh: boolean
	} = $props()
	const exceeds = $derived(items.length > limit)
	function handoff() {
		if (disabled || exceeds || session.signal.aborted || !items.length) return
		const cancel = stageDriveFiles(session, items.map((item) => item.file_id))
		nav.go('/ai?source=drive')
		if (nav.url.pathname !== '/ai' || nav.url.searchParams.get('source') !== 'drive') cancel()
	}
</script>

<button
	type="button"
	data-testid="drive-handoff"
	class="action handoff"
	disabled={disabled || exceeds || !items.length}
	onclick={handoff}
	title={zh ? '在聊天里确认附件，再说明要办的事' : 'Review attachments in chat before sending'}
>
	<MessagesSquare size={16} aria-hidden="true" />
	{zh ? '交给阿罗娜' : 'Send to Arona'}
	{#if exceeds} · {zh ? `每次最多 ${limit} 个` : `Up to ${limit} at a time`}{/if}
</button>

<style>
	.handoff {
		color: var(--blue);
		background: color-mix(in srgb, var(--blue) 8%, transparent);
		font-weight: 670;
		gap: 5px;
		min-width: 0;
		line-height: 1.25;
		padding: 6px 9px;
	}
</style>
