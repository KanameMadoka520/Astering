<script lang="ts">
	import { onDestroy, untrack } from 'svelte'
	import { boardSource } from '../core/projects'
	import { projectURL } from '../core/navigation.svelte'
	import type { Project, ProjectView, Task } from '../board/types'
	import { BoardModel } from '../board/model.svelte'
	import Detail from '../board/Detail.svelte'
	import type { Context } from './model'
	let {
		session,
		lang,
		nav,
		task,
		retryDetail,
		project,
		view,
	}: Omit<Context, 'projects'> & {
		task: Task
		retryDetail?: () => void
		project: Project
		view: ProjectView
	} = $props()
	const source = untrack(() => boardSource(session, project, view))
	const board = new BoardModel(() => ({
		project,
		view,
		lang,
		userId: session.user.id!,
		timezone: session.user.settings?.timezone,
		apiBaseUrl: location.origin + '/api/v2',
		selection: task.id!,
		detail: task,
		retryDetail,
		buckets: [],
		onselect: nav.select,
		guard: nav.guard,
		clean: nav.clean,
		canReload: nav.canReload,
		onlinked: (id: number) => nav.select(id, true),
		...source.actions,
	}))
	onDestroy(() => board.dispose())
</script>

<Detail {board} shortcuts returnToProject={() => nav.go(projectURL(project, session.user.settings))} />
