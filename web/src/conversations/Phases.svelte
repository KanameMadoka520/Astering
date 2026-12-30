<script lang="ts">
	import type { RunResult } from '@sdk/types.gen'
	import type { Navigation } from '../core/navigation.svelte'
	import { phases, type Display } from './display'
	import { toolCaption } from './approval'
	import { seconds } from './format'
	import type { MessageRenderer } from './loadTranscript'
	import PhaseFold from './PhaseFold.svelte'
	let {
		run,
		prefs,
		zh,
		nav,
		renderer,
	}: { run: RunResult; prefs: Display; zh: boolean; nav: Navigation; renderer: MessageRenderer } = $props()
	let limit = $state(6)
	const items = $derived(
		phases(run).filter(
			(p) => prefs.expandReasoning || p.tools.length || p.calls.length || (prefs.showIntermediate && p.text),
		),
	)
	const start = $derived(Math.max(0, items.length - limit))
</script>

{#if items.length}
	<div class="ar-phases">
		{#if start}
			<button class="action" onclick={() => (limit += 12)}>
				{zh ? '展开更早的步骤' : 'Show earlier steps'} · {start}
			</button>
		{/if}
		{#each items.slice(start) as phase, i (i + start)}
			<div class="phase">
				{#if prefs.showIntermediate && phase.text}
					<div data-intermediate><renderer.default text={phase.text} {nav} {zh} /></div>
				{/if}
				<PhaseFold
					prefer={prefs.expandReasoning}
					summary={(zh ? '第 ' + phase.round + ' 轮' : 'Round ' + phase.round) +
						' · ' +
						(phase.model || run.model || '—') +
						' · ' +
						seconds(phase.duration)}
				>
					<small>
						{zh ? '输入 / 输出' : 'Input / output'} · {phase.usage?.reported
							? (phase.usage.input ?? '—') + ' / ' + (phase.usage.output ?? '—')
							: '—'}
						{#if phase.usage?.reasoning_reported}
							· {zh ? '推理用量' : 'Reasoning tokens'} {phase.usage.reasoning ?? '—'}{/if}
					</small>
					{#if phase.tools.length}<small>
							{zh ? '请求的工具' : 'Requested tools'} · {phase.tools.map((tool) => toolCaption(tool, zh)).join(' / ')}
						</small>{/if}
				</PhaseFold>
				{#each phase.calls as call}
					<PhaseFold
						prefer={prefs.expandToolDetails}
						summary={toolCaption(call.tool, zh) +
							' · ' +
							(call.success ? (zh ? '完成' : 'Completed') : zh ? '失败' : 'Failed') +
							' · ' +
							seconds(call.duration_ms)}
					>
						{#if call.result}
							<pre>{call.result}</pre>
						{:else}
							<small>{zh ? '无文本回执' : 'No text receipt'}</small>
						{/if}
					</PhaseFold>
				{/each}
				{#if phase.tools.length > phase.calls.length}
					<small>
						{zh ? '请求的工具' : 'Requested tools'} · {phase.tools.slice(phase.calls.length).map((tool) => toolCaption(tool, zh)).join(' / ')}
					</small>
				{/if}
			</div>
		{/each}
	</div>
{/if}

<style>
	.ar-phases {
		margin: 8px 0 12px;
		display: grid;
		gap: 8px;
		grid-template-columns: minmax(0, 1fr);
	}
	.phase {
		padding-left: 12px;
		border-left: 2px solid var(--line);
		position: relative;
		overflow-wrap: anywhere;
	}
	.phase::before {
		content: '';
		position: absolute;
		left: -4px;
		top: 14px;
		width: 6px;
		height: 6px;
		background: var(--blue);
	}
	.phase :global(.ar-content) {
		font-size: 0.91rem;
	}
	small {
		display: block;
		padding: 2px 0 4px 12px;
	}
	pre {
		padding: 8px;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		background: var(--paper);
		font:
			0.8rem/1.5 ui-monospace,
			monospace;
		max-height: min(180px, 30dvh);
		overflow: auto;
	}
</style>
