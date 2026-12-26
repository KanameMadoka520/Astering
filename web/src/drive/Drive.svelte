<script lang="ts">
	import type { Session } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Lang } from '../board/types'
	import Browser from './Browser.svelte'
	let { nav, session, lang }: { nav: Navigation; session: Session; lang: Lang } = $props()
</script>

{#key session}
	<Browser {nav} {session} {lang} />
{/key}
