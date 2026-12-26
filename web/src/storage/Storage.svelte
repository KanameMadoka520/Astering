<script lang="ts">
	import type { Context } from './model'
	import Inventory from './Inventory.svelte'
	let { nav, session, lang }: Context = $props()
</script>

{#key session}
	<Inventory {nav} {session} {lang} />
{/key}
