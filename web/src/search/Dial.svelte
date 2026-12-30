<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount, untrack, tick } from 'svelte'
	import {
		LayoutDashboard,
		FolderKanban,
		CalendarDays,
		NotebookPen,
		Orbit,
		MessageSquareText,
		HardDrive,
		Workflow,
		Search,
		X,
		ArrowUpRight,
		ArrowRight,
		History,
	} from '@lucide/svelte'
	import type { Session } from '../core/session'
	import type { Project } from '../board/types'
	import { recentProjects } from '../settings/preferred'
	import { stations, type Station } from './stations'
	import {
		blades,
		bearings,
		closest,
		delta,
		DialMotion,
		direction,
		encoder,
		ringMarks,
		rimMarks,
		point,
	} from './dial'
	import StationPrint from './StationPrint.svelte'
	import './dial.css'

	let {
		session,
		zh,
		current,
		projects,
		visits,
		clock,
		open,
		close,
		search,
	}: {
		session: Session
		zh: boolean
		current?: Station
		projects: Project[]
		visits: Station[]
		clock: boolean
		open: (path: string, label: string) => void
		close: () => void
		search: () => void
	} = $props()
	const icons = [
		LayoutDashboard,
		FolderKanban,
		CalendarDays,
		NotebookPen,
		Orbit,
		MessageSquareText,
		HardDrive,
		Workflow,
	]
	let index = $state(
		untrack(() =>
			Math.max(
				0,
				stations.findIndex((s) => s[0] === current),
			),
		),
	)
	let selected = $derived(stations[index])
	let name = $derived(selected[zh ? 2 : 3])
	const code = (n: number) => String(n + 1).padStart(2, '0')
	const caption = [
		['今日安排与下一件事', 'Today and what’s next'],
		['浏览项目与任务视图', 'Browse projects and task views'],
		['查看日程、时间段和截止点', 'Schedule and deadlines'],
		['写文章、录音和查看转录', 'Writing, recordings and transcripts'],
		['原则、行动纲领和札记', 'Principles, actions and reflections'],
		['继续对话或交给助手处理', 'Continue a chat or delegate a task'],
		['文件、分类和引用位置', 'Files, collections and references'],
		['计划、执行记录和提醒', 'Schedules, runs and reminders'],
	]
	let shortcuts = $derived.by(() => {
		switch (selected[0]) {
			case 'home':
				return [
					['/tasks/by/upcoming', zh ? '近期任务' : 'Upcoming'],
					['/projects/-1', zh ? '收藏任务' : 'Starred'],
					['/wellness', zh ? '休养生息' : 'Wellness'],
				]
			case 'projects':
				return [
					['/projects/history', zh ? '项目时间线' : 'Project history'],
					['/filters', zh ? '筛选器' : 'Filters'],
				]
			case 'calendar':
				return [
					['/tasks/by/upcoming', zh ? '近期任务' : 'Upcoming'],
					...(clock ? [['/time-tracking', zh ? '工时' : 'Time tracking']] : []),
				]
			case 'ai':
				return [['/user/settings/ai', zh ? '模型与共享' : 'Models and sharing']]
			case 'notes':
				return [['/user/settings/ai?tab=transcription', zh ? '语音识别设置' : 'Transcription settings']]
			case 'drive':
				return [
					['/drive?show=pinned', zh ? '置顶文件' : 'Pinned'],
					['/user/settings/storage', zh ? '存储空间' : 'Storage'],
				]
			case 'compass':
				return [['/compass/new', zh ? '新建空间' : 'New space']]
			case 'automations':
				return [['/user/settings/ai', zh ? '模型与共享' : 'Models and sharing']]
		}
	})
	let recent = $derived.by(() => {
		const known = recentProjects(session.user, projects).slice(0, 3)
		const entries = known.map((p) => ({ path: '/projects/' + p.id, title: p.title || '#' + p.id, id: p.id }))
		for (const id of visits) {
			if (id === current || entries.length >= 4) continue
			const item = stations.find((s) => s[0] === id)
			if (item) entries.push({ path: item[1], title: item[zh ? 2 : 3], id: undefined })
		}
		return entries
	})
	function go() {
		open(selected[1], name)
	}
	let face: HTMLDivElement
	const keys: HTMLButtonElement[] = []
	let angle = $state<number>(untrack(() => bearings[index]))
	type Turn = {
		pointer: number
		motion: DialMotion
		cx: number
		cy: number
		radius: number
		original: number
		center?: { x: number; y: number; moved: boolean }
	}
	let turn = $state.raw<Turn>()
	let gliding = $state(false)
	let suppressClick = false
	function align(next: number) {
		angle += delta(angle, next)
	}
	function pointTo(next: number, focus = true, coast = false) {
		gliding = coast
		index = (next + stations.length) % stations.length
		align(bearings[index])
		if (focus) void tick().then(() => keys[index]?.focus({ preventScroll: true }))
	}
	function start(e: PointerEvent, i?: number) {
		if (!e.isPrimary || e.button !== 0 || turn) return
		const { left, top, width, height } = face.getBoundingClientRect()
		const cx = left + width / 2
		const cy = top + height / 2
		const motion = new DialMotion()
		if (i !== undefined) motion.add(direction(e.clientX - cx, e.clientY - cy), e.timeStamp)
		turn = {
			pointer: e.pointerId,
			motion,
			cx,
			cy,
			radius: width / 2,
			original: index,
			center: i === undefined ? { x: e.clientX, y: e.clientY, moved: false } : undefined,
		}
		suppressClick = false
		;(e.currentTarget as HTMLButtonElement).setPointerCapture(e.pointerId)
		if (i !== undefined) pointTo(i, false)
	}
	function move(e: PointerEvent) {
		if (!turn || turn.pointer !== e.pointerId) return
		const center = turn.center
		if (center && !center.moved) {
			if (Math.hypot(e.clientX - center.x, e.clientY - center.y) < 7) return
			center.moved = true
		}
		const x = e.clientX - turn.cx,
			y = e.clientY - turn.cy
		if (Math.hypot(x, y) < turn.radius * (center ? 0.14 : 0.35)) return turn.motion.reset()
		align(direction(x, y))
		turn.motion.add(angle, e.timeStamp)
		index = closest(angle)
	}
	function finish(e: PointerEvent, cancelled = false) {
		if (!turn || turn.pointer !== e.pointerId) return
		const center = turn.center
		if (center && !cancelled) move(e)
		const next = cancelled
			? turn.original
			: turn.motion.target(angle, e.timeStamp, matchMedia('(prefers-reduced-motion: reduce)').matches)
		turn = undefined
		suppressClick = !center || center.moved || cancelled
		if (suppressClick) pointTo(next, true, !cancelled && next !== index)
	}
	function confirm(e: MouseEvent) {
		const openSelection = !suppressClick || e.detail === 0
		suppressClick = false
		if (openSelection) go()
	}
	function key(event: KeyboardEvent) {
		if (event.altKey || event.metaKey || event.ctrlKey || event.isComposing || event.keyCode === 229) return
		switch (event.key) {
			case 'ArrowRight':
			case 'ArrowDown':
				pointTo(index + 1)
				break
			case 'ArrowLeft':
			case 'ArrowUp':
				pointTo(index - 1)
				break
			case 'Home':
				pointTo(0)
				break
			case 'End':
				pointTo(stations.length - 1)
				break
			case 'Enter':
				if (!event.repeat) go()
				break
			default:
				return
		}
		event.preventDefault()
		event.stopPropagation()
	}
	onMount(() => {
		keys[index]?.focus({ preventScroll: true })
	})
	function trap(e: KeyboardEvent) {
		if (e.key !== 'Tab' || e.defaultPrevented) return
		const dialog = face.closest('dialog')
		if (!dialog) return
		const controls = Array.from(
			dialog.querySelectorAll<HTMLButtonElement>('button:enabled:not([tabindex="-1"])'),
		).filter((b) => b.getClientRects().length)
		const start = controls[0],
			end = controls.at(-1)
		if (
			start &&
			end &&
			((e.shiftKey && document.activeElement === start) || (!e.shiftKey && document.activeElement === end))
		) {
			e.preventDefault()
			;(e.shiftKey ? end : start).focus()
		}
	}
</script>

<svelte:window onkeydown={trap} />
<div class="wd" data-dial-ready>
	<header>
		<h2><span class="wd-reticle" aria-hidden="true"></span>{zh ? '工作区转盘' : 'Workspace dial'}</h2>
		<span class="wd-register" aria-hidden="true">ASTERING / NAV &nbsp; 08</span>
		<button class="action" onclick={search} data-dial-search aria-label={zh ? '搜索' : 'Search'}>
			<Search size={16} aria-hidden="true" /><span>{zh ? '搜索' : 'Search'}</span>
		</button>
		<button class="icon-key" onclick={close} aria-label={localize('misc.close', zh ? '关闭' : 'Close')}>
			<X size={20} aria-hidden="true" />
		</button>
	</header>
	<div class="wd-layout">
		<div class="wd-instrument">
			<div class={['wd-face', { turning: !!turn, gliding }]} bind:this={face} data-dial-face>
				<svg
					class="wd-plate"
					viewBox="-400 -400 800 800"
					aria-hidden="true"
					fill="none"
					stroke="currentColor"
				>
					<circle r="396" opacity=".39" />
					<circle r="388" stroke-width="2" opacity=".18" />
					<path d={rimMarks} opacity=".7" stroke-width="1.5" />
					<circle r="382" fill="var(--wd-recess)" stroke-width="2" stroke="var(--wd-bright)" />
					<circle r="365" stroke-width=".6" stroke="#b3c0c6" />
					<path d={encoder} stroke-width="2" stroke="#87999e" />
					<circle r="307" stroke-width="90" stroke="var(--wd-cast)" />
					<circle r="302" stroke-width="66" stroke="#69747c" stroke-dasharray="2 7" />
					<circle r="280" opacity=".44" stroke="#fff" />
					{#each blades as b}<path
							d={b.shape}
							transform="translate(0 5)"
							fill="#080d12"
							stroke="none"
						/>{/each}
					<circle r="243" fill="#121a20" stroke="#5c6872" stroke-width="4" />
					<path d={ringMarks} stroke-width="2" stroke="#b5bdc0" />
					<circle r="225" stroke="#65707a" stroke-width="1" />
					<circle r="216" stroke="#394852" stroke-width="5" />
					<circle r="211" stroke="#9eacae" stroke-width="1" />
					{#each [0, 180] as mark}
						<g transform={'rotate(' + mark + ')'}>
							<path d="M-19-366h38v10l-7 12h-24l-7-12z" fill="#222b32" stroke="#87959e" stroke-width="2" />
							<path d="M-6-357h12l-6 7Z" stroke="none" fill="var(--accent)" />
							<path d="M0-337v65" stroke="#0f171b" stroke-width="6" />
							<path d="M0-334v59" stroke="#bcc7ce" stroke-width="2" />
							<path d="M-5-261H5" stroke="var(--accent)" stroke-width="3" />
						</g>
					{/each}
					<g class="wd-rotor" style:transform={'rotate(' + angle + 'deg)'}>
						<path
							d="M-21 -244 H21 L21 -231 L0 -211 L-21 -231Z"
							fill="var(--accent)"
							stroke="#0b1014"
							stroke-width="2"
						/>
						<path d="M-8 -237H8M0 -237v15" stroke="#0b1014" stroke-width="3" />
						<path d="M0 228v16M-6 228v16M6 228v16" stroke="var(--accent)" stroke-width="2" />
					</g>
				</svg>
				<div role="radiogroup" aria-label={zh ? '选择工作区' : 'Choose a workspace'}>
					{#each stations as section, i (section[0])}
						{const Icon = $derived(icons[i])}
						{const plate = $derived(blades[i])}
						<button
							type="button"
							class="wd-blade"
							role="radio"
							aria-checked={index === i}
							tabindex={index === i ? 0 : -1}
							aria-label={section[zh ? 2 : 3]}
							title={section[zh ? 2 : 3]}
							data-station={section[0]}
							style={plate.style}
							bind:this={keys[i]}
							onkeydown={key}
							onpointerdown={(e) => start(e, i)}
							onpointermove={move}
							onpointerup={(e) => finish(e)}
							onpointercancel={(e) => finish(e, true)}
							onlostpointercapture={(e) => finish(e, true)}
							onclick={(e) => {
								if (!suppressClick || e.detail === 0) pointTo(i)
								suppressClick = false
							}}
						>
							<svg
								aria-hidden="true"
								class="wd-engraving"
								viewBox={plate.viewBox}
								fill="none"
								stroke="currentColor"
							>
								<path d={plate.shape} stroke-width="9" stroke="var(--wd-edge)" />
								<path d={plate.shape} stroke-width="4" stroke="var(--wd-inner)" />
								<g transform={'rotate(' + plate.bearing + ')'}>
									<path d="M-72-352 A360 360 0 0 1 72 -352" opacity=".75" />
									<path d="M-63-354 A360 360 0 0 1 -40 -358" stroke-width="4" />
									{#each [-13, 13] as a}
										<circle
											cx={point(267, a)[0]}
											cy={point(267, a)[1]}
											r="3"
											fill="currentColor"
											stroke="none"
										/>
									{/each}
									<path d="M-7-256h14" stroke-width="2" />
								</g>
							</svg>
							<span class="wd-label">
								<Icon size={28} strokeWidth={2.25} /><b>{section[zh ? 2 : 3]}</b><span>{code(i)}</span>
							</span>
						</button>
					{/each}
				</div>
				<button
					type="button"
					class="wd-enter"
					data-dial-enter
					onpointerdown={start}
					onpointermove={move}
					onpointerup={(e) => finish(e)}
					onpointercancel={(e) => finish(e, true)}
					onlostpointercapture={(e) => finish(e, true)}
					onclick={confirm}
					aria-label={zh ? '进入' + name : 'Open ' + name}
				>
					<span class="wd-index" aria-hidden="true">
						{code(index)} <i></i>
						{bearings[index].toString().padStart(3, '0')}°
					</span>
					<span class="wd-vignette">
						{#key selected[0]}<StationPrint station={selected[0]} />{/key}
					</span>
					<strong>{name}</strong>
					<span class="wd-go">{zh ? '点击进入' : 'Open'}<ArrowRight size={17} /></span>
				</button>
			</div>
		</div>
		<aside>
			<div class="wd-readout">
				<div class="wd-channel" aria-hidden="true">
					<span>{code(index)}</span>
					<div class="wd-scale">
						{#each stations as _, j}<i class={{ chosen: j === index }}></i>{/each}
					</div>
					08
				</div>
				<div class="wd-text" aria-live="polite" aria-atomic="true">
					<h3>{selected[0] === 'automations' && !zh ? 'Automations' : name}</h3>
					<p>{caption[index][zh ? 0 : 1]}</p>
				</div>
			</div>
			<div class="wd-shortcuts">
				<button class="wd-primary" onclick={go}>
					{zh ? '进入' + name : 'Open ' + name}<ArrowRight size={17} />
				</button>
				{#each shortcuts as link (link[0])}
					<button class="wd-utility" onclick={() => open(link[0], link[1])}>
						{link[1]}<ArrowUpRight size={15} />
					</button>
				{/each}
			</div>
			{#if recent.length}
				<div class="wd-recent" data-dial-recent>
					<h4><History size={15} />{zh ? '最近位置' : 'Recently visited'}</h4>
					{#each recent as place (place.path)}
						<button title={place.title} onclick={() => open(place.path, place.title)}>
							{#if place.id}<span class="wd-no">#{place.id}</span>{/if}
							<span class="wd-place">{place.title}</span><ArrowUpRight size={16} aria-hidden="true" />
						</button>
					{/each}
				</div>
			{/if}
		</aside>
	</div>
	<footer>
		<span class="wd-hand">
			{zh
				? '拖动转盘或点按外圈选择，点中央进入'
				: 'Drag the dial or tap the ring to select. Tap the centre to enter.'}
		</span>
		<span class="wd-key">
			<kbd>←</kbd><kbd>→</kbd>
			{zh ? '选择' : 'Select'} <kbd>Enter</kbd>
			{zh ? '进入' : 'Open'} <kbd>Esc</kbd>
			{zh ? '退出' : 'Close'}
		</span>
	</footer>
</div>
