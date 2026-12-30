<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { CircleHelp, ArrowLeft, ArrowRight, Check, Compass, Globe2, MessageSquare, X } from '@lucide/svelte'
	import { onMount, tick, untrack } from 'svelte'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Session } from '../core/session'
	import { watchCloud } from '../core/cloudPreferences'
	import { navigationKeys, navigationPrefix } from '../shell/navigationKeys'
	import { guides, position, titles } from './guides'
	import { loadProgress, saveProgress, topics, type Topic } from './progress'
	let {
		zh,
		nav,
		storageKey,
		session,
		menu,
		close,
	}: {
		zh: boolean
		nav: Navigation
		storageKey: string
		session: Session
		menu: HTMLDialogElement | undefined
		close: () => void
	} = $props()
	const icons = { basics: Compass, ai: MessageSquare, showcase: Globe2 }
	let completed = $state(untrack(() => loadProgress(storageKey, session).completed))
	onMount(() => watchCloud(session, 'guide.progress', () => {
		completed = loadProgress(storageKey, session).completed
	}))
	let topic = $state<Topic>(),
		index = $state(0),
		mobile = $state(matchMedia('(max-width:840px)').matches)
	let steps = $derived(topic ? guides[topic] : [])
	let step = $derived(steps[index])
	let lang = $derived(zh ? 0 : 1)
	let title = $derived(zh ? '使用指南' : 'Guides')
	let dialog: HTMLDialogElement
	let panel: HTMLElement
	let heading: HTMLElement
	let box = $state.raw<{ x: number; y: number; width: number; height: number }>()
	let offset = $state.raw({ x: 0, y: 0 })
	let missing = $state(false),
		blocked = $state(false)
	onMount(() => {
		const media = matchMedia('(max-width:840px)')
		const update = () => (mobile = media.matches)
		media.addEventListener('change', update)
		dialog.addEventListener('keydown', onKey)
		saveProgress(storageKey, completed, session)
		const rail = document.getElementById('rail')
		const before = rail?.scrollTop ?? 0
		return () => {
			media.removeEventListener('change', update)
			dialog.removeEventListener('keydown', onKey)
			dialog.close()
			menu?.close()
			if (rail) rail.scrollTop = before
		}
	})
	function onKey(event: KeyboardEvent) {
		if (event.defaultPrevented || event.isComposing || event.altKey || event.keyCode === 229) return
		if (event.ctrlKey || event.metaKey) {
			if (event.key.toLowerCase() === 'k') event.preventDefault()
			return
		}
		if (event.key === 'Tab') {
			const controls = Array.from(dialog.querySelectorAll<HTMLElement>('button:enabled, summary')).filter(
				(el) => el.getClientRects().length > 0,
			)
			const active = controls.findIndex((el) => el === document.activeElement)
			const backwards = event.shiftKey
			if (active === -1 || (backwards ? active === 0 : active === controls.length - 1)) {
				event.preventDefault()
				controls.at(backwards ? -1 : 0)?.focus()
			}
			return
		}
		if (!topic || event.repeat || event.shiftKey) return
		if (event.key === 'ArrowRight') {
			event.preventDefault()
			next()
		} else if (event.key === 'ArrowLeft' && index > 0) {
			event.preventDefault()
			pick(topic, index - 1)
		}
	}
	function pick(target?: Topic, at = 0) {
		const route = target
			? guides[target]
					.slice(0, at + 1)
					.reverse()
					.find((item) => item.route)?.route
			: undefined
		if (route && nav.url.pathname + nav.url.search !== route) {
			if (!nav.clean()) {
				blocked = true
				return
			}
			nav.go(route)
			if (nav.url.pathname + nav.url.search !== route) {
				blocked = true
				return
			}
		}
		blocked = false
		topic = target
		index = at
	}
	function next() {
		if (!topic) return
		if (index + 1 < steps.length) {
			pick(topic, index + 1)
			return
		}
		if (!completed.includes(topic)) completed.push(topic)
		saveProgress(storageKey, completed, session)
		pick()
	}
	$effect(() => {
		const current = step
		const useMenu = mobile && current?.menu
		const panelMenu = menu
		const signal = new AbortController()
		let frame = 0
		let observed: HTMLElement | undefined
		let deadline = 0
		let waiting: MutationObserver | undefined
		missing = false
		box = undefined
		const size = new ResizeObserver(() => schedule())
		function schedule() {
			if (frame || signal.signal.aborted) return
			frame = requestAnimationFrame(measure)
		}
		function measure() {
			frame = 0
			if (signal.signal.aborted || !panel.isConnected) return
			const w = window.innerWidth,
				h = window.innerHeight
			const target = current
				? Array.from(document.querySelectorAll<HTMLElement>(current.selector)).find(
						(item) => item.getClientRects().length && item.offsetHeight > 0,
					)
				: undefined
			if (observed !== target) {
				if (observed) size.unobserve(observed)
				observed = target
				if (target) {
					size.observe(target)
					target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
				}
			}
			if (current && !target) {
				if (!waiting) {
					// A route can finish loading after the hint. Wake on arrival, not a polling loop.
					waiting = new MutationObserver(schedule)
					waiting.observe(document.body, { childList: true, subtree: true })
					deadline = window.setTimeout(() => {
						missing = true
					}, 2500)
				}
			} else {
				waiting?.disconnect()
				waiting = undefined
				clearTimeout(deadline)
				missing = false
			}
			const bounds = target?.getBoundingClientRect()
			const dimensions = panel.getBoundingClientRect()
			if (bounds) {
				const x = Math.max(3, bounds.left - 4),
					y = Math.max(3, bounds.top - 4)
				const width = Math.max(0, Math.min(w - 3, bounds.right + 4) - x)
				const height = Math.max(0, Math.min(h - 3, bounds.bottom + 4) - y)
				box = width && height ? { x, y, width, height } : undefined
			} else box = undefined
			offset = position(bounds ?? null, w, h, dimensions.width, dimensions.height)
		}
		void tick().then(() => {
			if (signal.signal.aborted || !dialog?.isConnected) return
			if (!!useMenu !== !!panelMenu?.open) {
				dialog.close()
				if (useMenu) panelMenu?.showModal()
				else panelMenu?.close()
			}
			if (!dialog.open) dialog.showModal()
			size.observe(panel)
			heading.focus({ preventScroll: true })
			panel.scrollTop = 0
			measure()
			window.addEventListener('resize', schedule, { signal: signal.signal })
			window.addEventListener('scroll', schedule, { signal: signal.signal, capture: true })
		})
		return () => {
			signal.abort()
			size.disconnect()
			waiting?.disconnect()
			clearTimeout(deadline)
			cancelAnimationFrame(frame)
		}
	})
</script>

<dialog
	data-guide-overlay
	bind:this={dialog}
	aria-label={title}
	class={{ plain: !box }}
	oncancel={(e) => {
		e.preventDefault()
		close()
	}}
>
	{#if box}
		<div
			aria-hidden="true"
			class="spot"
			style:width={box.width + 'px'}
			style:height={box.height + 'px'}
			style:left={box.x + 'px'}
			style:top={box.y + 'px'}
		></div>
	{/if}
	<section bind:this={panel} style:left={offset.x + 'px'} style:top={offset.y + 'px'}>
		<header>
			<CircleHelp size={18} /><span>{topic ? titles[topic][lang] : title}</span>
			{#if topic}<b aria-hidden="true">0{topics.indexOf(topic) + 1} / 03</b>{/if}
			<button class="icon-key" aria-label={localize('misc.close', zh ? '关闭' : 'Close')} onclick={close}>
				<X size={18} />
			</button>
		</header>
		{#if !step}
			<svg class="route-strip" aria-hidden="true" viewBox="0 0 336 52" fill="none" stroke="currentColor">
				<defs>
					<pattern id="guide-lines" width="8" height="8" patternUnits="userSpaceOnUse">
						<path d="M.5 0v8M0 .5h8" opacity=".14" />
					</pattern>
				</defs>
				<path d="M0 0H336V52H0z" fill="url(#guide-lines)" stroke="none" />
				<path d="M2 40H93L120 13H179L205 39H246L269 16H334" stroke-width="3" />
				<path d="M2 46H95L122 19H177L203 45H248L271 22H334" opacity=".6" />
				{#each [[40, 40], [144, 13], [294, 16]] as [x, y], i}
					<g transform={'translate(' + x + ' ' + y + ')'}>
						<circle r="8" fill="var(--surface)" stroke-width="2.5" />
						<circle r="4" fill="var(--ink)" stroke="none" />
						<path d={i === 0 ? 'M0-10v-9' : 'M0 10v9'} />
						<g transform={i === 0 ? 'translate(-13 -34)' : 'translate(-13 19)'}>
							<path d="M0 0H26V14H0z" stroke="none" fill="var(--accent)" />
							<text x="13" y="11" stroke="none" text-anchor="middle" fill="#121619">0{i + 1}</text>
						</g>
					</g>
				{/each}
				<path d="M216 6v10m-5-5h10M330 34v10m-5-5h10M6 4v10m-5-5h10" opacity=".7" />
			</svg>
		{/if}
		<h2 tabindex="-1" bind:this={heading}>
			{step ? step.title[lang] : zh ? '从哪里开始？' : 'What would you like to learn?'}
		</h2>
		{#if topic && step}
			{#key step}
				<p aria-live="polite">{step.copy[lang]}</p>
			{/key}
			{#if missing}<small role="status">
					{zh
						? '当前页面还没有这个入口。可稍后重看。'
						: 'This control is not available here yet. Replay the guide later.'}
				</small>{/if}
			<progress value={index + 1} max={steps.length} aria-label={zh ? '学习进度' : 'Progress'}></progress>
			<footer>
				<button
					class="icon-key"
					aria-keyshortcuts="ArrowLeft"
					aria-label={zh ? '上一步' : 'Previous step'}
					onclick={() => pick(topic, index - 1)}
					disabled={!index}
				>
					<ArrowLeft size={17} />
				</button>
				<span class="digits">{index + 1} / {steps.length}</span>
				<button class="action" onclick={() => pick()}>{zh ? '目录' : 'Index'}</button>
				<button class="action primary" aria-keyshortcuts="ArrowRight" onclick={next}>
					{index + 1 === steps.length ? (zh ? '完成' : 'Finish') : zh ? '下一步' : 'Next'}<ArrowRight
						size={16}
					/>
				</button>
			</footer>
		{:else}
			<p>
				{zh
					? '指南会打开对应页面，不会代你保存、发布或发送消息。'
					: 'Guides open pages without saving, publishing or sending messages.'}
			</p>
			{#each topics as id, i}
				{const Icon = $derived(icons[id])}
				<button class="topic" onclick={() => pick(id)}>
					<b aria-hidden="true">0{i + 1}</b><Icon size={18} /><span>{titles[id][lang]}</span>
					<small>
						{completed.includes(id) ? (zh ? '重播' : 'Replay') : guides[id].length + (zh ? ' 步' : ' steps')}
					</small>
					{#if completed.includes(id)}<Check size={16} />{:else}<ArrowRight size={16} />{/if}
				</button>
			{/each}
			<details>
				<summary>{localize('keyboardShortcuts.title', zh ? '常用快捷键' : 'Keyboard shortcuts')}</summary>
				<dl>
					<dt>← / →</dt>
					<dd>{zh ? '上一步或下一步' : 'Previous or next step'}</dd>
					<dt>Esc</dt>
					<dd>{zh ? '退出指南' : 'Close the guide'}</dd>
					<dt>Ctrl / ⌘ K</dt>
					<dd>{zh ? '全局搜索' : 'Global search'}</dd>
					<dt>?</dt>
					<dd>{zh ? '打开指南' : 'Open guides'}</dd>
					{#each Object.entries(navigationKeys) as [key, destination] (key)}
						<dt><bdi>{navigationPrefix.slice(-1)} → {key.slice(-1)}</bdi></dt>
						<dd>
							{localize(
								'keyboardShortcuts.navigation.' + destination.name,
								zh ? destination.zh : destination.en,
							)}
						</dd>
					{/each}
					<dt>Alt N</dt>
					<dd>{zh ? '在看板新建任务' : 'Add on a board'}</dd>
					<dt>F2</dt>
					<dd>{zh ? '重命名聚焦的卡片' : 'Rename focused card'}</dd>
					<dt>Alt M</dt>
					<dd>{zh ? '移动聚焦的卡片' : 'Move focused card'}</dd>
				</dl>
			</details>
		{/if}
		{#if blocked}<small role="alert">
				{zh ? '请先保存当前编辑或停止录音。' : 'Save your changes or finish recording first.'}
			</small>{/if}
	</section>
</dialog>

<style>
	dialog {
		position: fixed;
		inset: 0;
		background: none;
		width: 100vw;
		height: 100dvh;
		max-width: none;
		max-height: none;
		overflow: hidden;
		border: 0;
		padding: 0;
		margin: 0;
		color: var(--ink);
	}
	dialog::backdrop {
		background: transparent;
	}
	dialog.plain::backdrop {
		background: rgb(8 14 22 / 0.58);
	}
	.spot {
		position: absolute;
		border: 3px solid var(--accent);
		box-shadow: 0 0 0 200vmax rgb(8 14 22 / 0.58);
		pointer-events: none;
	}
	section {
		position: absolute;
		background: var(--surface);
		width: min(24rem, calc(100vw - 24px));
		max-height: calc(100dvh - 26px);
		border: 1px solid var(--ink);
		border-top-width: 5px;
		box-shadow: 0 15px 44px #07152540;
		overflow: auto;
		overscroll-behavior: contain;
		padding: 3px 16px 14px;
		overflow-wrap: anywhere;
	}
	header,
	footer,
	.topic {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	header {
		border-bottom: 1px solid var(--line);
		font-size: 0.84rem;
		font-weight: 650;
	}
	header span,
	.topic span {
		flex: 1;
	}
	header b,
	.topic b,
	.route-strip text {
		font: 700 0.72rem var(--mono);
		font-variant-numeric: tabular-nums;
	}
	header b,
	.topic b {
		color: var(--muted);
	}
	.route-strip {
		width: 100%;
		display: block;
		margin: 10px 0 4px;
		border-block: 1px solid var(--line);
	}
	h2 {
		font-size: 1.16rem;
		margin: 14px 0 5px;
	}
	h2:focus {
		outline: none;
	}
	p {
		font-size: 0.92rem;
		line-height: 1.6;
		margin: 6px 0 12px;
	}
	small {
		font-size: 0.8rem;
		color: var(--muted);
	}
	[role='alert'] {
		color: var(--error);
	}
	.topic {
		cursor: pointer;
		flex-wrap: nowrap;
		width: 100%;
		padding: 12px 6px;
		border: 0;
		border-bottom: 1px solid var(--line);
		background: none;
		color: var(--ink);
		text-align: start;
		font-weight: 600;
		min-height: 54px;
	}
	.topic:hover {
		background: var(--dim);
	}
	.topic small {
		flex-shrink: 0;
	}
	progress {
		display: block;
		width: 100%;
		height: 4px;
		accent-color: var(--blue);
		margin: 14px 0 9px;
	}
	footer {
		justify-content: space-between;
		font-size: 0.81rem;
		gap: 4px;
	}
	footer .action {
		padding: 7px;
		min-height: 42px;
	}
	summary {
		cursor: pointer;
		padding: 12px 0 4px;
		min-height: 36px;
		font-size: 0.85rem;
	}
	dl {
		font-size: 0.82rem;
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 7px 12px;
	}
	dt {
		font: 500 0.8rem var(--mono);
	}
	dd {
		margin: 0;
	}
	@media (max-width: 430px) {
		section {
			padding: 2px 12px 9px;
		}
		h2 {
			margin-top: 10px;
			font-size: 1.04rem;
		}
		p {
			font-size: 0.875rem;
			line-height: 1.42;
			margin-bottom: 8px;
		}
		.topic {
			padding: 7px 1px;
			min-height: 48px;
			gap: 6px;
			font-size: 0.88rem;
		}
		.topic small {
			font-size: 0.76rem;
		}
		progress {
			margin: 9px 0 6px;
		}
	}
	@media (max-height: 500px) {
		.route-strip {
			display: none;
		}
	}
	@media (prefers-reduced-motion: no-preference) {
		p {
			animation: appear 0.14s ease-out;
		}
		@keyframes appear {
			from {
				opacity: 0.35;
				transform: translateY(3px);
			}
		}
	}
</style>
