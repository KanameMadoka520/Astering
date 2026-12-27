<script lang="ts">
	import { onMount, untrack } from 'svelte'
	import { Layers3, Maximize2, Minus, Plus, RotateCcw } from '@lucide/svelte'
	import type { Book, Space, Context } from './model'
	import { pad, kindName } from './model'
	import { COMPASS_KINDS } from './constants'
	import { readPreference } from '../shell/prefs'
	import { observeDisplay, qualityLevel, type Display } from '../terrain/schedule'
	import type { Orrery } from './orrery'
	let {
		lang,
		session,
		space,
		selected,
		change,
		total,
	}: Pick<Context, 'lang' | 'session'> & {
		space: Space
		selected: Book['kind']
		change: (kind: Book['kind']) => void
		total?: number
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let leaders: SVGSVGElement
	let host: HTMLDivElement
	let stage = $state<HTMLCanvasElement>(),
		control = $state.raw<Orrery | undefined>()
	let ready = $state(false),
		open = $state(false)
	const mode = untrack(() =>
		readPreference(
			'terrain.' + session.user.id + '.quality',
			['auto', 'fine', 'standard', 'eco', 'static'] as const,
			'auto',
		),
	)
	let display = $state.raw<Display>()
	let explicit = $state(false)
	let failed = $state(false)
	let level = $derived(
		!display || mode === 'static'
			? 'static'
			: explicit
				? 'eco'
				: display.reduced
					? 'static'
					: qualityLevel(mode, display.width, display.device, false),
	)
	let render = $derived(
		!failed && level !== 'static' && display?.visible && display.width > 0 && display.height > 0,
	)
	const view = { ax: 0.46, ay: 0.54, z: 1, open: 0 }
	const uid = $props.id()
	let vector = $derived(COMPASS_KINDS.findIndex((k) => k === selected))
	function choose(i: number) {
		const name = COMPASS_KINDS[i]
		if (name) change(selected === name ? '' : name)
	}
	$effect(() => {
		control?.select(vector)
	})
	onMount(() => observeDisplay(host, (next) => (display = next)))
	$effect(() => {
		const canvas = stage
		const detail = level
		if (!canvas || !render || detail === 'static') return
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
				control = instrument(
					canvas,
					detail,
					getComputedStyle(canvas).getPropertyValue('--cs-hot').trim() || '#9bffdd',
					choose,
					fallback,
					(value) => (ready = value),
					leaders,
					view,
				)
				if (!control) fallback()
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
		if (drag.travel < 5) control?.pick(e.offsetX, e.offsetY)
		drag = undefined
	}
	function reset() {
		open = false
		control?.reset()
	}
</script>

<section class="instrument" aria-label={zh ? '星图仪' : 'Orrery'} data-theme={space.theme}>
	<div class="scope" bind:this={host}>
		<span class="code" aria-hidden="true">A · ORBIT / {pad(space.id)}</span>
		{#if !ready}
			<svg viewBox="-250 -158 500 316" aria-hidden="true" class="still">
				<defs>
					<radialGradient id={uid}>
						<stop stop-color="#fff" /><stop offset="70%" stop-color="var(--cs-hot)" /><stop
							offset="100%"
							stop-color="var(--cs-mid)"
						/>
					</radialGradient>
				</defs>
				<g fill="none" stroke="#fff9">
					<path d="M0 -152v304M-230 0h460" stroke-dasharray="3 5" />
					<ellipse rx="146" ry="146" stroke-width="1.5" stroke-dasharray="1 3" />
					<circle r="126" stroke-opacity=".4" /><circle r="105" stroke-opacity=".25" />
					<g transform="rotate(-16)">
						<circle r="36" fill={'url(#' + uid + ')'} /><ellipse rx="20" ry="36" /><ellipse rx="36" ry="12" />
						<path d="M0 -88v170M-42 0h84" />
					</g>
					{#each COMPASS_KINDS as k, i}
						<g
							transform={'rotate(' + (i * 18 - 36) + ')'}
							stroke={k === selected ? 'var(--cs-hot)' : '#fff9'}
						>
							<ellipse rx={68 + i * 37} ry={23 + i * 11} stroke-width={k === selected ? 3 : 0.9} />
							<circle
								cx={(68 + i * 37) * (i % 2 ? -1 : 1)}
								r={k === selected ? 10 : 4}
								fill="var(--cs-hot)"
							/>
						</g>
					{/each}
				</g>
			</svg>
		{/if}
		{#if render}
			{#key level}<canvas
					class={{ ready }}
					aria-hidden="true"
					bind:this={stage}
					onpointerdown={down}
					onpointermove={move}
					onpointerup={up}
					onpointercancel={() => (drag = undefined)}
					onlostpointercapture={() => (drag = undefined)}
				></canvas>{/key}
		{/if}
		<svg class={['leaders', { ready }]} aria-hidden="true" bind:this={leaders}>
			{#each COMPASS_KINDS as k, i}
				<g color={selected === k ? 'var(--cs-hot)' : '#fff'}>
					<path fill="none" stroke="currentColor" />
					<rect width="28" height="20" x="-14" y="-10" fill="var(--cs-deep)" stroke="currentColor" />
					<text text-anchor="middle" fill="currentColor" y="4">{pad(i + 1)}</text>
				</g>
			{/each}
		</svg>
		{#if ready}
			<div class="tools">
				<button
					aria-pressed={open}
					onclick={() => {
						open = !open
						control?.spread(open)
					}}
				>
					<Layers3 size={15} />{open ? (zh ? '合拢' : 'Assemble') : zh ? '拆解' : 'Explode'}
				</button>
				<button aria-label={zh ? '缩小' : 'Zoom out'} onclick={() => control?.zoom(0.83)}>
					<Minus size={17} />
				</button>
				<button aria-label={zh ? '放大' : 'Zoom in'} onclick={() => control?.zoom(1.2)}>
					<Plus size={17} />
				</button>
				<button aria-label={zh ? '复位' : 'Reset'} onclick={reset}><RotateCcw size={15} /></button>
			</div>
		{:else if mode !== 'static' && (level === 'static' || failed)}
			<div class="tools">
				<button
					onclick={() => {
						explicit = true
						failed = false
					}}
				>
					{zh ? '打开三维星图仪' : 'Enable 3D'}
				</button>
			</div>
		{/if}
	</div>
	<div class="key">
		<div class="summary">
			<b>{zh ? '星图仪' : 'Orrery'}</b><span>{total ?? '…'} {zh ? '篇匹配' : 'matching'}</span>
		</div>
		<small>
			{ready
				? zh
					? '拖动旋转，点选星轨筛选。'
					: 'Drag to rotate. Select an orbit to filter.'
				: zh
					? '点选类型筛选下方文章。'
					: 'Choose a category to filter entries.'}
		</small>
		<div class="selectors">
			{#each COMPASS_KINDS as k, i}
				<button aria-pressed={selected === k} onclick={() => choose(i)}>
					<i>{pad(i + 1)}</i>{kindName(k, zh)}
				</button>
			{/each}
			<button aria-pressed={!selected} onclick={() => change('')}>
				<Maximize2 size={12} />{zh ? '全部' : 'All'}
			</button>
		</div>
	</div>
</section>

<style>
	.leaders {
		display: none;
		pointer-events: none;
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		font: 600 11px var(--mono);
	}
	.leaders:not(.ready) {
		visibility: hidden;
	}
	.instrument {
		display: grid;
		grid-template-columns: 1fr clamp(230px, 25%, 25rem);
		background: var(--cs-deep);
		color: #fff;
		border-top: 1px solid #fff4;
		container: lens/inline-size;
	}
	.scope {
		position: relative;
		min-width: 0;
		min-height: 320px;
		height: clamp(320px, 34cqw, 500px);
		background:
			radial-gradient(ellipse at 50% 70%, var(--cs-mid), transparent 74%),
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
		top: 24px;
		left: 26px;
		font: 11px var(--mono);
		letter-spacing: 0.1em;
		color: var(--cs-hot);
	}
	canvas,
	.still {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
	}
	canvas.ready {
		touch-action: pan-y pinch-zoom;
		cursor: grab;
	}
	canvas.ready:active {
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
	.key {
		align-self: center;
		display: grid;
		gap: 9px;
		padding: 16px 21px;
		border-left: 1px solid #fff4;
	}
	.summary {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
	}
	.summary b {
		font: 740 1.38rem var(--book);
	}
	.summary span {
		font-size: 0.77rem;
		color: var(--cs-hot);
	}
	.key small {
		font-size: 0.77rem;
		color: #fffd;
	}
	.selectors {
		display: grid;
		gap: 3px;
	}
	.selectors button {
		justify-content: start;
		padding-left: 13px;
		font-size: 0.86rem;
	}
	i {
		font: 11px var(--mono);
		white-space: nowrap;
		flex: none;
		opacity: 0.75;
	}
	@container compass (max-width:680px) {
		.instrument {
			grid-template-columns: 1fr;
		}
		.selectors {
			grid-template-columns: repeat(3, 1fr);
		}
		.selectors button {
			padding-inline: 6px;
			min-height: 44px;
		}
		.scope {
			/* Keep the projected rings clear of the identifier and touch targets. */
			--tools-height: 60px;
			--title-height: 26px;
			height: calc(clamp(184px, 62cqw, 296px) + var(--tools-height) + var(--title-height));
			min-height: 0;
		}
		.scope::after {
			inset: var(--title-height) 10% var(--tools-height);
		}
		.code {
			top: 7px;
			left: 16px;
			font-size: 10px;
		}
		canvas,
		.still,
		.leaders {
			top: var(--title-height);
			height: calc(100% - var(--tools-height) - var(--title-height));
		}
		.key {
			padding: 10px 8px;
			border-left: 0;
		}
		.tools {
			inset: auto 8px 8px;
		}
		.tools button {
			min-width: 44px;
			min-height: 44px;
		}
		.tools button:first-child {
			flex: 1;
		}
		.tools button :global(svg) {
			flex: none;
		}
	}
	@container lens (width < 25rem) {
		.selectors {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
	@container lens (width < 17rem) {
		.selectors {
			grid-template-columns: minmax(0, 1fr);
		}
		.scope {
			--tools-height: 110px;
		}
		.tools {
			display: grid;
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
		.tools button:first-child {
			grid-column: 1/-1;
		}
	}
</style>
