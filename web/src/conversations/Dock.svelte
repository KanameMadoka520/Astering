<script lang="ts">
	import { onMount } from 'svelte'
	import { GripHorizontal, Maximize2, Minus, RotateCcw } from '@lucide/svelte'
	import type { Session } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Dock } from './companion'
	import {
		clampPanelGeometry,
		changePanelGeometry,
		currentViewport,
		defaultPanelGeometry,
		readGeometry,
		rememberGeometry,
		type PanelGeometry,
		type Operation,
	} from './geometry'
	import Conversations from './Conversations.svelte'

	let {
		session,
		lang,
		nav,
		dock,
		minimize,
		expand,
		visible,
	}: {
		session: Session
		lang: 'zh-CN' | 'en'
		nav: Navigation
		dock: Dock
		minimize: () => void
		expand: () => void
		visible: boolean
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let panel = $state<HTMLDivElement>()
	let viewport = $state.raw(currentViewport())
	let mobile = $derived(viewport.width <= 760)
	let preferred = $state.raw(readGeometry())
	let geometry = $derived(
		mobile
			? { x: viewport.left, y: viewport.top, width: viewport.width, height: viewport.height }
			: preferred
				? clampPanelGeometry(preferred, viewport)
				: defaultPanelGeometry(viewport),
	)
	let adjusting = $state(false)
	type Drag = {
		target: HTMLElement
		id: number
		start: PanelGeometry
		previous: PanelGeometry | null
		x: number
		y: number
		operation: Operation
	}
	let drag: Drag | undefined
	let frame = 0
	let next: PanelGeometry | undefined
	const edges = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const
	const labels = {
		n: ['上', 'top'],
		ne: ['右上', 'top-right'],
		e: ['右', 'right'],
		se: ['右下', 'bottom-right'],
		s: ['下', 'bottom'],
		sw: ['左下', 'bottom-left'],
		w: ['左', 'left'],
		nw: ['左上', 'top-left'],
	}
	let hint = $derived(zh ? '方向键调整，按住 Shift 加速' : 'Use arrow keys. Hold Shift for larger steps.')
	function down(e: PointerEvent, operation: Operation) {
		if (e.button !== 0 || !e.isPrimary || mobile || drag) return
		const target = e.currentTarget as HTMLElement
		target.setPointerCapture(e.pointerId)
		drag = {
			target,
			id: e.pointerId,
			x: e.clientX,
			y: e.clientY,
			start: geometry,
			previous: preferred,
			operation,
		}
		adjusting = true
		e.preventDefault()
	}
	function move(e: PointerEvent) {
		if (!drag || drag.id !== e.pointerId) return
		next = changePanelGeometry(drag.start, drag.operation, e.clientX - drag.x, e.clientY - drag.y, viewport)
		if (!frame)
			frame = requestAnimationFrame(() => {
				frame = 0
				if (drag && next) preferred = next
			})
	}
	function stop(commit = false, e?: PointerEvent) {
		if (!drag || (e && drag.id !== e.pointerId)) return
		const { target, id, previous } = drag
		drag = undefined
		if (frame) cancelAnimationFrame(frame)
		frame = 0
		adjusting = false
		if (target.hasPointerCapture(id)) target.releasePointerCapture(id)
		preferred = commit && next ? next : previous
		if (commit && next) rememberGeometry(next)
		next = undefined
	}
	function reset() {
		stop()
		preferred = null
		rememberGeometry(null)
	}
	function keyboard(e: KeyboardEvent, operation: Operation) {
		if (mobile || drag || e.altKey || e.ctrlKey || e.metaKey) return
		const step = e.shiftKey ? 32 : 8
		const dx = e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0
		const dy = e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0
		if (!dx && !dy) return
		e.preventDefault()
		e.stopPropagation()
		preferred = changePanelGeometry(geometry, operation, dx, dy, viewport)
		rememberGeometry(preferred)
	}
	function escape(e: KeyboardEvent) {
		if (!visible || !panel || e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return
		if (!drag && document.querySelector('.voice-unit[open]')) return
		if (
			!drag &&
			(!(e.target instanceof Element) ||
				!panel.contains(e.target) ||
				e.target.closest('dialog')?.classList.contains('detail') === false)
		)
			return
		e.preventDefault()
		e.stopPropagation()
		if (drag) stop()
		else minimize()
	}
	$effect(() => {
		if (visible) panel?.focus({ preventScroll: true })
	})
	onMount(() => {
		const ctrl = new AbortController()
		const opts = { signal: ctrl.signal }
		const resize = () => {
			stop()
			viewport = currentViewport()
		}
		window.visualViewport?.addEventListener('resize', resize, opts)
		window.visualViewport?.addEventListener('scroll', resize, opts)
		window.addEventListener('resize', resize, opts)
		window.addEventListener('blur', () => stop(), opts)
		window.addEventListener('pointermove', move, opts)
		window.addEventListener('pointerup', (e) => stop(true, e), opts)
		window.addEventListener('pointercancel', (e) => stop(false, e), opts)
		window.addEventListener('lostpointercapture', (e) => stop(false, e), opts)
		window.addEventListener('keydown', escape, { ...opts, capture: true })
		return () => {
			ctrl.abort()
			stop()
		}
	})
</script>

<div
	role="dialog"
	aria-label={zh ? '阿罗娜浮窗' : 'Arona panel'}
	class={['ar-dock', { mobile, adjusting }]}
	hidden={!visible}
	inert={!visible}
	tabindex="-1"
	bind:this={panel}
	style:left={geometry.x + 'px'}
	style:top={geometry.y + 'px'}
	style:width={geometry.width + 'px'}
	style:height={geometry.height + 'px'}
>
	<header>
		{#if !mobile}
			<button
				class="ar-handle"
				onpointerdown={(e) => down(e, 'move')}
				onkeydown={(e) => keyboard(e, 'move')}
				aria-label={zh ? '移动窗口' : 'Move panel'}
				title={hint}
			>
				<GripHorizontal size={17} />
				{zh ? '阿罗娜' : 'Arona'}
			</button>
			<button
				class="icon-key"
				onclick={reset}
				title={zh ? '恢复默认布局' : 'Reset panel layout'}
				aria-label={zh ? '恢复默认布局' : 'Reset panel layout'}
			>
				<RotateCcw size={16} />
			</button>
		{:else}<b>{zh ? '阿罗娜' : 'Arona'}</b>{/if}
		<button
			class="icon-key"
			onclick={expand}
			title={zh ? '在完整页面打开' : 'Open full page'}
			aria-label={zh ? '在完整页面打开' : 'Open full page'}
		>
			<Maximize2 size={16} />
		</button>
		<button
			class="icon-key"
			onclick={minimize}
			title={zh ? '最小化' : 'Minimize'}
			aria-label={zh ? '最小化' : 'Minimize'}
		>
			<Minus size={19} />
		</button>
	</header>
	<Conversations {session} {lang} {nav} {dock} {visible} />
	{#if !mobile}
		{#each edges as edge (edge)}
			<button
				class={['ar-edge', edge]}
				aria-label={zh ? '调整窗口大小 · ' + labels[edge][0] : 'Resize panel · ' + labels[edge][1]}
				title={hint}
				style:cursor={edge + '-resize'}
				onpointerdown={(e) => down(e, edge)}
				onkeydown={(e) => keyboard(e, edge)}
			></button>
		{/each}
	{/if}
</div>

<style>
	.ar-dock {
		background: var(--surface);
		color: var(--ink);
		box-shadow: 0 10px 40px #0e172340;
		border: 1px solid var(--ink);
		position: fixed;
		z-index: 65;
		display: flex;
		flex-direction: column;
		outline: none;
	}
	.ar-dock.mobile {
		border: none;
		padding-top: env(safe-area-inset-top);
		padding-bottom: env(safe-area-inset-bottom);
	}
	.ar-dock[hidden] {
		display: none;
	}
	.ar-dock > header {
		display: flex;
		align-items: center;
		gap: 3px;
		background: var(--paper);
		border-bottom: 1px solid var(--line);
		font-size: 0.875rem;
		flex: none;
	}
	.ar-dock > header::before {
		content: '';
		align-self: stretch;
		width: 6px;
		flex-shrink: 0;
		background: repeating-linear-gradient(-55deg, var(--accent) 0 5px, #141515 5px 7px);
	}
	.ar-dock b,
	.ar-handle {
		flex: 1;
		align-self: stretch;
		display: flex;
		align-items: center;
		text-align: left;
		gap: 10px;
		font-weight: 720;
		padding: 0 8px;
	}
	.ar-handle {
		cursor: move;
	}
	.ar-handle,
	.ar-edge {
		color: inherit;
		background: transparent;
		border: none;
		touch-action: none;
		user-select: none;
	}
	.ar-dock.mobile .icon-key {
		width: 44px;
		height: 44px;
	}
	.ar-dock :global(.ar-title small),
	.ar-dock :global(.ar-wide) {
		display: none;
	}
	.ar-dock :global(.ar-bar) {
		min-height: 44px;
		padding: 1px 5px;
		gap: 2px;
	}
	.ar-dock :global(.ar-draft) {
		padding: 3px 6px;
	}
	.ar-dock :global(.ar-row) {
		gap: 2px;
	}
	.ar-dock :global(.ar-files) {
		flex-direction: column;
	}
	.ar-dock :global(.ar-tape article) {
		padding: 15px 14px 6px;
	}
	.ar-dock :global(.ar-landing section) {
		padding: 16px;
	}
	.ar-dock.adjusting {
		user-select: none;
	}
	.ar-edge {
		position: absolute;
		z-index: 1;
		padding: 0;
		min-width: 0;
		min-height: 0;
	}
	.ar-edge.n,
	.ar-edge.s {
		height: 10px;
		left: 8px;
		right: 8px;
	}
	.ar-edge.w,
	.ar-edge.e {
		width: 10px;
		top: 8px;
		bottom: 8px;
	}
	.ar-edge.ne,
	.ar-edge.nw,
	.ar-edge.se,
	.ar-edge.sw {
		height: 16px;
		width: 16px;
	}
	.ar-edge.n,
	.ar-edge.ne,
	.ar-edge.nw {
		top: -7px;
	}
	.ar-edge.s,
	.ar-edge.se,
	.ar-edge.sw {
		bottom: -7px;
	}
	.ar-edge.e,
	.ar-edge.ne,
	.ar-edge.se {
		right: -7px;
	}
	.ar-edge.w,
	.ar-edge.nw,
	.ar-edge.sw {
		left: -7px;
	}
	.ar-edge.se {
		background: linear-gradient(
			135deg,
			transparent 42%,
			var(--ink) 43% 49%,
			var(--accent) 50% 62%,
			var(--ink) 63% 70%,
			transparent 71%
		);
	}
	@media print {
		.ar-dock {
			display: none;
		}
	}
	@media (prefers-reduced-motion: no-preference) {
		.ar-dock {
			animation: appear 0.14s var(--ease);
		}
		@keyframes appear {
			from {
				opacity: 0.5;
			}
		}
	}
</style>
