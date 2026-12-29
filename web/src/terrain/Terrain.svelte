<script lang="ts">
	import { ArrowUpRight, Boxes, Crosshair, List, Map as MapIcon, RotateCcw, X } from '@lucide/svelte'
	import { onMount, tick } from 'svelte'
	import { stationCode, stations } from './stops'
	import { observeDisplay, qualityLevel, type Display } from './schedule'
	import type { TerrainProps, Schedule, Detail } from './types'
	import Plate from './Plate.svelte'
	import coast from '../workspace/relief/coast-1152.webp'
	import snow from '../workspace/relief/snow-1152.webp'
	import red from '../workspace/relief/red-1152.webp'
	import coastSmall from '../workspace/relief/coast-576.webp'
	import snowSmall from '../workspace/relief/snow-576.webp'
	import redSmall from '../workspace/relief/red-576.webp'

	let props: TerrainProps & { preview?: boolean } = $props()
	let zh = $derived(props.lang === 'zh-CN')
	let accessible = $derived(stations(props.projects))
	let chosen = $state<number>()
	let active = $derived(
		accessible.length && props.selectedId !== null
			? Math.max(
					0,
					accessible.findIndex((p) => p.id === (props.selectedId ?? chosen)),
				)
			: -1,
	)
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
	let failed = $state(false)
	let overhead = $state(false)
	let display = $state.raw<Display>()
	let width = $derived(display?.width ?? 0)
	let height = $derived(display?.height ?? 0)
	let pin = $state.raw<[number, number][]>([])
	let table = $state(false)
	let explicit = $state<Detail>()
	let expanded = $state(false)
	let automatic = $derived(
		display ? qualityLevel(props.quality, width, display.device, display.reduced) : 'static',
	)
	let level = $derived(
		props.quality === 'static' || (props.preview && !expanded) ? 'static' : (explicit ?? automatic),
	)
	let drawing = $derived(
		display?.visible &&
			level !== 'static' &&
			!failed &&
			!table &&
			width > 0 &&
			height > 0 &&
			accessible.length > 0,
	)
	let useList = $derived(table || !accessible.length)

	const num = (i: number) => String(i + 1).padStart(2, '0')
	// The static and live views use the same orthographic projection. Normalised
	// offsets come from the neutral, unlabelled export in dashboard-design.mjs.
	const offsets = [
		[-0.287371, -0.078479],
		[0.012026, 0.074977],
		[0.26895, -0.140304],
	] as const
	const small = { coast: coastSmall, snow: snowSmall, red: redSmall }
	const large = { coast, snow, red }
	let span = $derived(Math.min(width, height * 2.08))
	let loaded = $state('')
	let raster = $derived.by(() => {
		const link = display?.device.connection
		if (!width || !height || !display?.visible || link?.saveData || ready || useList) return ''
		if (link?.effectiveType === '2g' || link?.effectiveType === 'slow-2g') return ''
		if (!props.preview && !failed && level !== 'static') return ''
		return (span <= 576 || link?.effectiveType === '3g' ? small : large)[props.scene]
	})
	$effect(() => {
		if (!raster) loaded = ''
	})
	let printed = $derived(!!raster && raster === loaded)
	let anchors = $derived(
		ready
			? pin
			: printed
				? offsets.map(([x, y]) => [width / 2 + span * x, height / 2 + span * y])
				: [
						[width * 0.192, height * 0.302],
						[width * 0.505, height * 0.625],
						[width * 0.785, height * 0.29],
					],
	)
	let toggle = $derived(
		ready
			? zh
				? '切换到静态地图'
				: 'Use static map'
			: drawing
				? zh
					? '取消加载三维地图'
					: 'Cancel loading 3D'
				: zh
					? '打开三维地图'
					: 'Enable 3D',
	)
	let status = $derived(
		failed
			? zh
				? '三维不可用'
				: '3D unavailable'
			: ready
				? '3D'
				: drawing
					? zh
						? '加载三维地图…'
						: 'Loading 3D…'
					: zh
						? '静态'
						: 'Static',
	)
	onMount(() => observeDisplay(host!, (next) => (display = next)))
	$effect(() => {
		const scene = props.scene
		const mode = props.preview ? 'preview' : props.quality
		if (scene && mode) {
			expanded = false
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
	function toggle3d() {
		if (drawing && !ready) {
			expanded = false
			explicit = undefined
			return
		}
		expanded = !ready
		explicit = expanded && (automatic === 'static' || failed) ? 'eco' : undefined
		failed = false
	}
	async function directory(open: boolean) {
		table = open
		await tick()
		host
			?.querySelector<HTMLButtonElement>(open ? '.directory header .key' : '.tools button:last-child')
			?.focus({ preventScroll: true })
	}
</script>

<section
	class={['terrain', props.scene, { ready }]}
	aria-label={title}
	bind:this={host}
	data-terrain={useList ? 'list' : ready ? '3d' : drawing ? 'loading' : 'static'}
>
	{#if !useList}
		{#if !ready && !printed}<Plate />{/if}
		{#if raster}
			{#key raster}
				<img
					class={['relief', { printed }]}
					style:width={span + 'px'}
					src={raster}
					alt=""
					decoding="async"
					fetchpriority="low"
					onload={(e) => (loaded = e.currentTarget.getAttribute('src') ?? '')}
					onerror={() => (loaded = '')}
				/>
			{/key}
		{/if}
		<div class="surface" bind:this={graphic} aria-hidden="true"></div>
		<div class="corners" aria-hidden="true"></div>
		{#each accessible as project, i (project.id)}
			{const code = $derived(stationCode(project))}
			{const x = $derived(anchors[i]?.[0] ?? 0)}
			{const y = $derived(anchors[i]?.[1] ?? 0)}
			{const bottom = $derived(i === 1)}
			{const safe = $derived(width < 570 ? 28 : Math.min(width * 0.111, 100))}
			{const origin = $derived(Math.max(safe, Math.min(width - safe, x)))}
			<svg class={['lead', { hot: i === active }]} aria-hidden="true">
				<line x1={x} y1={y} x2={origin} y2={bottom ? height - 33 : 35} />
				{#if i === active && !ready}
					<g transform={'translate(' + x + ' ' + y + ')'} class="sight">
						<circle r="31" stroke-dasharray="53 8 2 4 25 6" />
						<circle r="35" stroke-dasharray="1 9" />
						<path d="M-39 0h9M30 0h9M0 -39v9M0 30v9" />
					</g>
				{/if}
				<circle cx={x} cy={y} r={i === active ? 11 : 7} />
				<path transform={'translate(' + x + ' ' + y + ')'} d="M0 -6L6 0L0 6L-6 0Z" />
			</svg>
			<button
				class={['flag', { bottom }]}
				title={project.title}
				aria-pressed={i === active}
				aria-label={num(i) + ' ' + code + ' · ' + project.title}
				style:left={origin + 'px'}
				data-station-index={i}
				onkeydown={(e) => navigate(e, i)}
				onclick={() => select(i)}
			>
				<b>{num(i)}</b><span class="station-code">{code}</span>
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
			{/if}
			{#if props.preview || (props.quality !== 'static' && (level === 'static' || failed))}
				<button class="key dimension" aria-label={toggle} title={toggle} onclick={toggle3d}>
					<Boxes size={17} /><span aria-hidden="true">{ready || drawing ? '2D' : '3D'}</span>
				</button>
			{/if}
			<button
				class="key"
				aria-label={zh ? '项目列表' : 'Project list'}
				title={subtitle}
				onclick={() => directory(true)}
			>
				<List size={18} />
			</button>
		</div>
		<div class="legend" title={subtitle}>
			<Crosshair size={14} />
			<span>{sceneName}</span>
			<b role="status">{status}</b>
		</div>
	{:else}
		<div class="directory">
			<header>
				<strong>{title}</strong>
				{#if props.onmore}<button class="action" onclick={props.onmore}>
						{zh ? '全部项目' : 'All projects'}<ArrowUpRight size={16} />
					</button>{/if}
				{#if accessible.length}
					<button class="key" aria-label={zh ? '返回地图' : 'Back to map'} onclick={() => directory(false)}>
						<X size={18} />
					</button>
				{/if}
			</header>
			<p class={{ hint: accessible.length > 0 }}>
				{accessible.length ? subtitle : zh ? '还没有可定位的项目。' : 'No active projects to locate.'}
			</p>
			{#each accessible as project, i (project.id)}
				<div class={['row', { chosen: i === active }]}>
					<button class="select" aria-pressed={i === active} onclick={() => select(i)}>
						<b>{num(i)}</b>
						<span class="row-name">
							{project.title}<small class="station-code">{stationCode(project)}</small>
						</span>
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
	.relief {
		pointer-events: none;
		opacity: 0;
		position: absolute;
		top: 50%;
		left: 50%;
		transform: translate(-50%, -50%);
		mask-image: linear-gradient(transparent, black 10%, black 90%, transparent);
	}
	.printed {
		opacity: 1;
	}
	.sight {
		opacity: 0.75;
	}
	.sight circle + circle {
		stroke-width: 4;
	}
	.surface {
		touch-action: pan-y pinch-zoom;
	}
	.surface :global(canvas) {
		pointer-events: none;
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
	.legend {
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
	.legend {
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
		min-width: max(36px, 2.45ch);
		flex: none;
		min-height: 36px;
		display: grid;
		place-items: center;
		align-self: stretch;
	}
	.station-code {
		font: 680 0.75rem var(--mono-font);
		overflow-wrap: anywhere;
	}
	.flag .station-code {
		padding: 3px 7px;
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
	.legend b {
		border-inline-start: 1px solid currentColor;
		padding-inline-start: 7px;
	}
	.dimension {
		width: auto;
		padding: 0 10px;
		gap: 5px;
		font-family: var(--mono-font);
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
		.terrain button[aria-pressed='true'] {
			outline: 3px solid Highlight;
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
	.directory header {
		flex-wrap: wrap;
		gap: 5px;
	}
	.directory .action {
		margin-inline-start: auto;
	}
	.directory .key {
		flex: none;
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
	.row-name .station-code {
		display: inline-block;
		margin-inline-start: 0.65em;
		color: var(--muted);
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
		.flag .station-code,
		.legend span,
		.legend :global(svg) {
			display: none;
		}
		.legend {
			top: 7px;
			left: 50%;
			transform: translateX(-50%);
			min-height: 26px;
			height: fit-content;
			padding: 4px 6px;
			font-size: min(0.75rem, 14px);
			text-align: center;
			max-width: 36%;
			overflow-wrap: anywhere;
		}
		.legend b {
			border: 0;
			padding: 0;
		}
		.dimension {
			padding: 0;
			font-size: min(0.8125rem, 15px);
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
		.tools .key.dimension {
			position: absolute;
			left: calc(56px - 100cqi);
			bottom: 0;
			width: 66px;
			display: inline-flex;
			gap: 5px;
		}
		.tools .key[aria-pressed='true'] {
			background: var(--dark);
		}
		.directory {
			padding: 1px 12px;
		}
		.directory .hint {
			display: none;
		}
		.directory .select {
			padding: 4px 0;
		}
		.directory .action {
			font-size: 0.8125rem;
		}
	}
	@container chart (max-width: 22rem) {
		.directory header:has(.action) strong {
			display: none;
		}
		.directory header .action {
			margin-inline-start: 0;
		}
	}
</style>
