<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount, tick } from 'svelte'
	import {
		ArrowLeft,
		ArrowRight,
		ChevronRight,
		ChevronDown,
		CalendarClock,
		LocateFixed,
		Minus,
		Plus,
		GitBranch,
	} from '@lucide/svelte'
	import { completed, safeColor } from '../board/cards'
	import type { BoardModel } from '../board/model.svelte'
	import { visibleRange } from './window.svelte'
	import { localParents, parentInfo, projectLabel } from './tree'
	import { groupRows, type Card } from '../board/hierarchy'
	import {
		axis,
		tick as dayNo,
		dateShift,
		geometry,
		isDay,
		monthBands,
		type Clock,
		type DateKey,
	} from './schedule'
	import { connections, plot } from './relations'
	import type { DisplayFields, Params } from './filters'
	import ScheduleEdit from './ScheduleEdit.svelte'
	let {
		board,
		tasks,
		clock,
		params,
		today,
		onwindow,
		zoomLevel,
		arrows,
		onDisplay,
		onEdit,
	}: {
		board: BoardModel
		tasks: Card[]
		clock: Clock
		params: Params
		today: string
		onwindow: (next: Partial<Params>) => void
		zoomLevel: number
		arrows: boolean
		onDisplay: (patch: DisplayFields) => void
		onEdit: (busy: boolean) => void
	} = $props()
	let zh = $derived(board.props.lang === 'zh-CN')
	let t = $derived(board.t)
	let folded = $derived(new Set(board.display.collapsed))
	let display = $derived(localParents(tasks, board.index))
	let tree = $derived(groupRows(tasks, board.index, display, folded, board.props.view.id!))
	let rows = $derived(plot(tree.rows, clock, params.dateFrom, params.dateTo))
	let width = $state(0)
	let area = $state<HTMLElement>()
	let sidebar = $state(0)
	let height = $state(0)
	const range = visibleRange(
		() => area,
		() => rows,
		() => height || 68,
		38,
	)
	export function orderedTasks() {
		return { cards: rows.map((row) => row.task), display }
	}
	export async function focusTask(id: number) {
		const index = rows.findIndex((row) => row.task.id === id)
		if (index >= 0) await range.focus(index)
	}

	let chart = $derived(axis(params.dateFrom, params.dateTo))
	let zoom = $derived(zoomLevel)
	const scales = [12, 24, 44, 76]
	let size = $derived(Math.max(width - sidebar - 2, chart.columns.length * scales[zoom]))
	let months = $derived(monthBands(params.dateFrom, chart.length, size))
	let monthName = $derived(
		new Intl.DateTimeFormat(board.props.lang, { month: 'long', year: 'numeric', timeZone: 'UTC' }),
	)
	let marks = $derived(
		chart.columns.map((c, i) => {
			const density =
				chart.stride > 1
					? Math.max(1, Math.ceil((88 * chart.columns.length) / size))
					: Math.max(1, Math.ceil((40 * chart.columns.length) / size))
			return {
				...c,
				show: i % density === 0 && ((100 - c.at) * size) / 100 >= (chart.stride === 1 ? 40 : 84),
			}
		}),
	)
	let todayAt = $derived((dayNo(today) - dayNo(params.dateFrom) + 0.5) / chart.length)
	let paths = $derived(
		arrows && !board.mask ? connections(rows, tasks, { ...board.index, display }, size, height) : [],
	)
	let drawn = $derived.by(() => {
		if (!paths.length || range.items.length === rows.length) return paths
		const low = range.first,
			high = low + range.items.length
		return paths.filter((edge) => edge.high >= low && edge.low < high)
	})
	let active = $state.raw<Card>()
	let message = $state('')
	let selected = $state<number>()
	let slide = $state.raw<{ task: Card; offset: number; mode: DateKey | 'all' }>()
	let saving = $state.raw<{ task: Card; patch: Partial<Card> }>()
	$effect(() => onEdit(!!(active || slide || saving)))
	const shifted = $derived(slide ? clock.slide(slide.task, slide.offset, slide.mode) : undefined)
	const activeDates = $derived.by(() => {
		const movement = slide && shifted ? { task: slide.task, patch: shifted } : saving
		return (
			movement && {
				id: movement.task.id,
				spot: geometry({ ...movement.task, ...movement.patch }, clock, params.dateFrom, params.dateTo),
			}
		)
	})
	const invalidMove = $derived(
		zh ? '无法移动，请核对起止时间。' : 'Could not reschedule. Check the date range.',
	)
	let pointer:
		| { id: number; target: HTMLButtonElement; x: number; scroll: number; task: Card; mode: DateKey | 'all' }
		| undefined
	let ignore = false
	let reset: ReturnType<typeof setTimeout>

	function toggle(id: number) {
		const k = board.props.view.id + ':' + id
		const next = new Set(folded)
		if (next.has(k)) next.delete(k)
		else next.add(k)
		board.change({ collapsed: [...next] })
	}
	async function adjust(n: number) {
		if (!area) return
		const middle = (width - sidebar) / 2
		const center = (area.scrollLeft + middle) / size
		onDisplay({ ganttZoom: n })
		await tick()
		if (area) area.scrollLeft = size * center - middle
	}
	function shift(direction: number) {
		const delta = direction * Math.max(1, Math.round(chart.length * 0.65))
		const dateFrom = dateShift(params.dateFrom, delta)
		const dateTo = dateShift(params.dateTo, delta)
		if (isDay(dateFrom) && isDay(dateTo)) onwindow({ dateFrom, dateTo })
	}
	function locate() {
		if (todayAt < 0 || todayAt > 1)
			onwindow({ dateFrom: dateShift(today, -15), dateTo: dateShift(today, 55) })
		else if (area) area.scrollLeft = todayAt * size - (width - sidebar) * 0.35
	}
	function open(task: Card) {
		if (!board.mask) board.open(board.lanes[0], task)
	}
	function edit(task: Card) {
		if (!board.editable(task) || ignore) return
		board.errors.delete('task:' + task.id)
		active = task
	}
	function down(e: PointerEvent, task: Card, mode: DateKey | 'all') {
		if (
			!board.editable(task) ||
			chart.stride > 1 ||
			!area ||
			!e.isPrimary ||
			e.pointerType === 'touch' ||
			e.button !== 0 ||
			pointer ||
			saving ||
			board.pending.has('task:' + task.id)
		)
			return
		message = ''
		ignore = false
		clearTimeout(reset)
		const target = e.currentTarget as HTMLButtonElement
		pointer = { id: e.pointerId, target, task, mode, x: e.clientX, scroll: area.scrollLeft }
		target.setPointerCapture(e.pointerId)
	}
	function move(e: PointerEvent) {
		if (!pointer || pointer.id !== e.pointerId || !area) return
		const offset = Math.round(
			((e.clientX - pointer.x + area.scrollLeft - pointer.scroll) * chart.length) / size,
		)
		if (slide?.offset !== offset && (offset || slide))
			slide = { mode: pointer.mode, task: pointer.task, offset }
	}
	function cancel() {
		const grip = pointer
		pointer = undefined
		if (grip?.target.hasPointerCapture(grip.id)) grip.target.releasePointerCapture(grip.id)
		if (slide) {
			ignore = true
			reset = setTimeout(() => (ignore = false), 300)
		}
		slide = undefined
	}
	async function finish(e: PointerEvent) {
		if (!pointer || pointer.id !== e.pointerId || !area) return
		move(e)
		const { task } = pointer
		const offset = slide?.offset
		const updates = shifted
		const box = area.getBoundingClientRect()
		cancel()
		if (
			!offset ||
			!board.editable(task) ||
			e.clientY < box.top ||
			e.clientY > box.bottom ||
			e.clientX < box.left + sidebar ||
			e.clientX > box.right
		)
			return
		if (!updates || !Object.keys(updates).length) {
			message = invalidMove
			return
		}
		const key = 'task:' + task.id
		saving = { task, patch: updates }
		const saved = await board.run(key, () => board.props.onupdate(task, updates), 'saved')
		saving = undefined
		if (!saved) message = t(board.errors.get(key) ?? 'failed')
	}
	function keyboard(e: KeyboardEvent) {
		if (e.key === 'Escape' && pointer) {
			e.preventDefault()
			cancel()
			return
		}
		const node = e.target as HTMLElement
		if (
			!area ||
			board.mask ||
			e.isComposing ||
			e.defaultPrevented ||
			!area.contains(node) ||
			!node.matches('[data-open]')
		)
			return
		const row = node.closest<HTMLElement>('[data-index]')
		if (!row) return
		const i = Number(row.dataset.index)
		const target =
			e.key === 'Home'
				? 0
				: e.key === 'End'
					? rows.length - 1
					: e.key === 'ArrowDown'
						? i + 1
						: e.key === 'ArrowUp'
							? i - 1
							: undefined
		if (target !== undefined) {
			e.preventDefault()
			void range.focus(target)
		}
	}
	function compact(row: (typeof rows)[number]) {
		if (board.mask || params.dateFrom.slice(0, 4) !== params.dateTo.slice(0, 4)) return description(row)
		const day = (date?: string) =>
			date?.startsWith(params.dateFrom.slice(0, 4)) ? date.slice(5).replace('-', '/') : date
		const range =
			row.start && (row.end || row.due)
				? day(row.start) + ' – ' + day(row.end || row.due)
				: row.start
					? (zh ? '开始 ' : 'Start ') + day(row.start)
					: row.end
						? (zh ? '结束 ' : 'End ') + day(row.end)
						: ''
		return [range, row.due && t('due') + ' ' + day(row.due)].filter(Boolean).join(' · ') || description(row)
	}
	function description(row: Pick<(typeof rows)[number], 'start' | 'end' | 'due'>) {
		if (board.mask) return t('masked')
		return (
			[
				row.start && (zh ? '开始 ' : 'Start ') + row.start,
				row.end && (zh ? '结束 ' : 'End ') + row.end,
				row.due && t('due') + ' ' + row.due,
			]
				.filter(Boolean)
				.join(' · ') || (zh ? '未排期' : 'Unscheduled')
		)
	}
	function preview(row: (typeof rows)[number]) {
		return !board.mask && activeDates?.id === row.task.id ? activeDates.spot : row
	}
	function select(id?: number) {
		selected = id
	}
	// A past month opened on a phone can otherwise show a completely blank
	// grid. Align the initial scale with the first plotted task instead.
	let aligned = ''
	$effect(() => {
		const scope = params.dateFrom + ':' + params.dateTo + ':' + params.page + ':' + params.q
		if (!area || !width || !sidebar || scope === aligned || !board.index.loaded.size) return
		const present = todayAt >= 0 && todayAt <= 1
		const first = present
			? undefined
			: rows.find(
					(row) =>
						!!row.bar || row.begin !== undefined || row.finish !== undefined || row.deadline !== undefined,
				)
		const anchor = present
			? todayAt
			: (first?.bar?.left ?? first?.begin ?? first?.finish ?? first?.deadline ?? 0) / 100
		aligned = scope
		area.scrollLeft = Math.max(0, anchor * size - (width - sidebar) * (present ? 0.35 : 0.14))
	})
	$effect(() => {
		params.page
		if (area) area.scrollTop = 0
	})
	onMount(() => {
		window.addEventListener('keydown', keyboard)
		window.addEventListener('blur', cancel)
		return () => {
			window.removeEventListener('keydown', keyboard)
			window.removeEventListener('blur', cancel)
			cancel()
			clearTimeout(reset)
		}
	})
</script>

<div class="commands">
	<button class="ba-control ba-icon" aria-label={zh ? '前一时段' : 'Earlier'} onclick={() => shift(-1)}>
		<ArrowLeft size={16} />
	</button>
	<button class="ba-control" onclick={locate}>
		<LocateFixed size={15} />{localize('input.datepicker.today', zh ? '今天' : 'Today')}
	</button>
	<button class="ba-control ba-icon" aria-label={zh ? '后一时段' : 'Later'} onclick={() => shift(1)}>
		<ArrowRight size={16} />
	</button>
	<button
		class="ba-control ba-icon"
		disabled={zoom <= 0}
		aria-label={localize('misc.zoomOut', zh ? '缩小' : 'Zoom out')}
		onclick={() => adjust(zoom - 1)}
	>
		<Minus size={16} />
	</button>
	<button
		class="ba-control ba-icon"
		disabled={zoom >= scales.length - 1}
		aria-label={localize('misc.zoomIn', zh ? '放大' : 'Zoom in')}
		onclick={() => adjust(zoom + 1)}
	>
		<Plus size={16} />
	</button>
	<button
		class="ba-control ba-icon"
		aria-pressed={arrows}
		title={zh ? '显示依赖连线' : 'Dependency arrows'}
		aria-label={zh ? '显示依赖连线' : 'Dependency arrows'}
		onclick={() => onDisplay({ ganttArrows: !arrows })}
	>
		<GitBranch size={16} />
	</button>
	<small>{params.dateFrom} – {params.dateTo} · {chart.stride} {zh ? '天 / 格' : 'days / tick'}</small>
	<div class="drag-report" role="status" aria-label={zh ? '排期变动' : 'Schedule change'} aria-atomic="true">
		{#if !board.mask && activeDates}
			{saving ? t('saving') + ' · ' : ''}{description(activeDates.spot)}
		{:else if !board.mask && slide?.offset}{invalidMove}{/if}
	</div>
</div>
{#if message}<p role="alert" class="ba-issue">{message}</p>{/if}
<div class="chart" data-mask-scroll bind:this={area} bind:clientWidth={width} style:--width={size + 'px'}>
	<div class="line heading">
		<div class="meta" bind:offsetWidth={sidebar}>
			<span>{zh ? '任务排期' : 'Schedule'}</span>
		</div>
		<div class={['scale', { months: months.length > 0 }]}>
			{#each months as month (month.start.getTime())}
				<div class="month" style:left={month.left + '%'} style:width={month.width + '%'}>
					{const name = $derived(monthName.format(month.start))}
					<span title={name}>{name}</span>
				</div>
			{/each}
			{#each marks as mark}
				<span
					class={['day', { weekend: chart.stride === 1 && mark.weekday >= 5 }]}
					style:left={mark.at + '%'}
					style:width={mark.width + '%'}
					title={mark.date}
				>
					{#if mark.show}{chart.stride === 1 ? mark.date.slice(5).replace('-', '/') : mark.date}{/if}
				</span>
			{/each}
		</div>
	</div>
	<div class="axis" role="list" aria-label={zh ? '任务排期' : 'Schedule'}>
		<div class="grid" aria-hidden="true" style:left={sidebar + 'px'}>
			{#each marks as mark}
				<i
					class={{ weekend: chart.stride === 1 && mark.weekday >= 5 }}
					style:left={mark.at + '%'}
					style:width={mark.width + '%'}
				></i>
			{/each}
			{#if todayAt >= 0 && todayAt <= 1}<i class="today" style:left={todayAt * 100 + '%'}></i>{/if}
			{#if drawn.length && height}
				<svg aria-hidden="true" width={size} height={height * rows.length} fill="none" stroke-width="1.5">
					{#each drawn as arrow (arrow.key)}<path
							d={arrow.path}
							stroke={arrow.kind === 'blocking' ? 'var(--error)' : 'var(--muted)'}
						/>{/each}
				</svg>
			{/if}
		</div>
		{#if range.before}<div aria-hidden="true" style:height={range.before + 'px'}></div>{/if}
		{#each range.items as row, relative (row.key)}
			{const i = $derived(range.first + relative)}
			{const task = $derived(row.task)}
			{const spot = $derived(preview(row))}
			{const works = $derived(!board.mask && !row.context && board.editable(task))}
			{const title = $derived(board.mask ? t('task') + ' ' + (i + 1) : task.title)}
			{const tip = $derived(description(spot))}
			{const other = $derived(
				!board.mask && task.project_id !== board.props.project.id
					? projectLabel(task, board.props.project, board.props.scope?.sources)
					: undefined,
			)}
			{const parents = $derived(!board.mask ? parentInfo(board.index, task.id, zh) : undefined)}
			<div
				class={['line', { selected: selected === task.id, context: row.context }]}
				bind:offsetHeight={height}
				data-row={board.mask ? undefined : task.id}
				role="listitem"
				aria-posinset={i + 1}
				aria-setsize={rows.length}
				data-index={i}
				{@attach range.measure}
			>
				<div class="meta" style:--depth={Math.min(row.depth, 3)}>
					{#if row.local}
						{const closed = $derived(folded.has(board.props.view.id + ':' + task.id))}
						<button
							class="ba-control ba-icon"
							aria-expanded={!closed}
							aria-label={t(closed ? 'expand' : 'collapse')}
							onclick={() => toggle(task.id)}
						>
							{#if closed}<ChevronRight size={15} />{:else}<ChevronDown size={15} />{/if}
						</button>
					{/if}
					<button
						class="name"
						disabled={row.context || board.mask}
						data-open={board.mask ? undefined : task.id}
						title={title +
							' · ' +
							tip +
							(parents ? ' · ' + parents.label : '') +
							(other ? ' · ' + other : '')}
						onfocus={() => select(task.id)}
						onclick={() => open(task)}
					>
						<b>{title}</b><small>
							{#if other && !board.owned}{zh ? '关联项目' : 'Other project'} {other} ·
							{/if}{#if parents}{zh ? '上级' : 'Parents'} {parents.count} ·
							{/if}{row.context ? t('context') : compact(row)}{#if other && board.owned}
								· {other}{/if}
						</small>
					</button>
					{#if works}
						<button
							class="ba-control ba-icon clock"
							title={zh ? '安排时间' : 'Schedule'}
							aria-label={zh ? '安排时间' : 'Schedule'}
							onclick={() => edit(task)}
						>
							<CalendarClock size={16} />
						</button>
					{/if}
				</div>
				<div class="lane" style:--color={safeColor(task.hex_color)}>
					{#if spot.bar}
						<div
							class={[
								'bar',
								{ done: completed(task), before: spot.bar.clippedLeft, after: spot.bar.clippedRight },
							]}
							style:left={spot.bar.left + '%'}
							style:width={spot.bar.width + '%'}
						>
							<span style:width={100 * (completed(task) ? 1 : (task.percent_done ?? 0)) + '%'}></span>
							<button
								class={['move', { movable: works && chart.stride === 1 }]}
								disabled={board.mask || row.context}
								title={tip}
								aria-label={title + ' · ' + tip}
								onpointerdown={(e) => down(e, task, 'all')}
								onpointermove={move}
								onpointerup={finish}
								onpointercancel={cancel}
								onlostpointercapture={cancel}
								onclick={() => {
									if (!ignore) open(task)
								}}
							>
								{title}
							</button>
							{#if works && chart.stride === 1 && spot.bar.width * size > 3800}
								{#each ['start_date', 'end_date'] as field}
									{#if field === 'start_date' ? !spot.bar.clippedLeft : !spot.bar.clippedRight}
										<button
											class={['resize', { right: field === 'end_date' }]}
											aria-label={field === 'start_date'
												? zh
													? '调整开始'
													: 'Adjust start'
												: zh
													? '调整结束'
													: 'Adjust end'}
											onpointerdown={(e) =>
												down(
													e,
													task,
													field === 'start_date' ? 'start_date' : row.end ? 'end_date' : 'due_date',
												)}
											onpointermove={move}
											onpointerup={finish}
											onpointercancel={cancel}
											onlostpointercapture={cancel}
											onclick={() => edit(task)}
										></button>
									{/if}
								{/each}
							{/if}
						</div>
					{/if}
					{#each ['start_date', 'end_date', 'due_date'] as field}
						{const at = $derived(
							field === 'due_date'
								? spot.deadline
								: spot.bar
									? undefined
									: field === 'start_date'
										? spot.begin
										: spot.finish,
						)}
						{#if at !== undefined}
							<button
								class={['point', { due: field === 'due_date', movable: works && chart.stride === 1 }]}
								style:left={at + '%'}
								disabled={board.mask || row.context}
								title={tip}
								aria-label={title + ' · ' + tip}
								onpointerdown={(e) => down(e, task, field as DateKey)}
								onpointermove={move}
								onpointerup={finish}
								onpointercancel={cancel}
								onlostpointercapture={cancel}
								onclick={() => {
									if (!ignore) open(task)
								}}
							></button>
						{/if}
					{/each}
				</div>
			</div>
		{/each}
		{#if range.after}<div aria-hidden="true" style:height={range.after + 'px'}></div>{/if}
	</div>
</div>
{#if active && board.editable(active) && !board.mask}
	<ScheduleEdit {board} task={active} {clock} dismiss={() => (active = undefined)} />
{/if}

<style>
	.commands {
		display: flex;
		position: relative;
		gap: 3px;
		align-items: center;
		padding: 3px var(--ba-edge);
		background: var(--paper);
		border-bottom: 1px solid var(--line);
		flex-wrap: wrap;
	}
	.drag-report {
		position: absolute;
		z-index: 4;
		inset: 100% 6px auto auto;
		pointer-events: none;
		color: var(--ink);
		background: var(--surface);
		font: 600 0.78rem var(--mono);
	}
	.drag-report:not(:empty) {
		padding: 6px 8px;
		border: 1px solid var(--blue);
	}
	.commands small {
		font: 0.8rem var(--mono);
		color: var(--muted);
		margin-left: auto;
	}
	.commands button[aria-pressed='true'] {
		color: var(--blue);
	}
	.chart {
		overflow: auto;
		flex: 1;
		position: relative;
		overscroll-behavior: contain;
		background: var(--surface);
		--left: clamp(206px, 24cqi, 368px);
		--row: 4.25rem;
	}
	.line {
		display: flex;
		height: var(--row);
		width: calc(var(--left) + var(--width));
		border-bottom: 1px solid var(--line);
	}
	.line:hover,
	.line.selected {
		background: color-mix(in srgb, var(--blue) 8%, transparent);
	}
	.line.context {
		background: color-mix(in srgb, var(--ink) 4%, transparent);
	}
	.meta {
		display: flex;
		align-items: center;
		width: var(--left);
		flex: none;
		position: sticky;
		left: 0;
		z-index: 2;
		background: var(--surface);
		padding-inline-start: calc(10px + var(--depth, 0) * 12px);
		border-inline-end: 1px solid var(--line);
	}
	.line.selected .meta {
		box-shadow: inset 4px 0 var(--blue);
	}
	.name {
		text-align: start;
		min-width: 0;
		flex: 1;
		padding-inline: 5px;
	}
	.name b,
	.name small {
		font-size: 0.875rem;
		display: block;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.name small {
		font-size: 0.73rem;
		color: var(--muted);
		margin-top: 5px;
	}
	.name:hover b {
		color: var(--blue);
	}
	.line.heading {
		position: sticky;
		top: 0;
		z-index: 3;
		height: 38px;
		background: var(--ink);
		color: var(--surface);
	}
	.heading .meta {
		background: var(--ink);
		font-weight: 650;
		font-size: 0.88rem;
	}
	.lane,
	.scale,
	.grid {
		width: var(--width);
		position: relative;
		flex: none;
	}
	.scale .day,
	.grid i {
		position: absolute;
		height: 100%;
		border-inline-start: 1px solid var(--line);
	}
	.scale .day {
		display: flex;
		align-items: center;
		padding-inline: 2px;
		white-space: nowrap;
		font: 0.69rem var(--mono);
		border-color: #9996;
	}
	.scale {
		overflow: clip;
	}
	.scale.months .day {
		top: 17px;
		height: calc(100% - 17px);
	}
	.month {
		position: absolute;
		height: 17px;
		border-inline-start: 1px solid #9996;
		border-block-end: 1px solid #9996;
		font: 600 0.6875rem/16px var(--mono);
	}
	.month span {
		display: inline-block;
		position: sticky;
		left: var(--left);
		max-width: 100%;
		padding-inline: 3px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.axis {
		position: relative;
		width: calc(var(--left) + var(--width));
	}
	.grid {
		position: absolute;
		inset: 0 auto 0 auto;
		overflow: hidden;
		pointer-events: none;
	}
	.grid .weekend {
		background: color-mix(in srgb, var(--ink) 4%, transparent);
	}
	.scale .weekend {
		color: var(--accent);
	}
	.grid .today {
		border-inline-start: 2px solid var(--blue);
	}
	.grid svg {
		position: absolute;
		inset: 0;
	}
	.bar {
		position: absolute;
		top: 50%;
		height: 28px;
		transform: translateY(-50%);
		border: 1px solid var(--color, var(--blue));
		background: color-mix(in srgb, var(--color, var(--blue)) 14%, var(--surface));
		min-width: 2px;
	}
	.bar > span {
		display: block;
		height: 100%;
		background: color-mix(in srgb, var(--color, var(--blue)) 34%, var(--surface));
	}
	.bar.done {
		opacity: 0.68;
	}
	.bar.before {
		border-inline-start-style: dashed;
	}
	.bar.after {
		border-inline-end-style: dashed;
	}
	.move,
	.resize {
		position: absolute;
		inset: 0;
	}
	.movable {
		cursor: grab;
	}
	.move {
		width: 100%;
		text-align: left;
		padding-inline: 12px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		font-weight: 650;
		font-size: 0.81rem;
	}
	.resize {
		width: 11px;
		cursor: ew-resize;
		inset: 0 auto 0 0;
	}
	.resize:before {
		content: '';
		position: absolute;
		inset: 5px 3px;
		border-inline: 1px solid var(--ink);
	}
	.resize.right {
		inset: 0 0 0 auto;
	}
	.point {
		position: absolute;
		top: 50%;
		width: 20px;
		height: 24px;
		transform: translate(-50%, -50%);
		display: grid;
		place-items: center;
	}
	.point:before {
		content: '';
		display: block;
		width: 11px;
		height: 11px;
		transform: rotate(45deg);
		background: var(--ink);
		border: 1px solid var(--surface);
	}
	.point.due:before {
		background: var(--accent);
		border-color: var(--ba-hot);
	}
	button:disabled {
		opacity: 0.68;
		cursor: default;
	}
	@container board (max-width:680px) {
		.chart {
			--left: clamp(140px, 46cqi, 260px);
			--row: 5.125rem;
		}
		.meta {
			padding-inline-start: calc(2px + var(--depth, 0) * 5px);
		}
		.meta button.ba-control.ba-icon {
			min-width: 30px;
		}
		.meta .name b,
		.meta .name small {
			font-size: 0.72rem;
			display: -webkit-box;
			white-space: normal;
			line-height: 1.28;
			-webkit-line-clamp: 2;
			line-clamp: 2;
			-webkit-box-orient: vertical;
			overflow-wrap: anywhere;
		}
		.meta .name b {
			font-size: 0.82rem;
		}
		.commands small {
			font-size: 0.73rem;
		}
		.commands {
			padding: 1px 5px;
		}
		.commands small {
			margin: 0 auto 4px;
		}
	}
	@media (pointer: coarse) {
		.meta button.ba-control.ba-icon {
			min-width: 44px;
			min-height: 44px;
		}
		.resize {
			display: none;
		}
	}
</style>
