<script lang="ts">
	import type { NoteCollaboration } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import type { CollaborationTab } from './collabPanel'
	import CollaborationPanel from './CollaborationPanel.svelte'

	let {
		session,
		id,
		zh,
		zone,
		initial,
		onchange,
		onclose,
	}: {
		session: Session
		id: number
		zh: boolean
		zone: string
		initial: CollaborationTab
		onchange: (state: NoteCollaboration | null) => void
		onclose: () => void
	} = $props()
</script>

{#key session}
	{#key id}
		<CollaborationPanel {session} {id} {zh} {zone} {initial} {onchange} {onclose} />
	{/key}
{/key}
