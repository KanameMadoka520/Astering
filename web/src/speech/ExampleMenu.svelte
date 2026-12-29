<script lang="ts">
	import {
		ArrowDown,
		ArrowRight,
		BookOpen,
		Calendar,
		CalendarCheck,
		ChevronRight,
		Clock,
		Compass,
		Eye,
		Folder,
		HardDrive,
		History,
		Mic,
		SlidersHorizontal,
		Star,
		Table,
		Zap,
	} from '@lucide/svelte'
	import type { Navigation } from '../core/navigation.svelte'
	import { mountedSurface } from './commands'
	import { exampleCount, examples } from './examples'

	let { nav, zh, choose }: { nav: Navigation; zh: boolean; choose: (command: string) => void } = $props()
	const icons = {
		'arrow-down': ArrowDown,
		'arrow-right': ArrowRight,
		'book-open': BookOpen,
		calendar: Calendar,
		'calendar-check': CalendarCheck,
		'chevron-right': ChevronRight,
		clock: Clock,
		compass: Compass,
		eye: Eye,
		folder: Folder,
		'hard-drive': HardDrive,
		history: History,
		microphone: Mic,
		sliders: SlidersHorizontal,
		star: Star,
		table: Table,
		bolt: Zap,
	}
	let group = $state(0)
	let items = $derived(
		examples(group, mountedSurface(nav).surface, /^\/notes\/[1-9]\d*\/?$/.test(nav.url.pathname)).map(
			([key, cn, en]) => ({ key, Icon: icons[key], words: zh ? cn : en }),
		),
	)
</script>

<section aria-label={zh ? '语音指令示例' : 'Voice command examples'}>
	<div class="steps">
		<strong>{zh ? '试试这样说，或点选执行' : 'Say or select'}</strong>
		<button type="button" data-navigation-swap onclick={() => (group = (group + 1) % exampleCount)}>
			<span aria-live="polite" aria-atomic="true">{group + 1}/{exampleCount}</span>
			{zh ? '换一组' : 'More examples'}
		</button>
	</div>
	<div class="examples">
		{#each items as { key, Icon, words } (key)}
			<button type="button" data-navigation-example={key} onclick={() => choose(words)}>
				<Icon size={16} aria-hidden="true" />
				{words}
			</button>
		{/each}
	</div>
</section>

<style>
	section {
		border-block-start: 1px solid var(--line);
		font-size: 0.81rem;
		line-height: 1.35;
	}
	.steps,
	button {
		display: flex;
		align-items: center;
		gap: 7px;
	}
	.steps {
		justify-content: space-between;
	}
	.steps span {
		white-space: nowrap;
		color: var(--muted);
		font: 500 0.72rem var(--mono);
	}
	.steps button {
		justify-content: flex-end;
		text-align: end;
	}
	button {
		min-block-size: 44px;
		text-align: start;
	}
	.examples {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 5px;
	}
	.examples button {
		background: var(--paper);
		border: 1px solid var(--line);
		border-radius: 4px;
		padding: 7px 9px;
	}
	.examples :global(svg) {
		flex: none;
	}
	button:focus-visible,
	.examples button:active {
		outline: 2px solid currentColor;
		outline-offset: -2px;
	}
	@media (hover: hover) {
		button:hover {
			background: var(--dim);
		}
	}
	@media (max-width: 22rem) {
		.steps,
		button {
			gap: 4px;
		}
		.examples button {
			padding: 6px;
			min-width: 0;
		}
	}
</style>
