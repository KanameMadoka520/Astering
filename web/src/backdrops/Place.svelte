<script lang="ts">
	import { openView } from '../core/viewLoader'
	import type { Snippet } from 'svelte'
	import type { Session } from '../core/session'
	import type { Project } from '@sdk/types.gen'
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
</script>

<div class={['backdrop-bound', { papered: shown && painted }]}>
	{#if shown}
		<div class="backdrop-picture" aria-hidden="true">
			{#key project.id}
				{#await openView('backdrops/Picture', () => import('./Picture.svelte')) then picture}
					<picture.default
						{session}
						{project}
						brightness={brightness(session.user.settings)}
						onready={(ready) => (painted = ready)}
					/>
				{:catch}
					<div class="fallback"></div>
				{/await}
			{/key}
		</div>
	{/if}
	{@render children()}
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
	.backdrop-picture {
		position: absolute;
		inset: 0;
		pointer-events: none;
		z-index: -1;
		background: var(--paper);
	}
	.fallback {
		height: 100%;
		background: repeating-linear-gradient(45deg, transparent 0 7px, var(--line) 7px 8px);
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
		.backdrop-picture,
		.by {
			display: none;
		}
	}
</style>
