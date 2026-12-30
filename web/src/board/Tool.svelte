<script lang="ts">
	import {
		ArrowDown,
		ArrowUp,
		Check,
		Trash2,
		ChevronsDown,
		ChevronsUp,
		Columns3,
		Eye,
		EyeOff,
		List,
		Mountain,
		Search,
		X,
	} from '@lucide/svelte'
	import { tick, untrack } from 'svelte'
	import { blockedMove, dropAnchor } from './cards'
	import RuleForm from '../views/RuleForm.svelte'
	import ProjectSection from './ProjectSection.svelte'
	import { store as savePreferences } from '../settings/service'
	import { mayChangeRole, viewChanged, changeRole, roleTarget, type LaneRole } from './laneRole'
	import type { BoardModel, Layout } from './model.svelte'
	import type { Display } from './preferences'
	import type { Card, Lane } from './hierarchy'

	let { board }: { board: BoardModel } = $props()
	const tool = untrack(() => board.tool!)
	const id = 'lane' in tool ? tool.lane : undefined
	const making = tool.kind === 'lane' && id === undefined
	const creation = untrack(() => board.columnCreation)
	let t = $derived(board.t)
	let lane = $derived(board.lanes.find((item) => item.id === id))
	let column = $derived(board.columns.find((col) => col.lane.id === id))
	let key = $derived(tool.kind === 'move' ? 'task:' + tool.task : 'lane:' + (id ?? 'new'))
	let pending = $derived(board.pending.has(key) || (making && !!creation.busy))
	let error = $derived(board.errors.get(key))
	const countsPreference = 'board-counts'
	let countsPending = $derived(board.pending.has(countsPreference))
	let countsError = $derived(board.errors.get(countsPreference))
	const initial = untrack(() => lane)
	const before = untrack(() => board.props.view)
	const roles = ['default_bucket_id', 'done_bucket_id'] as const
	let choose = $state<LaneRole>()
	let allowed = $derived(mayChangeRole(board.props))
	let changed = $derived(viewChanged(board.props.view, before))
	function numbered(target?: number) {
		const index = board.lanes.findIndex((lane) => lane.id === target)
		if (index < 0) return '—'
		return String(index + 1).padStart(2, '0') + ' · ' + board.lanes[index].title
	}
	function roleLabel(role: LaneRole) {
		const clear = before[role] === id
		if (role === 'default_bucket_id')
			return zh
				? clear
					? '取消默认栏目'
					: '设为默认栏目'
				: clear
					? 'Clear default column'
					: 'Set as default column'
		return zh ? (clear ? '取消完成栏目' : '设为完成栏目') : clear ? 'Clear done column' : 'Set as done column'
	}
	function labelFor(role: LaneRole, target?: number) {
		if (target) return numbered(target)
		if (role === 'default_bucket_id') return zh ? '最左侧栏目' : 'Leftmost column'
		return zh ? '不联动完成状态' : 'No completion sync'
	}
	async function applyRole() {
		const role = choose
		if (!role || !allowed || roleBlocked || !lane || !id || board.mask) return
		const saved = await board.run(
			key,
			() =>
				changeRole(
					() =>
						!board.closed && board.tool === tool && role === choose && !board.mask ? board.props : undefined,
					before,
					role,
					id,
				),
			'saved',
		)
		if (saved) dismiss()
	}
	let confirmRemoval = $state(false)
	let zh = $derived(board.props.lang === 'zh-CN')
	let remaining = $derived(board.lanes.filter((l) => l.id !== id))
	let destination = $derived(
		remaining.find((l) => l.id === board.props.view.default_bucket_id) ?? remaining[0],
	)
	async function removeColumn() {
		const remove = board.props.ondeletebucket
		if (!remove || id === undefined || pending || stale || !destination || !confirmRemoval || !board.manual)
			return
		const target = destination.id
		const saved = await board.run(key, () => remove(id), 'saved')
		if (saved && board.tool === tool) {
			dismiss()
			board.jump = { lane: target, focus: true }
		}
	}
	const uncertainTitle = untrack(() => creation.intents.has(creation.title) ? creation.title : '')
	let name = $state(initial?.title ?? untrack(() => making ? (board.columnDraft ?? uncertainTitle) : ''))
	let reopenedTitle = $state(untrack(() => making && creation.busy === 'create' ? creation.title : ''))
	$effect(() => {
		if (!reopenedTitle || creation.busy) return
		if (!creation.title && name === reopenedTitle) name = ''
		reopenedTitle = ''
	})
	let intent = $derived(making ? creation.intents.get(name.trim()) : undefined)
	let check = $derived(intent?.check)
	let limit = $state(initial?.limit ?? 0)
	let stale = $derived(
		id !== undefined &&
			tool.kind === 'lane' &&
			(initial?.title !== lane?.title || initial?.limit !== lane?.limit || !lane),
	)
	let roleBlocked = $derived(
		stale || pending || changed || name !== (initial?.title ?? '') || limit !== (initial?.limit ?? 0),
	)
	let task = $derived(tool.kind === 'move' ? column?.cards.find((item) => item.id === tool.task) : undefined)
	let index = $derived(column?.cards.findIndex((item) => item.id === task?.id) ?? -1)
	let search = $state('')
	let showSection = $state(false)
	let options = $derived(
		board.lanes.filter(
			(item) => item.id !== id && (item.title ?? '').toLowerCase().includes(search.trim().toLowerCase()),
		),
	)
	const fields = ['showParents', 'showCovers', 'showPeople', 'showLabels'] as const
	const fieldNames = {
		showParents: 'parents',
		showCovers: 'covers',
		showPeople: 'people',
		showLabels: 'labels',
	} as const

	function dismiss() {
		if (board.tool === tool) board.tool = null
	}

	function jumpToColumn(id: number) {
		if (board.tool !== tool || board.closed || board.mask || board.props.paused) return
		if (!board.lanes.some((lane) => lane.id === id)) return
		dismiss()
		board.jump = { lane: id, focus: true }
	}
	function cancelLane() {
		if (making) board.columnDraft = ''
		dismiss()
	}
	function changeLayout(value: Layout) {
		const active = board.active?.id
		board.change({ layout: value })
		if (active !== undefined) board.jump = { lane: active }
	}
	function toggleField(field: keyof Pick<Display, (typeof fields)[number]>) {
		board.change({ [field]: !board.display[field] })
	}
	function toggleCounts(input: HTMLInputElement) {
		const desired = input.checked
		input.checked = board.account.counts
		const session = board.props.session
		if (!session || session.guest || desired === board.account.counts) return
		void board.run(
			countsPreference,
			() => savePreferences(session, { frontend_settings: { always_show_bucket_task_count: desired } }, session.signal),
		)
	}

	async function saveLane(repeat = false) {
		if (pending || stale || confirmRemoval || choose || !board.manual) return
		if (!name.trim()) {
			board.errors.set(key, 'required')
			return
		}
		if (id === undefined) {
			board.errors.delete(key)
			const submitted = name.trim()
			const result = await creation.create(
				submitted,
				() => !board.closed && board.manual && !board.props.paused ? board.props : undefined,
				repeat,
			)
			if (board.closed) return
			if (result.kind === 'saved') {
				if (board.columnDraft?.trim() === submitted) board.columnDraft = ''
				board.inform('saved')
				if (board.tool?.kind === 'lane' && board.tool.lane === undefined) {
					board.tool = null
					board.jump = { lane: result.bucket.id!, focus: true }
				}
			} else if (result.kind === 'denied' && !intent) board.errors.set(key, 'forbidden')
			else if (result.kind === 'unavailable' && !intent) board.errors.set(key, 'laneBeforeUnavailable')
			else if (result.kind === 'notWritten') board.errors.set(key, 'laneRefused')
		} else {
			const update = board.props.onupdatebucket
			const current = lane
			if (!current || !update || !Number.isSafeInteger(limit) || limit < 0) return
			const saved = await board.run(key, () => update(current, { title: name.trim(), limit }), 'saved')
			if (saved) dismiss()
		}
	}

	async function checkColumn() {
		if (!board.manual || board.props.paused || !intent) return
		board.errors.delete(key)
		await creation.check(name.trim(), board.props)
	}

	async function locateColumn(id: number) {
		const refresh = board.props.onrefreshbuckets
		if (!refresh || !board.manual || pending) return
		const result = await board.run(key, refresh)
		if (!result || board.tool !== tool) return
		if (!board.lanes.some((item) => item.id === id)) {
			board.errors.set(key, 'laneLocateUnavailable')
			return
		}
		dismiss()
		board.jump = { lane: id, focus: true }
	}

	async function move(card: Card, lane: Lane, before?: number) {
		if (pending || id === undefined || blockedMove(board.props, card, id, lane)) return
		const moved = await board.move(card, id, lane, before)
		if (!moved || board.tool !== tool) return
		dismiss()
		await tick()
		await board.locateAfterMove(card, lane)
	}

	function reorder(offset: number) {
		if (!column || !task || !board.orderable) return
		const anchor = dropAnchor(column.cards, offset, task.id, column.more)
		if (anchor === undefined) board.errors.set(key, 'unloaded')
		else if (anchor !== null) void move(task, column.lane, anchor)
	}
</script>

{#if tool.kind === 'show'}
	<div class="stack">
		<div class="ba-row switch">
			<button
				class="ba-control"
				aria-pressed={board.layout === 'rail'}
				onclick={() => changeLayout('rail')}
			>
				<Columns3 size={16} />
				{t('columns')}
			</button>
			<button
				class="ba-control"
				aria-pressed={board.layout === 'ledger'}
				onclick={() => changeLayout('ledger')}
			>
				<List size={16} />
				{t('ledger')}
			</button>
		</div>
		<label>
			<input
				type="checkbox"
				checked={board.grouped}
				onchange={() => board.change({ mode: board.grouped ? 'cards' : 'groups' })}
			/>{t('group')}
		</label>
		{#if board.groups.length}
			{const expand = $derived(board.groups.some((group) => board.collapsed.has(group)))}
			<button class="ba-control" onclick={() => board.toggleGroups(board.groups, !expand)}>
				{t(expand ? 'expandAll' : 'collapseAll')}
			</button>
		{/if}
		<label>
			<input
				type="checkbox"
				checked={board.display.density === 'compact'}
				onchange={(e) => board.change({ density: e.currentTarget.checked ? 'compact' : 'normal' })}
			/>{t('compact')}
		</label>
		{#if board.layout === 'rail'}
			{#if board.canFold && board.lanes.some((lane) => board.folded.has(lane.id))}
				<button class="ba-control" onclick={() => board.change({ collapsedLanes: [] })}>
					<Columns3 size={16} />
					{t('unfoldAll')}
				</button>
			{/if}
			<label class="width">
				{t('width')}
				<input
					type="range"
					min="280"
					max="416"
					step="4"
					value={board.display.width}
					oninput={(e) => board.change({ width: Number(e.currentTarget.value) })}
				/>
				<span>{board.display.width}px</span>
			</label>
		{/if}
		{#each fields as field}
			{#if field !== 'showCovers' || board.props.getcover}
				<label>
					<input type="checkbox" checked={board.display[field]} onchange={() => toggleField(field)} />
					{t(fieldNames[field])}
				</label>
			{/if}
		{/each}
		{#if board.props.session && !board.props.session.guest && !board.mask}
			<label>
				<input
					type="checkbox"
					checked={board.account.counts}
					aria-disabled={countsPending}
					onchange={(event) => toggleCounts(event.currentTarget)}
				/>{t('counts')}
			</label>
			{#if countsError}<p class="ba-issue" role="alert">{t(countsError)}</p>{/if}
		{/if}
		<button class="ba-control ba-solid" onclick={() => board.setMask(!board.mask)}>
			{#if board.mask}<Eye size={16} /> {t('unmask')}{:else}<EyeOff size={16} /> {t('mask')}{/if}
		</button>
	</div>
{:else if tool.kind === 'filter' && !board.mask}
	<div class="stack">
		<label class="field">
			{t('search')}<input class="ba-field" type="search" bind:value={board.filters.query} />
		</label>
		<label class="field">
			{t('status')}
			<select class="ba-field" bind:value={board.filters.status}>
				<option value="all">{t('all')}</option>
				<option value="open">{t('incomplete')}</option>
				<option value="done">{t('complete')}</option>
				<option value="overdue">{t('overdue')}</option>
			</select>
		</label>
		<label class="field">
			{t('sort')}
			<select class="ba-field" bind:value={board.filters.sort}>
				<option value="original">{t('sortManual')}</option>
				<option value="priority">{t('sortPriority')}</option>
				<option value="due">{t('sortDue')}</option>
				<option value="title">{t('sortTitle')}</option>
			</select>
		</label>
		<label><input type="checkbox" bind:checked={board.filters.mine} /> {t('mine')}</label>
		<label><input type="checkbox" bind:checked={board.filters.high} /> {t('high')}</label>
		<p>{t('scope')} {t('matching')} {board.matched}</p>
		<div class="ba-row">
			<button class="ba-control ba-solid" onclick={dismiss}>{t('confirm')}</button>
			<button class="ba-control" onclick={() => board.clearFilters()}>{t('clear')}</button>
		</div>
		{#if board.props.serverFilter}
			<h3>{zh ? '筛选全部任务' : 'Filter all tasks'}</h3>
			<RuleForm
				{zh}
				search
				rule={board.props.serverFilter.rule}
				apply={(values) => {
					board.props.serverFilter?.apply(values)
					dismiss()
				}}
			/>
		{/if}
	</div>
{:else if tool.kind === 'info' && !board.mask}
	<div class="stack">
		<h3>{board.props.project.title}</h3>
		{#if board.props.project.owner}
			<p>{t('owner')} · {board.props.project.owner.name || board.props.project.owner.username}</p>
		{/if}
		<p>{t('loaded')} · {board.index.loaded.size}</p>
		{#if board.owned}<p>
				{zh
					? '栏目仅自己可见。任务来自不同项目，完成、编辑或删除会同步回原项目。新增任务请进入对应项目。'
					: 'Only you can see these columns. Completing, editing or deleting a task changes its source project. Add new tasks in that project.'}
			</p>{:else}
			<p>{t(board.write ? 'write' : board.props.project.is_archived ? 'archived' : 'read')}</p>{/if}
		<details class="section-disclosure" bind:open={showSection}>
			<summary class="ba-control">
				<span class="section-icon"><Mountain size={16} aria-hidden="true" /></span>
				{t('sectionTitle')}
			</summary>
			{#if showSection}<ProjectSection {board} jump={jumpToColumn} />{/if}
		</details>
		{#if board.lanes.length}
			<div class="overview">
				{#each board.columns as column, i (column.lane.id)}
					<button class="ba-control lane-summary" onclick={() => jumpToColumn(column.lane.id)}>
						<b>{String(i + 1).padStart(2, '0')}</b>
						<span>{column.lane.title}</span>
						<small>{column.loaded}/{column.total}</small>
					</button>
				{/each}
			</div>
		{/if}
		{#if board.props.onfavorite}
			<button
				class="ba-control"
				aria-disabled={board.pending.has('favorite')}
				onclick={() =>
					void board.run('favorite', () => board.props.onfavorite!(!board.props.project.is_favorite))}
			>
				{t(board.props.project.is_favorite ? 'unfavorite' : 'favorite')}
			</button>
		{/if}
		{#if board.props.onview}
			{#each board.props.project.views ?? [] as view}
				<button
					class="ba-control"
					aria-pressed={view.id === board.props.view.id}
					onclick={() => {
						dismiss()
						board.props.onview?.(view)
					}}
				>
					{view.title}
				</button>
			{/each}
		{/if}
		{#if board.props.oncreatebucket && board.manual}
			<button class="ba-control" onclick={() => (board.tool = { kind: 'lane' })}>{t('newLane')}</button>
		{/if}
	</div>
{:else if tool.kind === 'lane' && board.manual}
	{#if choose && id}
		<section class="stack roles" data-confirm-role={choose}>
			<h3>{roleLabel(choose)}</h3>
			<p>{board.props.view.title}</p>
			<div><small>{zh ? '当前' : 'Current'}</small><strong>{labelFor(choose, before[choose])}</strong></div>
			<div>
				<small>{zh ? '改为' : 'New setting'}</small><strong>
					{labelFor(choose, roleTarget(before, choose, id))}
				</strong>
			</div>
			{#if choose === 'default_bucket_id'}
				<p>
					{zh
						? '新任务没有指定栏目时，会分配到此处。已有任务不会移动。'
						: 'New tasks without a specified column will go here. Existing tasks will stay in place.'}
				</p>
			{:else}
				<p>
					{zh
						? '移入完成栏的任务会标记完成。取消后不再联动。已有任务的状态不会立即改变。'
						: 'Moving a task into the done column marks it complete. Clearing the role stops this. Existing tasks keep their status.'}
				</p>
			{/if}
			<p>{zh ? '本视图的所有成员将共用这项设置。' : 'This applies to everyone using this view.'}</p>
			{#if !allowed}<p class="ba-issue" role="alert">{t('forbidden')}</p>
			{:else if (stale || changed) && !pending && !error}<p class="ba-issue" role="alert">
					{t('stale')}
				</p>{/if}
			<div class="ba-row">
				<button class="ba-control" disabled={pending} onclick={() => (choose = undefined)}>
					{t('cancel')}
				</button>
				<button class="ba-control ba-solid" disabled={roleBlocked || !allowed} onclick={applyRole}>
					{pending ? t('saving') : zh ? '确认更改' : 'Confirm change'}
				</button>
			</div>
		</section>
	{:else if confirmRemoval && destination}
		<div class="stack">
			<h3>{zh ? '删除栏目' : 'Delete column'} · {lane?.title}</h3>
			<p>
				{zh ? '该栏的全部任务将移到' : 'All tasks in this column will move to'}
				<strong>{destination.title}</strong>{zh
					? '。保留任务内容和完成状态，栏目本身将被删除。'
					: '. Tasks and completion status are preserved. The column will be removed.'}
			</p>
			{#if stale}<p class="ba-issue" role="alert">{t('stale')}</p>{/if}
			<div class="ba-row">
				<button class="ba-control" disabled={pending} onclick={() => (confirmRemoval = false)}>
					{t('cancel')}
				</button>
				<button class="ba-control remove" disabled={pending || stale} onclick={removeColumn}>
					<Trash2 size={16} />{zh ? '确认删除栏目' : 'Confirm deletion'}
				</button>
			</div>
		</div>
	{:else}
		<form
			class="stack"
			onsubmit={(event) => {
				event.preventDefault()
				void saveLane()
			}}
		>
			<label class="field">
				{t('bucketTitle')}
				<input
					class="ba-field"
					bind:value={name}
					oninput={(event) => {
						if (making) board.columnDraft = event.currentTarget.value
					}}
					readonly={pending}
					required
				/>
			</label>
			{#if id !== undefined}
				<label class="field">
					{t('limit')}
					<input
						class="ba-field"
						type="number"
						min="0"
						step="1"
						bind:value={limit}
						readonly={pending}
						required
					/>
				</label>
			{/if}
			{#if stale}<p class="ba-issue" role="alert">{t('stale')}</p>{/if}
			<div class="ba-row">
				<button class="ba-control ba-solid" aria-disabled={pending || stale || !!intent} type="submit">
					<Check size={16} />
					{pending ? t('saving') : t('save')}
				</button>
				<button class="ba-control" type="button" onclick={cancelLane}><X size={16} />{t('cancel')}</button>
			</div>
		</form>
		{#if intent}
			<section class="stack roles" aria-label={t('laneCheck')}>
				{#if check?.kind === 'checked'}
					{#if check.matches.length}
						<p role="status">{t('laneMatches')}</p>
						{#each check.matches as match (match)}
							<button class="ba-control" disabled={pending} onclick={() => locateColumn(match)}>
								{t('laneLocate')} #{match}
							</button>
						{/each}
					{:else}
						<p role="status">{t('laneNoMatch')}</p>
					{/if}
				{:else if check?.kind === 'denied'}
					<p class="ba-issue" role="alert">{t('forbidden')}</p>
				{:else if check?.kind === 'unavailable'}
					<p class="ba-issue" role="alert">{t('laneCheckUnavailable')}</p>
				{:else}
					<p class="ba-issue" role="alert">{t('uncertain')}</p>
				{/if}
				<div class="ba-row">
					<button class="ba-control" disabled={pending} onclick={checkColumn}>
						{creation.busy === 'check' ? t('loading') : t('laneCheck')}
					</button>
					{#if check?.kind === 'checked'}
						<button class="ba-control" disabled={pending} onclick={() => saveLane(true)}>
							{t('laneRepeat')}
						</button>
					{/if}
				</div>
			</section>
		{/if}
		{#if lane && allowed}
			<section class="stack roles">
				<h3>{zh ? '栏目用途' : 'Column roles'}</h3>
				{#each roles as role}
					<button
						data-role={role}
						class="ba-control"
						disabled={roleBlocked}
						onclick={() => (choose = role)}
					>
						{roleLabel(role)}
					</button>
				{/each}
				{#if changed}<p class="ba-issue" role="alert">{t('stale')}</p>
				{:else if roleBlocked && !pending && !stale}<p>
						{zh ? '请先保存名称或容量修改。' : 'Save your name or capacity changes first.'}
					</p>{/if}
			</section>
		{/if}
		{#if board.props.ondeletebucket && lane && destination}
			<button class="ba-control remove" disabled={pending || stale} onclick={() => (confirmRemoval = true)}>
				<Trash2 size={16} />{zh ? '删除栏目' : 'Delete column'}
			</button>
		{/if}
	{/if}
{:else if tool.kind === 'move' && task && board.manual && lane && column}
	{const card = $derived(task)}
	<div class="stack">
		<h3>{card.title}</h3>
		{#if board.owned}<p>
				{zh ? '所属项目' : 'Source project'} · {board.props.scope?.sources.get(card.project_id!)?.title}
			</p>
			<p>
				{zh
					? '移动只改变这个筛选中的位置。移入完成栏将同时完成原任务，任务可能不再符合筛选条件。'
					: 'Moving a card changes its position in this filter. Moving it to Done also completes the original task and may remove it from this filter.'}
			</p>{/if}
		{#if board.orderable}
			<div class="ba-row reorder">
				<button
					class="ba-control"
					title={t('top')}
					aria-label={t('top')}
					aria-disabled={pending || index === 0}
					onclick={() => reorder(0)}
				>
					<ChevronsUp size={18} />
				</button>
				<button
					class="ba-control"
					aria-disabled={pending || index === 0}
					onclick={() => reorder(index - 1)}
				>
					<ArrowUp size={16} />
					{t('up')}
				</button>
				<button
					class="ba-control"
					aria-disabled={pending || index >= column.cards.length - 1}
					onclick={() => reorder(index + 2)}
				>
					<ArrowDown size={16} />
					{t('down')}
				</button>
				<button
					class="ba-control"
					title={t('bottom')}
					aria-label={t('bottom')}
					aria-disabled={pending || column.more || index >= column.cards.length - 1}
					onclick={() => reorder(column?.cards.length ?? 0)}
				>
					<ChevronsDown size={18} />
				</button>
			</div>
			{#if column.more}<p>{t('unloaded')}</p>{/if}
		{:else}
			<p>{t('manual')}</p>
		{/if}
		<label class="field">
			{t('destination')}
			<div class="ba-row">
				<Search size={16} />
				<input class="ba-field" type="search" placeholder={t('moveSearch')} bind:value={search} />
			</div>
		</label>
		{#each options as target (target.id)}
			{const blocked = $derived(blockedMove(board.props, card, tool.lane, target))}
			<button
				class="ba-control destination"
				data-destination={target.id}
				aria-disabled={pending || Boolean(blocked)}
				onclick={() => move(card, target)}
			>
				<span>{target.title}</span>
				{#if blocked}<small>{t(blocked)}</small>
				{:else if target.id === board.props.view.done_bucket_id}<small>{t('doneLane')}</small>{/if}
			</button>
		{:else}
			<p>{t('noLane')}</p>
		{/each}
	</div>
{:else}
	<p class="ba-issue">{t('forbidden')}</p>
{/if}
{#if error}
	<p class="ba-issue" role="alert">{t(error)}</p>
{/if}

<style>
	.roles {
		border-top: 1px solid var(--line);
		margin-block-start: 12px;
		padding-top: 12px;
		overflow-wrap: anywhere;
	}
	.roles h3,
	.roles p {
		margin: 0;
	}
	.roles h3 {
		font-size: 1rem;
	}
	.roles small {
		display: block;
		color: var(--muted);
	}
	.roles button {
		white-space: normal;
	}
	.remove {
		margin-top: 8px;
		color: var(--error);
		white-space: normal;
	}
	.stack {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 0.625rem;
	}
	label {
		display: flex;
		align-items: center;
		gap: 0.65rem;
		min-height: 36px;
		font-size: 0.9375rem;
	}
	label.field {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 0.25rem;
	}
	label .ba-row {
		flex-wrap: nowrap;
	}
	input[type='checkbox'] {
		width: 18px;
		height: 18px;
		accent-color: var(--blue);
	}
	input[type='range'] {
		flex: 1;
		min-width: 0;
		accent-color: var(--blue);
	}
	h3 {
		font-size: 1.125rem;
		margin: 0;
	}
	p {
		margin: 0;
		color: var(--muted);
		font-size: 0.875rem;
		line-height: 1.55;
	}
	.section-disclosure summary {
		display: list-item;
		list-style-position: inside;
		padding: 0.6rem 0.5rem;
		line-height: 1.4;
		white-space: normal;
	}
	.section-icon {
		display: inline-block;
		margin-inline: 0.25rem 0.35rem;
	}
	.overview {
		border-block: 1px solid var(--line);
	}
	.lane-summary {
		display: flex;
		gap: 0.75rem;
		width: 100%;
		text-align: start;
	}
	.lane-summary span {
		flex: 1;
	}
	.lane-summary :is(b, small) {
		font-family: var(--ba-mono);
	}
	.lane-summary small {
		color: var(--muted);
	}
	.switch button {
		flex: 1;
	}
	.switch button[aria-pressed='true'] {
		color: #14171b;
		background: var(--accent);
	}
	.reorder {
		justify-content: space-between;
		gap: 2px;
	}
	.reorder button {
		padding: 0.25rem;
	}
	.destination {
		justify-content: space-between;
		text-align: start;
		border-bottom: 1px solid var(--line);
	}
	.destination small {
		max-width: 50%;
	}
	@media (pointer: coarse), (max-width: 640px) {
		label,
		.section-disclosure summary {
			min-height: 44px;
		}
	}
</style>
