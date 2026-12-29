<script lang="ts">
	import { ListChecks, ChartGantt, Table2, Kanban, ChevronDown } from '@lucide/svelte'
	import type { Project, ProjectView, Lang } from './types'
	import { localize } from '../i18n/messages.svelte'
	import { labelFor } from '../views/labels'
	let {
		project,
		view,
		lang,
		onselect,
		manage,
	}: {
		project: Project
		view: ProjectView
		lang: Lang
		onselect: (view: ProjectView) => void
		manage?: () => void
	} = $props()
	const icons = { list: ListChecks, gantt: ChartGantt, table: Table2, kanban: Kanban }
	let Icon = $derived(icons[view.view_kind ?? 'list'])
	let zh = $derived(lang === 'zh-CN')
	function choose(id: number) {
		if (id === 0 && manage) return manage()
		const next = project.views?.find((v) => v.id === id)
		if (next) onselect(next)
	}
</script>

<label title={localize('menu.views', zh ? '切换项目视图' : 'Switch view')}>
	<Icon size={16} /><span>{labelFor(view, lang)}</span><ChevronDown size={12} />
	<select
		aria-label={localize('menu.views', zh ? '项目视图' : 'Project view')}
		value={view.id}
		onchange={(e) => {
			const el = e.currentTarget
			const id = Number(el.value)
			el.value = String(view.id)
			choose(id)
		}}
	>
		{#each project.views ?? [] as option (option.id)}
			<option value={option.id}>{labelFor(option, lang)}</option>
		{/each}
		{#if manage && project.max_permission === 2 && !project.is_archived}
			<option value="0">{localize('project.views.header', zh ? '管理视图…' : 'Manage views…')}</option>
		{/if}
	</select>
</label>

<style>
	label {
		min-width: 0;
		flex-shrink: 0;
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 34px;
		padding-inline: 9px;
		position: relative;
		background: var(--ink);
		color: var(--surface);
		font-size: 0.875rem;
		font-weight: 650;
	}
	label:focus-within {
		outline: 2px solid var(--blue);
		outline-offset: 2px;
	}
	span {
		max-width: 9rem;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	select {
		position: absolute;
		inset: 0;
		opacity: 0;
		width: 100%;
		height: 100%;
		cursor: pointer;
		color: var(--ink);
		background: var(--surface);
	}
	@container board (max-width: 1150px) or (max-width: 72rem) {
		span {
			display: none;
		}
		label {
			padding-inline: 6px;
			gap: 3px;
		}
	}
	@media (pointer: coarse), (max-width: 640px) {
		label {
			min-height: 44px;
			min-width: 44px;
			justify-content: center;
		}
		select {
			font-size: 1rem;
		}
	}
</style>
