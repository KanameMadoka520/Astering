<script lang="ts">
	import { Boxes, HardDrive, Inbox, Link2Off, Pin, Trash2 } from '@lucide/svelte'
	import type { Scope } from './model'
	import { instance } from '../core/instance'

	let {
		zh, mode, change, disabled = false, picker = false, emptyTrash,
	}: {
		zh: boolean
		mode: Scope
		change: (mode: Scope) => void
		disabled?: boolean
		picker?: boolean
		emptyTrash?: string
	} = $props()
	const tabs = [
		['all', HardDrive, '全部文件', 'Files'],
		['team', Boxes, '项目文件', 'Project files'],
		['temporary', Inbox, '暂存', 'Temporary'],
		['pinned', Pin, '置顶', 'Pinned'],
		['orphan', Link2Off, '未引用', 'Unused'],
		['trash', Trash2, '回收站', 'Trash'],
	] as const
	const features = instance()
	const choices = $derived(tabs.filter(([key]) => {
		if (key === 'team') return !picker && features?.data?.task_attachments_enabled !== false
		return key !== 'trash' || !picker
	}))
</script>

<div class={['modes', { picker }]} role="group" aria-label={zh ? '文件范围' : 'File collection'}>
	{#each choices as [key, Icon, chinese, english] (key)}
		<button
			class="action"
			type="button"
			{disabled}
			aria-pressed={mode === key}
			aria-describedby={key === 'trash' ? emptyTrash : undefined}
			onclick={() => change(key)}
		>
			<Icon size={16} aria-hidden="true" />
			{zh ? chinese : english}
		</button>
	{/each}
</div>

<style>
	.modes {
		display: flex;
		align-items: stretch;
		gap: 2px;
		min-width: 0;
		align-self: stretch;
	}
	.modes .action {
		padding: 6px clamp(6px, 1cqw, 14px);
		min-height: 43px;
		font-size: .85rem;
		color: var(--muted);
		border-bottom: 3px solid transparent;
		line-height: 1.25;
		white-space: nowrap;
	}
	.modes .action[aria-pressed='true'] {
		background: var(--paper);
		color: var(--ink);
		border-color: var(--ink);
		font-weight: 720;
	}
	.modes .action[aria-pressed='true'] :global(svg) {
		color: var(--blue);
	}
	@container (max-width:740px) {
		.modes {
			display: grid;
			grid-template-columns: repeat(3, minmax(0, 1fr));
			width: 100%;
		}
		.modes.picker {
			grid-template-columns: repeat(4, minmax(0, 1fr));
		}
		.modes .action {
			min-height: 39px;
			padding-inline: 3px;
			gap: 4px;
			font-size: .81rem;
			overflow-wrap: anywhere;
			white-space: normal;
		}
	}
	@container (max-width:425px) {
		.modes.picker :global(svg), .modes:lang(en) :global(svg) { display:none; }
		.modes .action { font-size: .78rem; }
	}
	@container (max-width:310px) {
		.modes :global(svg) { display: none; }
	}
	@media (max-height:490px) {
		.modes .action { min-height: 32px; }
		.modes :global(svg) { display: none; }
	}
</style>
