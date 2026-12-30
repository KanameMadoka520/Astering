<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount, untrack } from 'svelte'
	import { Layers3, Map, Minus, Plus, RotateCcw } from '@lucide/svelte'
	import type { Book, Space, Context, Entry } from './model'
	import { pad } from './model'
	import LensIndex from './LensIndex.svelte'
	import LensPlate from './LensPlate.svelte'
	import type { LensLocation } from './positions'
	import { COMPASS_KINDS } from './constants'
	import { displayPreference } from '../core/displayPreference'
	import { observeDisplay, qualityLevel, type Display } from '../terrain/schedule'
	import type { Orrery } from './orrery'
	let {
		lang,
		session,
		space,
		selected,
		change,
		total,
		rows,
		scope,
		resume,
		unavailable,
		read,
	}: Pick<Context, 'lang' | 'session'> & {
		space: Space
		selected: Book['kind']
		change: (kind: Book['kind']) => void
		total?: number
		rows: Entry[]
		scope: string
		resume?: LensLocation
		unavailable: boolean
		read: (lens: LensLocation) => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let leaders: SVGSVGElement
	let host: HTMLDivElement
	let stage = $state<HTMLDivElement>(),
		control = $state.raw<Orrery | undefined>()
	const quality = untrack(() =>
		displayPreference(
			session, 'workspace.quality',
			['preview', 'auto', 'fine', 'standard', 'eco', 'static'] as const,
			'preview', 'terrain.' + session.user.id + '.quality',
		),
	)
	let mode = $state(quality.load())
	const prior = untrack(() => (resume?.quality === mode ? resume : undefined))
	let ready = $state(false),
		open = $state(!!prior?.view.open),
		flat = $state(prior?.flat ?? quality.load() === 'preview')
	let display = $state.raw<Display>()
	let explicit = $state(!!prior?.explicit)
	let failed = $state(false)
	let planeButton = $state<HTMLButtonElement>(),
		enableButton = $state<HTMLButtonElement>()
	let transfer = $state<'enable' | 'plane'>()
	$effect(() => {
		if (!transfer) return
		const next = transfer === 'enable' || failed ? enableButton : planeButton
		if (!next?.isConnected) return
		if (document.activeElement === document.body) next.focus({ preventScroll: true })
		transfer = undefined
	})
	let automatic = $derived(
		!display || mode === 'static'
			? 'static'
			: explicit
				? 'eco'
				: display.reduced
					? 'static'
					: qualityLevel(mode === 'preview' ? 'auto' : mode, display.width, display.device, false),
	)
	let level = $derived(flat ? 'static' : automatic)
	let canEnable = $derived(mode !== 'static' && (level === 'static' || failed))
	let render = $derived(
		!failed && level !== 'static' && display?.visible && display.width > 0 && display.height > 0,
	)
	const view = prior ? { ...prior.view } : { ax: 0.46, ay: 0.54, z: 1, open: 0 }
	let vector = $derived(COMPASS_KINDS.findIndex((k) => k === selected))
	function choose(i: number) {
		const name = COMPASS_KINDS[i]
		if (name) change(selected === name ? '' : name)
	}
	$effect(() => {
		control?.select(vector)
	})
	onMount(() => quality.watch((value) => {
		mode = value
		explicit = false
		flat = value === 'preview'
	}))
	onMount(() => observeDisplay(host, (next) => (display = next)))
	$effect(() => {
		const scene = stage
		const detail = level
		if (!scene || !render || detail === 'static') return
		let alive = true
		function shutdown() {
			alive = false
			ready = false
			drag = undefined
			control?.dispose()
			control = undefined
		}
		function fallback() {
			if (alive) failed = true
		}
		import('./orrery')
			.then(({ instrument }) => {
				if (!alive) return
				control = instrument({
					host: scene,
					level: detail,
					tint: getComputedStyle(scene).getPropertyValue('--cs-hot').trim() || '#9bffdd',
					activate: choose,
					fail: fallback,
					shown: (value) => (ready = value),
					leaders,
					to: view,
				})
			})
			.catch(fallback)
		return shutdown
	})
	let drag: { id: number; x: number; y: number; travel: number } | undefined
	function down(e: PointerEvent) {
		if (e.button !== 0 || !e.isPrimary || !ready || !stage) return
		stage.setPointerCapture(e.pointerId)
		drag = { id: e.pointerId, x: e.clientX, y: e.clientY, travel: 0 }
	}
	function move(e: PointerEvent) {
		if (drag?.id !== e.pointerId) return
		const dx = e.clientX - drag.x,
			dy = e.clientY - drag.y
		drag.travel += Math.abs(dx) + Math.abs(dy)
		drag.x = e.clientX
		drag.y = e.clientY
		control?.rotate(dx, dy)
	}
	function up(e: PointerEvent) {
		if (drag?.id !== e.pointerId) return
		if (drag.travel < 5 && stage) {
			const { left, top } = stage.getBoundingClientRect()
			control?.pick(e.clientX - left, e.clientY - top)
		}
		drag = undefined
	}
	function turn(event: KeyboardEvent) {
		if (!ready || event.metaKey || event.altKey || event.ctrlKey || event.isComposing) return
		const dx = event.key === 'ArrowRight' ? 18 : event.key === 'ArrowLeft' ? -18 : 0
		const dy = event.key === 'ArrowUp' ? -18 : event.key === 'ArrowDown' ? 18 : 0
		if (dx || dy) {
			event.preventDefault()
			control?.rotate(dx, dy)
		}
	}
	function reset() {
		open = false
		control?.reset()
	}
</script>

<section class="instrument" aria-label={zh ? '星图仪' : 'Orrery'} data-theme={space.theme}>
	<div class={['scope', { fixed: mode === 'static', resting: canEnable }]} bind:this={host}>
		<div class="code">
			<span aria-hidden="true">A · ORBIT / {pad(space.id)}</span>
			<span role="status">
				{ready
					? '3D'
					: failed
						? zh
							? '三维不可用'
							: '3D unavailable'
						: level === 'static'
							? zh
								? '平面'
								: 'Flat'
							: zh
								? '正在准备三维…'
								: 'Loading 3D…'}
			</span>
		</div>
		{#if ready}
			<button
				class="plane"
				bind:this={planeButton}
				aria-label={zh ? '切换到平面' : 'Use flat projection'}
				onclick={(event) => {
					if (!event.detail) transfer = 'enable'
					flat = true
				}}
			>
				<Map size={15} />{zh ? '平面' : 'Flat'}
			</button>
		{/if}
		{#if !ready}
			<div class="still"><LensPlate {zh} {choose} {selected} /></div>
		{/if}
		{#if render}
			<div
				class={['orbit-canvas', { ready }]}
				aria-hidden="true"
				bind:this={stage}
				onpointerdown={down}
				onpointermove={move}
				onpointerup={up}
				onpointercancel={() => (drag = undefined)}
				onlostpointercapture={() => (drag = undefined)}
			></div>
		{/if}
		<svg class={['leaders', { ready }]} aria-hidden="true" bind:this={leaders}>
			{#each COMPASS_KINDS as k, i}
				<g color={selected === k ? 'var(--cs-hot)' : '#fff'}>
					<path fill="none" stroke="currentColor" stroke-width={selected === k ? 1.8 : 1} />
					<rect
						width="34"
						height="26"
						x="-17"
						y="-13"
						fill={selected === k ? 'var(--cs-hot)' : 'var(--cs-deep)'}
						stroke="currentColor"
					/>
					<text text-anchor="middle" fill={selected === k ? 'var(--cs-deep)' : 'currentColor'} y="4">
						{pad(i + 1)}
					</text>
				</g>
			{/each}
		</svg>
		{#if ready}
			<span class="hint">{zh ? '拖动旋转，点选星轨筛选' : 'Drag to rotate. Select an orbit to filter.'}</span>
			<div class="tools">
				<button
					onkeydown={turn}
					aria-keyshortcuts="ArrowLeft ArrowRight ArrowDown ArrowUp"
					aria-pressed={open}
					onclick={() => {
						open = !open
						control?.spread(open)
					}}
				>
					<Layers3 size={15} />{open ? (zh ? '合拢' : 'Assemble') : zh ? '拆解' : 'Explode'}
				</button>
				<button
					onkeydown={turn}
					aria-label={localize('misc.zoomOut', zh ? '缩小' : 'Zoom out')}
					onclick={() => control?.zoom(0.83)}
				>
					<Minus size={17} />
				</button>
				<button
					onkeydown={turn}
					aria-label={localize('misc.zoomIn', zh ? '放大' : 'Zoom in')}
					onclick={() => control?.zoom(1.2)}
				>
					<Plus size={17} />
				</button>
				<button onkeydown={turn} aria-label={zh ? '复位' : 'Reset'} onclick={reset}>
					<RotateCcw size={15} />
				</button>
			</div>
		{:else if canEnable}
			<div class="tools enable">
				<button
					bind:this={enableButton}
					onclick={(event) => {
						if (!event.detail) transfer = 'plane'
						if (automatic === 'static' || failed) explicit = true
						flat = false
						failed = false
					}}
				>
					{zh ? '打开三维星图仪' : 'Enable 3D'}
				</button>
			</div>
		{/if}
	</div>
	<LensIndex
		{zh}
		{selected}
		{total}
		{choose}
		{change}
		{rows}
		{scope}
		resume={resume?.id}
		read={(id) => read({ id, view: { ...view }, quality: mode, flat, explicit })}
		failed={unavailable}
	/>
</section>

<style>
	.leaders {
		display: none;
		pointer-events: none;
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		font: 650 12px var(--mono);
	}
	.leaders:not(.ready) {
		visibility: hidden;
	}
	.instrument {
		display: grid;
		grid-template-columns: minmax(0, 1.8fr) minmax(312px, 1fr);
		background: var(--cs-deep);
		color: #fff;
		border-top: 1px solid #fff4;
		container: lens/inline-size;
	}
	.scope {
		position: relative;
		min-width: 0;
		min-height: clamp(390px, 36cqw, 506px);
		background:
			radial-gradient(ellipse at 50% 50%, var(--cs-mid), transparent 72%),
			radial-gradient(#fff4 0.6px, transparent 1px) 0 0/19px 19px;
	}
	.scope::before,
	.scope::after {
		content: '';
		position: absolute;
		inset: 10% 12px;
		pointer-events: none;
		border-inline: 1px solid #fff4;
	}
	.scope::after {
		inset: 12px 10%;
		border-inline: none;
		border-block: 1px solid #fff3;
	}
	.code {
		position: absolute;
		display: flex;
		gap: 12px;
		top: 24px;
		left: 26px;
		font: 11px var(--mono);
		letter-spacing: 0.1em;
		color: var(--cs-hot);
	}
	.orbit-canvas,
	.still {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
	}
	.still {
		container-type: size;
	}
	.orbit-canvas:not(.ready) {
		visibility: hidden;
	}
	.orbit-canvas.ready {
		touch-action: pan-y pinch-zoom;
		cursor: grab;
	}
	.orbit-canvas.ready:active {
		cursor: grabbing;
	}
	.tools {
		position: absolute;
		inset: auto 10px 12px auto;
		display: flex;
		gap: 3px;
	}
	button {
		background: #071521b0;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 7px;
		min-width: 38px;
		min-height: 38px;
		padding: 4px 8px;
		color: #fff;
		border: 1px solid #fff4;
		font-size: 0.81rem;
	}
	button:hover {
		border-color: var(--cs-hot);
	}
	button[aria-pressed='true'] {
		color: var(--cs-deep);
		background: var(--cs-hot);
		font-weight: 770;
	}

	@container compass (width > 820px) {
		.still {
			top: 26px;
			height: calc(100% - 78px);
		}
	}
	.hint {
		position: absolute;
		bottom: 20px;
		left: 24px;
		font-size: 0.78rem;
		color: #fffc;
	}
	.plane {
		position: absolute;
		top: 12px;
		right: 12px;
		z-index: 1;
	}
	.plane,
	.tools button {
		min-height: 44px;
		min-width: 44px;
	}
	@container lens (max-width:60rem) {
		.hint {
			display: none;
		}
	}
	@container compass (max-width:820px) {
		.instrument {
			grid-template-columns: minmax(0, 1fr);
		}
		.scope {
			--tools-height: 58px;
			--title-height: 44px;
			height: calc(clamp(155px, 52cqw, 270px) + var(--tools-height) + var(--title-height));
			min-height: 0;
		}
		.scope.fixed,
		.scope.resting {
			--tools-height: 10px;
		}
		.scope.resting {
			--title-height: max(44px, 2em);
		}
		.scope::after {
			inset: var(--title-height) 10% var(--tools-height);
		}
		.code {
			top: 16px;
			left: 16px;
			font-size: 10px;
		}
		.scope.resting .code {
			max-width: 48%;
			z-index: 1;
		}
		.scope.resting .code [aria-hidden] {
			display: none;
		}
		.plane {
			top: 0;
			right: 6px;
			border: 0;
			background: transparent;
		}
		.orbit-canvas,
		.still,
		.leaders {
			top: var(--title-height);
			height: calc(100% - var(--tools-height) - var(--title-height));
		}
		.tools {
			inset: auto 8px 8px;
		}
		.tools.enable {
			inset: 0 8px auto auto;
			max-width: 48%;
			z-index: 1;
		}
		.tools button:first-child {
			flex: 1;
		}
		.tools button :global(svg) {
			flex: none;
		}
	}
	@container lens (width < 17rem) {
		.scope:not(.fixed, .resting) {
			--tools-height: 110px;
		}
		.tools:not(.enable) {
			display: grid;
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
		.tools:not(.enable) button:first-child {
			grid-column: 1/-1;
		}
	}
</style>
