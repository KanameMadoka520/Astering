<script lang="ts">
	import type { renameReview } from './renameReview'
	let { plan, zh }: { plan: NonNullable<ReturnType<typeof renameReview>>; zh: boolean } = $props()
</script>

<section data-rename-review>
	<p><strong>#{plan.id}</strong> · <bdi>{plan.project}</bdi></p>
	<dl>
		<dt>{zh ? '原标题' : 'Current title'}</dt>
		<dd><bdi>{plan.before}</bdi></dd>
		<dt>{zh ? '新标题' : 'New title'}</dt>
		<dd><bdi>{plan.after}</bdi></dd>
	</dl>
</section>

<style>
	section {
		flex-shrink: 0;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	p {
		margin: 0.3rem 0 0.65rem;
		color: var(--muted);
	}
	dl {
		display: grid;
		grid-template-columns: fit-content(32%) 1fr;
		align-items: baseline;
		margin: 0;
		border-block: 1px solid var(--line);
		background: var(--paper);
	}
	dt,
	dd {
		margin: 0;
		padding: 0.65rem 0.6rem;
		line-height: 1.55;
	}
	dt {
		font-size: 0.84rem;
		color: var(--muted);
	}
	dd {
		white-space: pre-wrap;
	}
	dt:last-of-type {
		border-inline-start: 3px solid var(--blue);
		padding-inline-start: calc(0.6rem - 3px);
	}
	dt:last-of-type,
	dd:last-of-type {
		font-weight: 700;
		color: var(--ink);
		background: color-mix(in srgb, var(--blue) 9%, var(--surface));
	}
</style>
