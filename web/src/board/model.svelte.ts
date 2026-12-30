import { tick } from 'svelte'
import { nearby, type Place } from './returnFocus'
import { defaultsFor, taskDates } from '../settings/preferred'
import { doneClick } from '../settings/feedback'
import { guestTaskTitle } from '../guest/taskTitle'
import {
	creationKey,
	creationTimeRemaining,
	startCreationWindow,
	type CreationWindow,
} from '../core/creation'
import { SvelteMap, SvelteSet } from 'svelte/reactivity'
import {
	blockedMove,
	canUpdate,
	defaults,
	completed,
	filterCards,
	hasFilters,
	isFull,
	quickTitles,
	remainingSlots,
	writable,
	ownsColumns,
} from './cards'
import {
	focusScope,
	groupedProgress,
	groupRows,
	hasId,
	hierarchy,
	plainRow,
	type Card,
	type Lane,
} from './hierarchy'
import { translator, type Label } from './i18n'
import { boardPreferences, storageKey, type Display } from './preferences'
import { laneCreation } from './laneCreation.svelte'
import type { BoardProps, Task } from './types'

type Tool =
	| { kind: 'show' | 'filter' | 'info' }
	| { kind: 'lane'; lane?: number }
	| { kind: 'move'; lane: number; task: number }

export type Layout = Display['layout']
export type Jump = { lane: number; task?: number; editor?: boolean; focus?: boolean; instant?: boolean; target?: 'family' }

type TaskCreation = {
	titles: string[]
	skippedLabel: boolean
	receipt?: CreationWindow & { key: string }
	unavailable?: 'creationNoRetry' | 'creationConflict'
}

function issue(reason: unknown): Label {
	if (reason instanceof TypeError) return 'uncertain'
	const status = (reason as { status?: number } | null)?.status
	if (status === 403 || status === 401) return 'forbidden'
	if (
		status === 404 ||
		status === 409 ||
		status === 412 ||
		(status === 422 && (reason as { patchConflict?: boolean })?.patchConflict)
	)
		return 'stale'
	return 'failed'
}

/** A single board lifetime. No server state is copied to the presentation model. */
export class BoardModel {
	private readonly getProps: () => BoardProps
	get props() {
		return this.getProps()
	}
	readonly key: string
	readonly preferences: ReturnType<typeof boardPreferences>
	readonly columnCreation: ReturnType<typeof laneCreation>
	display!: Display
	private layoutOverride = $state<Layout>()
	layout = $derived(this.layoutOverride ?? this.display.layout)
	filters = $state(defaults())
	focus = $state<number | null>(null)
	focusLane?: number
	transient = $state.raw<Set<string>>(new Set())
	now = $state(Date.now())
	tool = $state.raw<Tool | null>(null)
	notice = $state<Label | null>(null)
	undoCheckIn = $state.raw<{ task: number; perform: () => Promise<unknown> }>()
	targetLane = $state<number | null>(null)
	quick = $state<number | null>(null)
	jump = $state.raw<Jump | null>(null)
	lastCard = $state.raw<Place | null>(null)
	readonly titleEditors = new SvelteSet<symbol>()
	readonly quickDrafts = new SvelteMap<number, string>()
	readonly taskCreations = new SvelteMap<number, TaskCreation>()
	readonly drafts = new SvelteMap<number, { title: string; before: string }>()
	columnDraft: string | null = null
	readonly pending = new SvelteSet<string>()
	readonly errors = new SvelteMap<string, Label>()
	localMask = $state(false)
	closed = false
	private timer?: ReturnType<typeof setTimeout>

	constructor(getProps: () => BoardProps) {
		this.getProps = getProps
		const props = getProps()
		this.columnCreation = laneCreation(props)
		this.key = storageKey(props)
		this.preferences = boardPreferences(props.session, this.key, props.project.id + ':' + props.view.id)
		this.display = $state.raw(this.preferences.load())
		if (new URLSearchParams(location.search).get('layout') === 'ledger') this.layoutOverride = 'ledger'
	}

	t = $derived(translator(this.props.lang))
	account = $derived(defaultsFor(this.props.session?.user.settings))
	date = $derived(taskDates(this.props.lang, this.props.timezone, this.props.session?.user.settings))
	mask = $derived(this.props.privateMode ?? this.localMask)
	write = $derived(!this.mask && writable(this.props))
	owned = $derived(!this.mask && ownsColumns(this.props))
	manual = $derived((this.write || this.owned) && this.props.view.bucket_configuration_mode === 'manual')
	grouped = $derived(this.display.mode === 'groups')
	filtered = $derived(!!this.props.serverFilter?.active || hasFilters(this.filters))
	clearFilters() {
		this.filters = defaults()
		if (this.props.serverFilter?.active) this.props.serverFilter.apply()
	}
	orderable = $derived(this.manual && !this.grouped && !this.filtered && this.focus === null)
	lanes = $derived(this.props.buckets.filter(hasId))
	active = $derived(this.lanes.find((lane) => lane.id === this.targetLane) ?? this.lanes[0])
	index = $derived(hierarchy(this.lanes))
	scope = $derived(focusScope(this.index, this.focus))
	focused = $derived(this.focus === null ? undefined : this.index.known.get(this.focus))
	canFold = $derived(this.layout === 'rail' && !this.mask && !this.filtered && !this.focused)
	folded = $derived(new Set(this.canFold ? this.display.collapsedLanes : []))
	// Do not regroup every loaded task for a width or column preference change.
	private groupKeys = $derived(this.display.collapsed.join('|'))
	collapsed = $derived(
		this.filtered || this.focused ? this.transient : new Set(this.groupKeys ? this.groupKeys.split('|') : []),
	)
	private scopedColumns = $derived.by(() => {
		const now = this.filters.status === 'overdue' ? this.now : 0
		return this.lanes.map((lane) => {
			const raw = (lane.tasks ?? []).filter(hasId)
			const loaded = raw.length
			const total = Math.max(loaded, lane.count ?? 0)
			const family = this.scope.family
			const visible = family ? raw.filter((task) => family.has(task.id)) : raw
			const cards = filterCards(visible, this.filters, this.props.userId, now, this.props.lang)
			return { lane, cards, loaded, total, more: total > loaded }
		})
	})
	columns = $derived(
		this.scopedColumns.map((column) => ({
			...column,
			...(this.grouped
				? groupRows(column.cards, this.index, this.scope.display, this.collapsed, column.lane.id)
				: { rows: column.cards.map(plainRow), groups: [] }),
		})),
	)
	groupProgress = $derived(
		this.grouped && !this.mask ? groupedProgress(this.index, this.scopedColumns) : undefined,
	)
	groups = $derived(this.columns.flatMap((column) => column.groups))
	matched = $derived(this.columns.reduce((sum, column) => sum + column.cards.length, 0))
	detail = $derived.by(() => {
		const id = this.props.selection
		if (id === null) return undefined
		const detail = this.props.detail
		if (detail === null) return undefined
		return detail && hasId(detail) && detail.id === id ? detail : this.index.loaded.get(id)?.task
	})

	dispose() {
		this.closed = true
		this.columnDraft = null
		this.clearTaskCreations()
		clearTimeout(this.timer)
	}

	clearTaskCreations() {
		for (const id of this.quickDrafts.keys()) this.errors.delete('create:' + id)
		this.quickDrafts.clear()
		this.taskCreations.clear()
		this.quick = null
	}

	setMask(value: boolean) {
		const update = this.mask && !value
		this.tool = null
		if (this.props.onprivacy) this.props.onprivacy(value)
		else this.localMask = value
		const { session, project, view, selection } = this.props
		if (update && session && project.id !== undefined && view.id !== undefined) {
			const kind = view.view_kind === 'kanban' ? 'board' : 'views'
			void session.cache.invalidateQueries({ queryKey: [kind, project.id, view.id] })
			if (selection !== null) void session.cache.invalidateQueries({ queryKey: ['task', selection] })
		}
	}

	change(patch: Partial<Display>) {
		if (patch.mode === 'cards') this.focus = null
		if (patch.layout) this.layoutOverride = undefined
		this.display = this.preferences.save(patch)
	}

	setFold(id: number, value: boolean) {
		if (!this.canFold || this.closed || !this.lanes.some((l) => l.id === id) || this.folded.has(id) === value)
			return
		const current = new Set(this.lanes.map((l) => l.id))
		const next = this.display.collapsedLanes.filter((old) => current.has(old) && old !== id)
		if (value) next.push(id)
		this.change({ collapsedLanes: next })
	}

	toggleGroups(keys: string[], collapse: boolean) {
		const set = new Set(this.collapsed)
		for (const key of keys) {
			if (collapse) set.add(key)
			else set.delete(key)
		}
		if (this.filtered || this.focused) this.transient = set
		else this.change({ collapsed: [...set] })
	}

	jumpTo(id: number, lane?: number, focusTarget?: Jump['target']) {
		const record = this.index.loaded.get(id)
		if (!record) return
		const target = lane === undefined || !record.lanes.includes(lane) ? record.lanes[0] : lane
		let parent = this.scope.display.get(id)
		const groups: string[] = []
		while (parent !== undefined) {
			groups.push(target + ':' + parent)
			parent = this.scope.display.get(parent)
		}
		if (groups.some((key) => this.collapsed.has(key))) this.toggleGroups(groups, false)
		this.jump = { task: id, lane: target, focus: true, target: focusTarget }
	}

	editable(task: Task) {
		return !this.mask && canUpdate(this.props, task)
	}

	// The collection provides an instant preview, not authorization to edit in
	// the drawer. Keep permission checks out of the hot card rendering path.
	editableDetail(task: Task) {
		return (
			(!this.props.session || (this.props.detail?.id === task.id && !this.props.retryDetail)) &&
			this.editable(task)
		)
	}

	addable(lane: Lane) {
		return this.write && this.manual && !isFull(lane)
	}

	openable(lane: Lane) {
		return this.write && this.manual && (!isFull(lane) || this.taskCreations.has(lane.id))
	}

	add(lane: Lane) {
		if (!this.openable(lane)) return
		this.quick = lane.id
		this.jump = { lane: lane.id, editor: true }
	}

	open(lane: Lane, task: Card) {
		if (this.mask) return
		this.rememberCard(task.id, lane.id)
		this.props.onselect(task.id)
	}

	rememberCard(id: number, preferred?: number) {
		const lanes = this.index.loaded.get(id)?.lanes
		if (!lanes?.length) return
		const lane = preferred !== undefined && lanes.includes(preferred) ? preferred : lanes[0]
		const rows = this.columns.find((col) => col.lane.id === lane)?.rows
		this.lastCard = { lane, task: id, row: rows?.findIndex((row) => row.task.id === id && !row.context) }
	}

	forgetRemovedCard(id: number) {
		if (this.lastCard?.task !== id) return
		const anchor = this.lastCard
		const col = this.columns.find((col) => col.lane.id === anchor.lane)
		this.lastCard = { ...anchor, task: nearby(col?.rows ?? [], anchor, id) }
	}

	returnToCard() {
		const anchor = this.lastCard
		if (!anchor) return
		this.lastCard = null
		const column = this.columns.find((col) => col.lane.id === anchor.lane)
		if (!column) {
			if (this.active) this.jump = { lane: this.active.id, focus: true }
			return
		}
		if (anchor.task !== undefined && column.cards.some((card) => card.id === anchor.task)) {
			this.jumpTo(anchor.task, anchor.lane)
			return
		}
		const task = anchor.task === undefined ? undefined : nearby(column.rows, anchor)
		this.jump = { lane: anchor.lane, task, focus: true }
	}

	closeDetail() {
		this.props.onselect(null)
	}

	inform(label: Label) {
		clearTimeout(this.timer)
		this.undoCheckIn = undefined
		this.notice = label
		this.timer = setTimeout(() => {
			this.notice = null
		}, 3200)
	}

	informCreation(hidden: boolean, skippedLabel = false) {
		if (skippedLabel) this.inform(hidden ? 'guestCreatedHidden' : 'guestCreated')
		else this.inform(hidden ? 'createdHidden' : 'created')
	}

	async run<T>(key: string, request: () => Promise<T>, confirm?: Label): Promise<{ result: T } | null> {
		if (this.closed || this.pending.has(key) || this.mask || this.props.paused) return null
		this.errors.delete(key)
		this.pending.add(key)
		try {
			const result = await request()
			if (this.closed) return null
			if (confirm) this.inform(confirm)
			return { result }
		} catch (error) {
			if (!this.closed && (error as { name?: string })?.name !== 'AbortError') {
				this.errors.set(key, key.startsWith('load:') ? 'loadFailed' : issue(error))
			}
			return null
		} finally {
			this.pending.delete(key)
		}
	}

	async create(id: number, retry = false) {
		const lane = this.lanes.find((bucket) => bucket.id === id)
		const prior = this.taskCreations.get(id)
		if (
			!lane ||
			!this.openable(lane) ||
			(retry ? !prior?.receipt || prior.unavailable : prior || !this.addable(lane))
		)
			return
		const key = 'create:' + id
		const draft = this.quickDrafts.get(id)
		if (!draft?.trim()) {
			this.errors.set(key, 'required')
			return
		}
		const batch = this.props.oncreatebatch
		let submitted = prior
		if (!submitted) {
			const entries = batch ? quickTitles(draft) : [draft.trim()]
			const guest = this.props.session?.guest ? entries.map(guestTaskTitle) : undefined
			const titles = guest?.map((entry) => entry.title) ?? entries
			if (titles.length > 100 || titles.length > remainingSlots(lane)) {
				this.errors.set(key, titles.length > 100 ? 'batchMax' : 'batchFull')
				return
			}
			submitted = { titles, skippedLabel: guest?.some((entry) => entry.skippedLabel) ?? false }
		}
		const attempt = submitted
		const saved = await this.run(key, async () => {
			if (prior?.receipt && creationTimeRemaining(prior.receipt) <= 0) return null
			const supported = await this.props.ontaskreceipts?.(retry).catch(() => undefined)
			if (
				this.closed ||
				!this.write ||
				!this.manual ||
				this.props.paused ||
				this.props.session?.signal.aborted
			)
				return null
			if (prior?.receipt) {
				if (this.taskCreations.get(id) !== prior || creationTimeRemaining(prior.receipt) <= 0) return null
				if (supported === false) this.taskCreations.set(id, { ...prior, unavailable: 'creationNoRetry' })
				if (!supported) return null
			} else if (supported) {
				attempt.receipt = { key: creationKey(), ...startCreationWindow() }
			}
			const { titles, receipt } = attempt
			try {
				if (batch && titles.length > 1) return await batch(id, titles, receipt?.key)
				return [await this.props.oncreate(id, titles[0], receipt?.key)]
			} catch (error) {
				if (this.closed || !writable(this.props) || this.props.session?.signal.aborted) throw error
				const status = (error as { status?: number } | null)?.status
				if (prior && (status === 401 || status === 403)) {
					this.taskCreations.delete(id)
					this.quickDrafts.delete(id)
				} else if (prior?.receipt && (status === 404 || status === 405)) {
					// A downgraded server may lack the protected route. A 404
					// has already refreshed access in mutation(). Keep only a
					// still-mounted writable composer's draft for manual review.
					this.taskCreations.set(id, { ...prior, unavailable: 'creationNoRetry' })
				} else if (!status || status === 408 || status === 429 || status >= 500) {
					this.taskCreations.set(id, attempt)
				} else if (prior) {
					this.taskCreations.set(id, { ...prior, unavailable: 'creationConflict' })
				}
				throw error
			}
		})
		if (!saved?.result || !writable(this.props) || this.props.session?.signal.aborted) return
		this.taskCreations.delete(id)
		if (this.quickDrafts.get(id) === draft) this.quickDrafts.delete(id)
		const hidden =
			this.filtered || this.focus !== null || saved.result.some((task) => !this.index.loaded.has(task.id!))
		this.informCreation(hidden, attempt.skippedLabel)
	}

	async toggle(task: Card) {
		if (!this.editable(task)) return
		const key = 'task:' + task.id
		const wasOpen = !completed(task)
		let ok
		if (task.routine?.enabled) {
			const checkIn = this.props.oncheckin
			if (!checkIn || task.routine.paused) return
			const saved = await this.run(key, () => checkIn(task))
			ok = !!saved
			if (saved) {
				this.inform(saved.result.undo ? 'checkedIn' : 'saved')
				if (saved.result.undo) {
					clearTimeout(this.timer)
					this.undoCheckIn = { task: task.id, perform: saved.result.undo }
				}
			}
		} else ok = await this.run(key, () => this.props.onupdate(task, { done: !task.done }), 'saved')
		if (
			ok &&
			wasOpen &&
			!this.closed &&
			this.props.session &&
			!this.props.session.guest &&
			this.account.sound
		)
			doneClick()
	}
	async revertCheckIn() {
		const undo = this.undoCheckIn
		if (!undo || this.mask) return
		const key = 'task:' + undo.task
		if (this.pending.has(key)) return
		this.undoCheckIn = undefined
		const restored = await this.run(key, undo.perform)
		if (!this.closed) this.inform(restored ? 'undoneCheckIn' : (this.errors.get(key) ?? 'failed'))
	}

	async move(task: Card, from: number, lane: Lane, before?: number) {
		const key = 'task:' + task.id
		const blocked = blockedMove(this.props, task, from, lane)
		if (blocked) {
			this.errors.set(key, blocked)
			return false
		}
		const column = this.columns.find((column) => column.lane.id === lane.id)
		const member = this.index.loaded.get(task.id)
		if (
			!column ||
			!member?.lanes.includes(from) ||
			(before !== undefined &&
				(!this.orderable || (before === 0 ? column.more : !column.cards.some((card) => card.id === before))))
		) {
			this.errors.set(key, 'stale')
			return false
		}
		const saved = await this.run(key, () => this.props.onmove(member.task, lane.id, before))
		if (saved) this.inform(saved.result === 'located' ? 'moveLocated' : 'moved')
		return saved !== null
	}

	async locateAfterMove(task: Card, lane: Lane) {
		await tick()
		if (!this.closed && this.index.loaded.get(task.id)?.lanes.includes(lane.id)) this.jumpTo(task.id, lane.id)
	}
}

export type Column = BoardModel['columns'][number]
