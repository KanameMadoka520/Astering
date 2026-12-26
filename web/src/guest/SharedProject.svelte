<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import { projectsRead } from '@sdk/sdk.gen'
	import type { Session } from '../core/session'
	import { boardView, type Navigation } from '../core/navigation.svelte'
	import type { Invitation } from './invitation'
	import type { Lang } from '../board/types'
	import Issue from '../shell/Issue.svelte'
	let {
		session,
		lang,
		nav,
		invite,
		expired,
	}: { session: Session; lang: Lang; nav: Navigation; invite: Invitation; expired: () => void } = $props()
	let zh = $derived(lang === 'zh-CN')
	const record = createQuery(() => ({
		queryKey: ['projects', 'guest', session.guest],
		refetchInterval: 45000,
		queryFn: async ({ signal }) => {
			const { data } = await projectsRead({ client: session.client, path: { id: session.guest! }, signal })
			if (data.id !== session.guest) throw new Error('Share scope changed')
			return data
		},
	}))
	let project = $derived(record.data)
	let view = $derived(
		project?.views?.find((v) => v.id === nav.current.view) ?? boardView(project) ?? project?.views?.[0],
	)
	let masked = $state(false)
	let initialized = false
	$effect(() => {
		if (
			record.isError &&
			[400, 401, 403, 404].includes(Number((record.error as { status?: number })?.status))
		) {
			expired()
			return
		}
		if (!project || !view || initialized) return
		initialized = true
		const local = !invite.project || invite.project === session.guest
		const first = (local && project.views?.find((v) => v.id === invite.view)) || view
		nav.go(
			'/projects/' + session.guest + '/' + first.id + (local && invite.task ? '?task=' + invite.task : ''),
			true,
		)
	})
</script>

<main>
	{#if record.isError}
		<Issue error={record.error} {lang} retry={() => record.refetch()} />
	{:else if !project}
		<p role="status" class="stage">{zh ? '正在加载项目…' : 'Loading project…'}</p>
	{:else if !view}
		<p role="status" class="stage">
			{zh ? '此项目暂时没有可用视图。' : 'No view is available for this project.'}
		</p>
	{:else if nav.current.project === session.guest}
		{#key project.id + ':' + view.id + ':' + view.updated + ':' + project.max_permission}
			{#await view.view_kind === 'kanban' ? import('../workspace/Project.svelte') : import('../views/Views.svelte')}
				<p role="status" class="stage">{zh ? '正在加载视图…' : 'Opening view…'}</p>
			{:then page}
				<page.default {project} {view} {session} {lang} {nav} bind:masked />
			{:catch err}<Issue {lang} error={err} />{/await}
		{/key}
	{/if}
</main>

<style>
	main {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-width: 0;
		min-height: 0;
		overflow: hidden;
	}
</style>
