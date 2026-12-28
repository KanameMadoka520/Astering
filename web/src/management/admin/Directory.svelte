<script lang="ts">
	import type { Page, PanelProps } from '../access'
	import Projects from './Projects.svelte'
	import Invitations from './Invitations.svelte'
	import Overview from './Overview.svelte'
	import Users from './Users.svelte'
	let { page, session, lang, nav }: PanelProps & { page: Page } = $props()
</script>

{#if page === 'overview'}<Overview {session} {lang} {nav} />
{:else if page === 'users'}<Users {session} {lang} {nav} />
{:else if page === 'projects'}<Projects {session} {lang} {nav} />
{:else if page === 'invites'}<Invitations {session} {lang} {nav} />
{/if}
