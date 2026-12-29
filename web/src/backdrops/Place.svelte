<script lang="ts">
	import { openView } from '../core/viewLoader'
	import { tick, type Snippet } from 'svelte'
	import type { Session } from '../core/session'
	import type { Project } from '@sdk/types.gen'
	import BackdropIssue from './BackdropIssue.svelte'
	import { brightness, hasImage, unsplash } from './model'
	let {
		session,
		project,
		masked,
		children,
	}: { session: Session; project: Project; masked: boolean; children: Snippet } = $props()
	let shown = $derived(!masked && !session.guest && hasImage(project))
	let painted = $state(false)
	let by = $derived(shown && unsplash(project))
	let view = $state<HTMLDivElement>()
	let attempts = $state(0)
	let picture = $derived(shown ? openView('backdrops/Picture', () => import('./Picture.svelte'), attempts > 0) : undefined)
	let retryTrigger: HTMLButtonElement | undefined
	$effect(() => {
		if (!shown) retryTrigger = undefined
	})
	function retry(run: () => void, trigger: HTMLButtonElement) {
		retryTrigger = document.activeElement === trigger ? trigger : undefined
		run()
	}
	async function ready(value: boolean) {
		painted = value
		const trigger = retryTrigger
		if (!value || !trigger) return
		retryTrigger = undefined
		await tick()
		if (shown && !trigger.isConnected && document.activeElement === document.body)
			view?.querySelector<HTMLButtonElement>('.ba-project')?.focus({ preventScroll: true })
	}
</script>

{#snippet problem(run: (() => void) | undefined, busy: boolean)}
	<BackdropIssue tray {busy} retry={run ? (trigger) => retry(run, trigger) : undefined} />
{/snippet}

<div class={['backdrop-bound', { papered: shown && painted }]} bind:this={view}>
	{@render children()}
	{#if shown && picture}
		{#key project.id}
			{#await picture then component}
				<component.default
					{session}
					{project}
					placed
					brightness={brightness(session.user.settings)}
					onready={ready}
					{problem}
				/>
			{:catch}
				{@render problem(() => attempts++, false)}
			{/await}
		{/key}
	{/if}
	{#if by && painted}
		<a class="by" href={by.url} rel="noreferrer noopener" target="_blank">{by.name} · Unsplash</a>
	{/if}
</div>

<style>
	.backdrop-bound {
		display: flex;
		flex-direction: column;
		position: relative;
		isolation: isolate;
		flex: 1;
		min-width: 0;
		min-height: 0;
	}
	.backdrop-bound > :global(img.project-backdrop) {
		position: absolute;
		inset: 0;
		pointer-events: none;
		z-index: -1;
		background: var(--paper);
	}
	.papered :global(.ba-board) {
		background: color-mix(in srgb, var(--paper) 18%, transparent);
	}
	.papered :global(.ba-board.views) {
		background: color-mix(in srgb, var(--paper) 62%, transparent);
	}
	.papered :global(.ba-board .survey) {
		display: none;
	}
	.papered :global(.ba-board .ba-layout) {
		background-image: none;
	}
	.papered :global(.ba-board .lane .add),
	.papered :global(.ba-board .lane .empty),
	.papered :global(.ba-board .ba-empty) {
		background: color-mix(in srgb, var(--surface) 92%, transparent);
	}
	.by {
		align-self: flex-end;
		font-size: 0.72rem;
		color: var(--ink);
		background: var(--surface);
		padding: 3px 8px;
		max-width: 100%;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}
	@media print, (forced-colors: active) {
		.backdrop-bound > :global(img.project-backdrop),
		.by {
			display: none;
		}
	}
</style>
