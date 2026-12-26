<script lang="ts">
	import Archive from './Archive.svelte'
	import type { Context } from './model'
	let { nav, session, lang, project }: Context = $props()
</script>

{#key session}
	{#key project.id}
		{#if session.guest}
			<p role="status">
				{lang === 'zh-CN' ? '访客无法查看历史版本。' : 'Guests cannot access version history.'}
			</p>
		{:else}
			<Archive {session} {lang} {nav} {project} />
		{/if}
	{/key}
{/key}
