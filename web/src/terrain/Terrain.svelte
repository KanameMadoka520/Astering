<script lang="ts">
	import { ArrowUpRight, Boxes, Crosshair, List, Map as MapIcon, RotateCcw, X } from '@lucide/svelte'
	import { onMount } from 'svelte'
	import { stations } from './stops'
	import { qualityLevel } from './schedule'
	import type { TerrainProps, Schedule, Detail } from './types'
	import Plate from './Plate.svelte'
	let props: TerrainProps = $props()
	let zh = $derived(props.lang === 'zh-CN')
	let accessible = $derived(stations(props.projects))
	let chosen = $state<number>()
	let active = $derived(
		accessible.length
			? Math.max(
					0,
					accessible.findIndex((p) => p.id === (props.selectedId ?? chosen)),
				)
			: -1,
	)
	let current = $derived(accessible[active])
	let title = $derived(zh ? '项目地图' : 'Project map')
	let subtitle = $derived(
		zh
			? '收藏优先，按最近更新显示最多三个项目。'
			: 'Up to three projects, favourites first, then recent updates.',
	)
	let sceneName = $derived(
		zh
			? { coast: '海岸高架', snow: '雪线观测', red: '赤沙阵列' }[props.scene]
			: { coast: 'Coastal viaduct', snow: 'Snow observatory', red: 'Sand array' }[props.scene],
	)
	let host = $state<HTMLElement>()
	let graphic = $state<HTMLDivElement>()
	let stage = $state.raw<Schedule>()
	let ready = $state(false)
	let visible = $state(false)
	let failed = $state(false)
	let overhead = $state(false)
	let reduce = $state(false)
	let page = $state(false)
	let width = $state(0)
	let height = $state(0)
	let pin = $state.raw<[number, number][]>([])
	let table = $state(false)
	let explicit = $state<Detail>()
	let level = $derived(
		props.quality === 'static'
			? 'static'
			: (explicit ?? qualityLevel(props.quality, width, navigator, reduce)),
	)
	let drawing = $derived(
		page &&
			visible &&
			level !== 'static' &&
			!failed &&
			!table &&
			width > 0 &&
			height > 0 &&
			accessible.length > 0,
	)
	let useList = $derived(table || !accessible.length)

	const num = (i: number) => String(i + 1).padStart(2, '0')
	let anchors = $derived(
		ready
			? pin
			: [
					[width * 0.192, height * 0.302],
					[width * 0.505, height * 0.625],
					[width * 0.785, height * 0.29],
				],
	)
	onMount(() => {
		const media = matchMedia('(prefers-reduced-motion: reduce)')
		const observer = new IntersectionObserver(([entry]) => {
			if (entry) visible = entry.isIntersecting
		})
		const resize = new ResizeObserver(([entry]) => {
			if (entry) {
				width = entry.contentRect.width
				height = entry.contentRect.height
			}
		})
		const sync = () => {
			reduce = media.matches
			page = !document.hidden
		}
		sync()
		media.addEventListener('change', sync)
		document.addEventListener('visibilitychange', sync)
		observer.observe(host!)
		resize.observe(host!)
		return () => {
			observer.disconnect()
			resize.disconnect()
			media.removeEventListener('change', sync)
			document.removeEventListener('visibilitychange', sync)
		}
	})
	$effect(() => {
		const scene = props.scene
		const mode = props.quality
		if (scene && mode) {
			explicit = undefined
			failed = false
			overhead = false
		}
	})
	$effect(() => {
		const element = graphic
		const scene = props.scene
		const detail = level
		const adapt = props.quality === 'auto'
		if (!element || !drawing || detail === 'static') return
		const controller = new AbortController()
		const { signal } = controller
		function fail() {
			if (!signal.aborted) {
				failed = true
				ready = false
			}
		}
		void import('./engine')
			.then(async (runtime) => {
				if (signal.aborted) return
				const control = await runtime.mount({
					element,
					scene,
					detail,
					signal,
					active,
					overhead,
					adapt,
					onproject: (next) => (pin = next),
					onready: () => (ready = true),
					onerror: fail,
				})
				if (signal.aborted) control.dispose()
				else stage = control
			})
			.catch(fail)
		return () => {
			controller.abort()
			stage = undefined
			ready = false
		}
	})
	$effect(() => stage?.focus(active))
	function select(index: number) {
		const next = accessible[index]
		if (!next) return
		chosen = next.id
		if (props.onselect) props.onselect(next)
		else props.onopen(next)
	}
	function navigate(event: KeyboardEvent, index: number) {
		const targets: Record<string, number> = {
			ArrowLeft: index - 1,
			ArrowRight: index + 1,
			Home: 0,
			End: accessible.length - 1,
		}
		if (
			!Object.hasOwn(targets, event.key) ||
			event.isComposing ||
			event.altKey ||
			event.metaKey ||
			event.ctrlKey
		)
			return
		const next = targets[event.key]
		if (!accessible[next]) return
		event.preventDefault()
		host
			?.querySelector<HTMLButtonElement>('[data-station-index="' + next + '"]')
			?.focus({ preventScroll: true })
		if (props.onselect) select(next)
	}
	function show3d() {
		failed = false
		explicit = 'eco'
	}
</script>

<section
	class={['terrain', props.scene, { ready }]}
	aria-label={title}
	bind:this={host}
	data-terrain={useList ? 'list' : ready ? '3d' : drawing ? 'loading' : 'static'}
>
	{#if !useList}
		{#if !ready}<Plate />{/if}
		<div class="surface" bind:this={graphic} aria-hidden="true"></div>
		<div class="corners" aria-hidden="true"></div>
		{#each accessible as project, i (project.id)}
			{const x = $derived(anchors[i]?.[0] ?? 0)}
			{const y = $derived(anchors[i]?.[1] ?? 0)}
			{const bottom = $derived(i === 1)}
			{const safe = $derived(width < 570 ? 28 : Math.min(width * 0.111, 100))}
			{const origin = $derived(Math.max(safe, Math.min(width - safe, x)))}
			<svg class={['lead', { hot: i === active }]} aria-hidden="true">
				<line x1={x} y1={y} x2={origin} y2={bottom ? height - 33 : 35} />
				<circle cx={x} cy={y} r={i === active ? 11 : 7} />
				<path transform={'translate(' + x + ' ' + y + ')'} d="M0 -6L6 0L0 6L-6 0Z" />
			</svg>
			<button
				class={['flag', { bottom }]}
				title={project.title}
				aria-pressed={i === active}
				aria-label={num(i) + ' ' + project.title}
				style:left={origin + 'px'}
				data-station-index={i}
				onkeydown={(e) => navigate(e, i)}
				onclick={() => select(i)}
			>
				<b>{num(i)}</b><span>{project.title}</span>
			</button>
		{/each}
		<div class="tools">
			{#if ready}
				<button
					class="key"
					aria-label={zh ? '俯视' : 'Overhead'}
					title={zh ? '俯视' : 'Overhead'}
					aria-pressed={overhead}
					onclick={() => {
						overhead = !overhead
						stage?.top(overhead)
					}}
				>
					<MapIcon size={17} />
				</button>
				<button
					class="key"
					aria-label={zh ? '归位' : 'Reset view'}
					title={zh ? '归位' : 'Reset view'}
					onclick={() => {
						overhead = false
						stage?.reset()
					}}
				>
					<RotateCcw size={16} />
				</button>
			{:else if props.quality !== 'static' && (level === 'static' || failed)}
				<button
					class="key"
					aria-label={zh ? '打开三维地图' : 'Enable 3D'}
					title={zh ? '打开三维地图' : 'Enable 3D'}
					onclick={show3d}
				>
					<Boxes size={17} />
				</button>
			{/if}
			<button
				class="key"
				aria-label={zh ? '项目列表' : 'Project list'}
				title={subtitle}
				onclick={() => (table = true)}
			>
				<List size={18} />
			</button>
		</div>
		<div class="legend" title={subtitle}>
			<Crosshair size={14} />
			<span>{sceneName}</span>
		</div>
		{#if current}
			<button
				class="jump"
				aria-label={(zh ? '打开 ' : 'Open ') + current.title}
				onclick={() => props.onopen(current!)}
			>
				<span>{current.title}</span><ArrowUpRight size={16} />
			</button>
		{/if}
	{:else}
		<div class="directory">
			<header>
				<strong>{title}</strong>
				{#if accessible.length}
					<button class="key" aria-label={zh ? '返回地图' : 'Back to map'} onclick={() => (table = false)}>
						<X size={18} />
					</button>
				{/if}
			</header>
			<p>{accessible.length ? subtitle : zh ? '还没有可定位的项目。' : 'No active projects to locate.'}</p>
			{#each accessible as project, i (project.id)}
				<div class={['row', { chosen: i === active }]}>
					<button class="select" aria-pressed={i === active} onclick={() => select(i)}>
						<b>{num(i)}</b>{project.title}
					</button>
					{#if props.onselect}
						<button
							class="key"
							aria-label={(zh ? '打开 ' : 'Open ') + project.title}
							onclick={() => props.onopen(project)}
						>
							<ArrowUpRight size={19} />
						</button>
					{/if}
				</div>
			{/each}
			{#if props.onmore}<button class="action" onclick={props.onmore}>
					{zh ? '全部项目' : 'All projects'}<ArrowUpRight size={16} />
				</button>{/if}
		</div>
	{/if}
</section>

<style>
	.terrain {
		--sea: #b6d2d7;
		--stock: #f4f4f1;
		--dark: #1d2126;
		--mono-font: var(--mono, monospace);
		container: chart / inline-size;
		isolation: isolate;
		position: absolute;
		inset: 0;
		overflow: hidden;
		color: var(--dark);
		background:
			radial-gradient(#17232d1d 0.75px, transparent 1px) 2px 2px/9px 9px,
			var(--stock);
	}
	.terrain.red {
		--sea: #cfb296;
		--stock: #f6eee3;
	}
	.terrain.snow {
		--sea: #c1d9e7;
		--stock: #f0f7fb;
	}
	.surface,
	.lead,
	.corners {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
	}
	.surface {
		touch-action: pan-y pinch-zoom;
	}
	.ready .surface {
		cursor: grab;
	}
	.ready .surface:active {
		cursor: grabbing;
	}
	.ready .surface :global(canvas) {
		animation: register 0.18s var(--ease, ease-out);
	}
	@keyframes register {
		from {
			opacity: 0.63;
		}
		to {
			opacity: 1;
		}
	}
	.corners,
	.lead {
		pointer-events: none;
	}
	.corners {
		inset: 10px;
		width: auto;
		height: auto;
		background:
			linear-gradient(to right, #19252a 1px, transparent 1px) 0 0/12% 6px repeat-x,
			linear-gradient(to right, #19252a 1px, transparent 1px) 0 100%/12% 6px repeat-x;
		opacity: 0.63;
	}
	.lead {
		fill: var(--stock);
		stroke: var(--dark);
		stroke-width: 1;
	}
	.lead line {
		stroke-width: 1.2;
	}
	.lead circle {
		fill: none;
		stroke-width: 1;
	}
	.lead path {
		fill: var(--dark);
		stroke: white;
	}
	.lead.hot path {
		fill: var(--accent);
		stroke: var(--dark);
		stroke-width: 1.5;
	}
	.flag,
	.key,
	.legend,
	.jump {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		font-size: 0.8125rem;
		font-weight: 690;
		background: #fff;
		color: var(--dark);
		min-height: 36px;
		border: 0;
	}
	.key {
		width: 36px;
	}
	.flag,
	.tools,
	.legend,
	.jump {
		position: absolute;
	}
	.tools {
		right: 12px;
		bottom: 12px;
		display: flex;
		gap: 2px;
	}
	.flag {
		transform: translateX(-50%);
		top: 15px;
		max-width: min(21cqi, 12rem);
		box-shadow: 0 2px 5px #24272a21;
	}
	.flag.bottom {
		top: auto;
		bottom: 13px;
	}
	.flag b,
	.select b {
		font: 750 0.875rem var(--mono-font);
		color: white;
		background: var(--dark);
		min-width: 36px;
		min-height: 36px;
		display: grid;
		place-items: center;
		align-self: stretch;
	}
	.flag span,
	.jump span {
		padding: 0 10px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		min-width: 0;
	}
	.flag[aria-pressed='true'],
	.key[aria-pressed='true'] {
		background: var(--dark);
		color: white;
	}
	.flag[aria-pressed='true'] b,
	.select[aria-pressed='true'] b {
		color: var(--dark);
		background: var(--accent);
	}
	.legend {
		bottom: 12px;
		left: 12px;
		gap: 7px;
		background: var(--stock);
		padding: 4px 8px;
		font-size: 0.75rem;
	}
	.jump {
		display: none;
	}
	.terrain button:focus-visible {
		outline: 2px solid #0871b3;
		outline-offset: -3px;
	}
	.terrain .key:hover {
		box-shadow: inset 0 -3px 0 var(--accent);
	}
	.terrain .flag:hover b {
		box-shadow: inset 0 -3px 0 var(--accent);
	}
	.terrain .flag:hover span {
		text-decoration: underline;
		text-underline-offset: 0.22em;
	}
	@media (prefers-reduced-motion: reduce) {
		.ready .surface :global(canvas) {
			animation: none;
		}
	}
	@media (forced-colors: active) {
		.terrain button {
			border: 1px solid ButtonText;
		}
	}
	.directory {
		position: absolute;
		inset: 0;
		padding: 16px min(4vw, 36px);
		background: var(--surface);
		color: var(--ink);
		overflow: auto;
	}
	.directory header,
	.row {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	.directory p {
		font-size: 0.875rem;
		margin: 6px 0 12px;
		color: var(--muted);
	}
	.row {
		border-top: 1px solid var(--line);
		gap: 8px;
	}
	.select {
		display: flex;
		min-width: 0;
		gap: 12px;
		align-items: center;
		overflow-wrap: anywhere;
		flex: 1;
		font-size: 0.9375rem;
		padding: 5px 0;
		text-align: start;
	}
	.chosen .select {
		font-weight: 770;
	}
	.directory .key {
		background: var(--surface);
		color: var(--ink);
	}
	@media (pointer: coarse) {
		.key,
		.flag,
		.flag b {
			min-width: 44px;
			min-height: 44px;
		}
	}
	@container chart (max-width:570px) {
		.flag,
		.flag b,
		.key {
			min-width: 44px;
			min-height: 44px;
		}
		.flag {
			top: 7px;
		}
		.flag.bottom {
			bottom: 7px;
		}
		.flag span,
		.legend {
			display: none;
		}
		.tools {
			right: 6px;
			bottom: 7px;
			flex-direction: column;
			gap: 1px;
		}
		.tools .key {
			background: #fffe;
		}
		.tools .key[aria-pressed='true'] {
			background: var(--dark);
		}
		.jump {
			bottom: 7px;
			left: 6px;
			max-width: 32%;
			display: flex;
			min-height: 44px;
		}
		.jump span {
			padding: 0 4px;
		}
		.jump :global(svg) {
			flex: none;
		}
		.directory {
			padding: 8px 12px;
		}
		.directory p {
			font-size: 0.8125rem;
		}
	}
</style>
