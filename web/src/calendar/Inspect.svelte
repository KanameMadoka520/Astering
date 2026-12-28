<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import { taskQuery } from '../core/projects'
	import { boardView } from '../core/navigation.svelte'
	import type { Context } from './model'
	import Drawer from '../board/Drawer.svelte'
	import Sheet from './Sheet.svelte'
	import '../board/board.css'
	let { nav, session, projects, lang }: Context = $props()
	const task = createQuery(() => taskQuery(session, nav.current.task))
	let project = $derived(projects.find((p) => p.id === task.data?.project_id))
	let view = $derived(boardView(project) ?? project?.views?.[0])
	let zh = $derived(lang === 'zh-CN')
</script>

{#if nav.current.task}
	<div class="ba-board calendar-detail">
		{#if task.data && task.data.id === nav.current.task && project && view}
			{#key task.data.id}
				<Sheet
					{session}
					{lang}
					{nav}
					{project}
					{view}
					task={task.data}
					retryDetail={task.isError ? () => void task.refetch() : undefined}
				/>
			{/key}
		{:else}
			<Drawer
				title={zh ? '任务详情' : 'Task details'}
				closeLabel={zh ? '关闭' : 'Close'}
				dismiss={() => nav.select(null)}
			>
				{#if task.isError || (task.data && (!view || !project))}
					<p role="alert">
						{zh ? '无法打开任务，请检查网络和访问权限。' : 'Check your network and task access.'}
					</p>
					<button class="action frame" onclick={() => task.refetch()}>{zh ? '重试' : 'Retry'}</button>
				{:else}
					<p role="status">{zh ? '正在读取任务…' : 'Loading task…'}</p>
				{/if}
			</Drawer>
		{/if}
	</div>
{/if}

<style>
	/* Inherit the shared task controls without reserving another grid row. */
	.calendar-detail {
		display: contents;
	}
</style>
