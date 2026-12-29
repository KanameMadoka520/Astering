<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { openView } from '../core/viewLoader'
	import { createQuery } from '@tanstack/svelte-query'
	import { settings, errorText } from './service'
	import type { Context } from './model'
	let { session, lang, projects, nav }: Context = $props()
	const query = createQuery(() => ({ ...settings(session), enabled: !session.guest }))
	let zh = $derived(lang === 'zh-CN')
</script>

{#if session.guest}
	<p class="stage">{zh ? '访客无法发布公开页面。' : 'Guests cannot publish a public page.'}</p>
{:else if query.isError}
	<div class="stage" role="alert">
		<p>{errorText(query.error, zh)}</p>
		<button class="action solid" onclick={() => query.refetch()}>{localize('sharing.retry', zh ? '重试' : 'Retry')}</button>
	</div>
{:else if query.data}
	{#key session}
		{#await openView('showcase/Editor', () => import('./Editor.svelte'))}
			<p role="status" class="stage">{zh ? '正在载入编辑器…' : 'Loading editor…'}</p>
		{:then edit}
			<edit.default {session} {lang} {nav} {projects} initial={query.data} />
		{:catch}
			<p class="stage" role="alert">
				{zh ? '无法打开编辑器，请稍后重试。' : 'Editor unavailable. Try again later.'}
			</p>
		{/await}
	{/key}
{:else}
	<p role="status" class="stage">{zh ? '正在读取公开页面设置…' : 'Loading public page settings…'}</p>
{/if}
