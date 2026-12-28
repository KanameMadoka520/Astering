<script lang="ts">
	import { openView } from '../core/viewLoader'
	import type { Project, ProjectView, Lang } from '../board/types'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Session } from '../core/session'
	import BoardPage from './BoardPage.svelte'
	import ModuleIssue from '../shell/ModuleIssue.svelte'
	let {
		session,
		project,
		view,
		lang,
		nav,
		scope,
		catalogError,
		masked = $bindable(false),
		waiting = false,
	}: {
		session: Session
		project: Project
		view: ProjectView
		lang: Lang
		nav: Navigation
		scope?: import('../filters/access').FilterScope
		catalogError?: unknown
		masked?: boolean
		waiting?: boolean
	} = $props()

	let zh = $derived(lang === 'zh-CN')
</script>

{#if view.view_kind === 'kanban'}
	<BoardPage {waiting} {session} {project} {view} {lang} {nav} {scope} {catalogError} bind:masked />
{:else}
	{#await openView('views/Views', () => import('../views/Views.svelte'))}
		<div role="status" class="stage">{zh ? '正在打开项目视图…' : 'Opening project view…'}</div>
	{:then page}
		<page.default {project} {view} {session} {lang} {nav} {scope} bind:masked />
	{:catch}<ModuleIssue {zh} {nav} />{/await}
{/if}
