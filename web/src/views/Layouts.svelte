<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onDestroy, untrack, tick } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import {
		ChevronLeft,
		ArrowUp,
		ArrowDown,
		Plus,
		Trash2,
		ArrowUpRight,
		Check,
		ChartGantt,
		Table2,
		Kanban,
		ListChecks,
		GripVertical,
	} from '@lucide/svelte'
	import * as api from '@sdk/sdk.gen'
	import type { Project, ProjectView } from '@sdk/types.gen'
	import type { Lang } from '../board/types'
	import { Failure, type Session } from '../core/session'
	import { projectURL, type Navigation } from '../core/navigation.svelte'
	import { initialize, kinds, persist, columns, movedPosition, layoutValues } from './layouts'
	import { labelFor } from './labels'
	import Modal from '../drive/Modal.svelte'
	let {
		nav,
		project,
		lang,
		session,
		masked = $bindable(false),
	}: { nav: Navigation; project: Project; lang: Lang; session: Session; masked?: boolean } = $props()
	const icons = { kanban: Kanban, list: ListChecks, table: Table2, gantt: ChartGantt }
	let zh = $derived(lang === 'zh-CN')
	let pid = $derived(project.id!)
	let privateFilter = $derived(pid < -1)
	let views = $derived(project.views ?? [])
	let accessUnconfirmed = $state(false)
	let hasWriteAccess = $derived(
		project.max_permission === 2 &&
			!project.is_archived &&
			(!privateFilter || ownsProjectFilter(session, project)),
	)
	let can = $derived(hasWriteAccess && !accessUnconfirmed)
	let preferred = $derived(Number(nav.url.searchParams.get('view')))
	let returnView = $derived(privateFilter && views.some((view) => view.id === preferred) ? preferred : null)
	let back = $derived(
		returnView
			? '/projects/' + pid + '/' + returnView
			: projectURL(project, privateFilter ? session.user.settings : undefined),
	)
	let selected = $state.raw<ProjectView>(
		untrack(() => views.find((v) => v.id === preferred) ?? views[0] ?? {}),
	)
	let last = $derived(views.at(-1)?.position ?? 0)
	let form = $state(untrack(() => initialize(selected, last)))
	let snapshot = $state(untrack(() => JSON.stringify(form)))
	let dirty = $derived(snapshot !== JSON.stringify(form))
	let saving = $state(false),
		needsReload = $state(false),
		recoveringEdit = $state(false),
		confirm = $state(false),
		message = $state(''),
		error = $state('')
	let selectedIndex = $derived(views.findIndex((v) => v.id === selected.id))
	let stale = $derived(
		!!selected.id && (selectedIndex < 0 || views[selectedIndex].updated !== selected.updated),
	)
	let ready = $derived(can && !masked && !saving && !needsReload)
	let canSave = $derived(
		ready &&
			!stale &&
			(!selected.id || dirty) &&
			!!form.title.trim() &&
			Number.isFinite(form.position) &&
			(form.view_kind !== 'kanban' ||
				form.mode === 'manual' ||
				(!!form.columns.length && form.columns.every((c) => !!c.title.trim()))),
	)
	let manual = $derived(selected.view_kind === 'kanban' && selected.bucket_configuration_mode === 'manual')
	const lanes = createQuery(() => columns(session, pid, manual ? selected.id : undefined))
	let contents = $state<HTMLFormElement>()
	let retryButton = $state<HTMLButtonElement>()
	let moving = $state.raw<{ view: ProjectView; index: number; order: ProjectView[] }>()
	let insertion = $state<{ row: number; side: 'before' | 'after' }>()
	const lifetime = new AbortController()
	onDestroy(() => lifetime.abort())
	function leave(unload = false) {
		return (
			!saving &&
			(!dirty || (!unload && window.confirm(zh ? '放弃尚未保存的视图修改？' : 'Discard unsaved view edits?')))
		)
	}
	$effect(() => nav.guard(leave))
	function load(view: ProjectView) {
		selected = view
		form = initialize(view, last)
		snapshot = JSON.stringify(form)
		error = message = ''
		confirm = false
		recoveringEdit = false
	}
	$effect(() => {
		if (!hasWriteAccess) untrack(() => load({}))
	})
	function choose(view: ProjectView) {
		if (!ready || !leave()) return
		load(view)
		if (matchMedia('(max-width: 720px)').matches)
			void tick().then(() => contents?.scrollIntoView({ block: 'start' }))
	}
	async function refresh() {
		session.check()
		await Promise.all(
			[['projects'], ['views', pid], ['board', pid], ['columns', pid]].map((queryKey) =>
				session.cache.invalidateQueries({ queryKey }, { throwOnError: true }),
			),
		)
		session.check()
		await tick()
	}
	function current(owner: Session, projectId: number) {
		return owner === session && !owner.signal.aborted && !lifetime.signal.aborted && pid === projectId
	}
	function ownsProjectFilter(owner: Session, source: Project) {
		return !owner.guest && !!owner.user.id && source.owner?.id === owner.user.id
	}
	async function readProject(owner: Session, projectId: number) {
		const key = ['projects']
		const before = owner.cache.getQueryData<Project[]>(key)
		let fresh: Project | undefined
		try {
			const { data } = await api.projectsRead({
				client: owner.client,
				path: { id: projectId },
				signal: AbortSignal.any([owner.signal, lifetime.signal]),
				cache: 'no-store',
			})
			if (data.id !== projectId || ![0, 1, 2].includes(data.max_permission ?? -1))
				throw new Error('Invalid project read')
			if (projectId < -1 && !ownsProjectFilter(owner, data)) throw new Failure(403)
			fresh = data
		} catch (error) {
			if (!(error instanceof Failure) || (error.status !== 403 && error.status !== 404)) throw error
		}
		if (!current(owner, projectId)) return
		if (!fresh || fresh.max_permission !== 2 || fresh.is_archived) {
			accessUnconfirmed = true
			load({})
		}
		await owner.cache.cancelQueries({ queryKey: key, exact: true })
		if (!current(owner, projectId)) return
		// A catalogue update received during this read can contain newer permissions or views.
		if (fresh && owner.cache.getQueryData<Project[]>(key) !== before)
			throw new Error('Project catalogue changed during read')
		owner.cache.setQueryData<Project[]>(key, (items) => {
			if (!fresh) return items?.filter((item) => item.id !== projectId)
			const { views, max_permission, is_archived } = fresh
			return items?.map((item) =>
				item.id === projectId ? { ...item, views, max_permission, is_archived } : item,
			)
		})
		for (const scope of ['views', 'board', 'columns']) {
			const queryKey = [scope, projectId]
			if (fresh) void owner.cache.invalidateQueries({ queryKey, refetchType: 'none' }).catch(() => undefined)
			else owner.cache.removeQueries({ queryKey })
		}
		return fresh
	}
	async function revealRecovery(owner: Session, projectId: number) {
		await tick()
		if (!current(owner, projectId) || !needsReload || !error) return
		retryButton?.focus({ preventScroll: true })
		retryButton?.closest('p')?.scrollIntoView({ block: 'nearest' })
	}
	async function save(removing = false, ordering?: { view: ProjectView; position: number }) {
		if (
			!ready ||
			(!ordering && (stale || (!removing && !canSave) || (removing && (!selected.id || !confirm))))
		)
			return
		const owner = session
		const projectId = pid
		saving = true
		message = error = ''
		let known = false
		try {
			const id = selected.id
			if (ordering) {
				const { view, position } = ordering
				const data = await persist(session, pid, view, { ...initialize(view), position })
				known = true
				session.check()
				if (id === view.id) load(data)
				await refresh()
				message = zh ? '已调整视图顺序。' : 'View order updated.'
			} else if (removing) {
				await api.projectViewsDelete({
					client: session.client,
					signal: session.signal,
					path: { project: pid, view: id! },
				})
				known = true
				session.check()
				confirm = false
				const next = views.find((v) => v.id !== id)
				load(next ?? {})
				await refresh()
				message = zh ? '已删除视图，项目任务保留。' : 'View removed. Project tasks are intact.'
			} else {
				const data = await persist(session, pid, selected, form)
				known = true
				session.check()
				load(data)
				await refresh()
				message = zh ? '已保存视图' : 'View saved'
			}
		} catch (e) {
			if (!current(owner, projectId)) return
			const status = e instanceof Failure ? e.status : undefined
			if (!known && (status === 403 || status === 404)) {
				accessUnconfirmed = true
				load({})
				needsReload = true
				error = zh ? '无法访问此视图。' : 'This view is no longer accessible.'
				try {
					const fresh = await readProject(owner, projectId)
					if (current(owner, projectId) && fresh && (fresh.max_permission !== 2 || fresh.is_archived)) {
						accessUnconfirmed = false
						needsReload = false
					}
				} catch {
					// Keep the editor and cached view names hidden until access is confirmed.
				}
				return
			}
			needsReload = known || status !== 422
			recoveringEdit = needsReload && !known && !ordering && !removing && !!selected.id && status !== 409
			error = known
				? zh
					? '改动已保存，暂时无法刷新视图。重新读取后可继续。'
					: 'Change saved. Could not refresh the views. Reload before continuing.'
				: status === 409
					? zh
						? '其他成员已修改视图，请重新读取。'
						: 'View changed. Reload first.'
					: status === 422
						? zh
							? '请检查视图名称和筛选表达式。'
							: 'Check the name and filters.'
						: zh
							? '未能确认保存结果，请重新读取后再操作。'
							: 'Could not confirm the change. Reload before retrying.'
			confirm = false
		} finally {
			saving = false
			if (needsReload && error) void revealRecovery(owner, projectId)
		}
	}
	function move(view: ProjectView, index: number, offset: -1 | 1) {
		if (!ready || dirty) return
		const position = movedPosition(views, index, offset)
		if (position !== undefined) void save(false, { view, position })
	}
	function startDrag(event: DragEvent, view: ProjectView, index: number) {
		if (!ready || dirty || !event.dataTransfer) {
			event.preventDefault()
			return
		}
		moving = { view, index, order: views }
		event.dataTransfer.effectAllowed = 'move'
		event.dataTransfer.setData('application/x-astering-view', String(view.id))
		const row = (event.currentTarget as HTMLElement).parentElement
		if (row) {
			const bounds = row.getBoundingClientRect()
			event.dataTransfer.setDragImage(row, event.clientX - bounds.left, event.clientY - bounds.top)
		}
	}
	function endDrag() {
		moving = insertion = undefined
	}
	function destination(event: DragEvent, row: number) {
		if (!moving || !ready || dirty || moving.order !== views) return
		const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect()
		const after = event.clientY >= bounds.top + bounds.height / 2
		const gap = row + Number(after)
		const target = gap > moving.index ? gap - 1 : gap
		const position = movedPosition(views, moving.index, target - moving.index)
		if (position !== undefined) return { position, view: moving.view, after }
	}
	function dragOver(event: DragEvent, row: number) {
		const next = destination(event, row)
		if (!next) {
			insertion = undefined
			return
		}
		event.preventDefault()
		if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
		const side = next.after ? 'after' : 'before'
		if (insertion?.row !== row || insertion.side !== side) insertion = { row, side }
	}
	function dropView(event: DragEvent, row: number) {
		const next = destination(event, row)
		endDrag()
		if (!next) return
		event.preventDefault()
		void save(false, { view: next.view, position: next.position })
	}
	function leaveViewList(event: DragEvent) {
		if (!(
			event.relatedTarget instanceof Node &&
			(event.currentTarget as HTMLElement).contains(event.relatedTarget)
		))
			insertion = undefined
	}
	function swap(i: number, j: number) {
		const row = form.columns.splice(i, 1)[0]
		form.columns.splice(j, 0, row)
	}
	async function reload() {
		if (saving || (!recoveringEdit && !leave())) return
		const owner = session
		const projectId = pid
		saving = true
		try {
			const latest = await readProject(owner, projectId)
			if (!current(owner, projectId) || !latest) return
			const verifiedViews = latest.views ?? []
			if (latest.max_permission !== 2 || latest.is_archived) {
				accessUnconfirmed = needsReload = false
				return
			}
			const fresh = verifiedViews.find((v) => v.id === selected.id)
			if (recoveringEdit && fresh) {
				const actual = layoutValues(initialize(fresh), fresh)
				const attempted = layoutValues(form, selected)
				const prior = layoutValues(initialize(selected), selected)
				if (actual === attempted) {
					load(fresh)
					message = zh ? '已确认视图保存成功。' : 'Confirmed that the view was saved.'
				} else if (actual === prior && fresh.updated === selected.updated) {
					error = ''
					message = zh ? '已读取当前视图。可以重试保存。' : 'View reloaded. You can retry saving.'
				} else {
					recoveringEdit = false
					error = zh
						? '其他成员已修改视图。重新读取会放弃此处未保存的编辑。'
						: 'The view changed. Reloading will discard your unsaved edits.'
					return
				}
			} else if (recoveringEdit) {
				load(verifiedViews[0] ?? {})
				message = zh ? '该视图已被移除。' : 'The view was removed.'
			} else load(fresh ?? verifiedViews[0] ?? {})
			recoveringEdit = false
			accessUnconfirmed = false
			needsReload = false
		} catch {
			if (!current(owner, projectId)) return
			needsReload = true
			error = zh
				? '未能重新读取视图。请检查连接并重试。'
				: 'Could not reload the views. Check the connection and try again.'
		} finally {
			saving = false
			if (needsReload && error) void revealRecovery(owner, projectId)
		}
	}
</script>

{#snippet recovery(notice: string)}
	<p role="alert" class="issue">
		<span>{notice}</span>
		<button type="button" class="action" bind:this={retryButton} disabled={saving} onclick={reload}>
			{zh ? '重新读取' : 'Reload'}
		</button>
	</p>
{/snippet}

{#snippet editor()}
	<section class="settings">
		<div class="page">
			<header>
				<button class="action" onclick={() => nav.go(back)}>
					<ChevronLeft size={17} />{privateFilter
						? zh
							? '返回筛选'
							: 'Back to filter'
						: zh
							? '返回项目'
							: 'Project'}
				</button>
				{#if !accessUnconfirmed}<span>{project.title}</span>{/if}
			</header>
			<h1>
				{localize('project.views.header', zh ? '管理视图' : 'Manage views')}
				{#if !accessUnconfirmed}<small>{String(views.length).padStart(2, '0')}</small>{/if}
			</h1>
			{#if accessUnconfirmed}
				{@render recovery(error)}
			{:else if !can}
				<p>
					{zh
						? '只有项目管理员可以编辑未归档项目的视图。'
						: 'Only project admins can edit views of active projects.'}
				</p>
			{/if}
			<div class="spread">
				<aside
					aria-label={localize('menu.views', zh ? '项目视图' : 'Project views')}
					ondragover={(event) => {
						if (event.target === event.currentTarget) insertion = undefined
					}}
					ondragleave={leaveViewList}
				>
					{#each accessUnconfirmed ? [] : views as v, i (v.id)}
						{const Icon = $derived(icons[v.view_kind ?? 'list'])}
						{const title = $derived(labelFor(v, lang))}
						{#if can}
							<div
								class="view-row"
								role="group"
								data-view-id={v.id}
								data-insert={insertion?.row === i ? insertion.side : undefined}
								ondragover={(event) => dragOver(event, i)}
								ondrop={(event) => dropView(event, i)}
							>
								<span
									class="view-grip"
									aria-hidden="true"
									title={zh ? '拖动以调整顺序' : 'Drag to reorder'}
									draggable={ready && !dirty}
									ondragstart={(event) => startDrag(event, v, i)}
									ondragend={endDrag}
								>
									<GripVertical size={17} />
								</span>
								<button
									class="entry"
									aria-pressed={selected.id === v.id}
									disabled={!ready}
									onclick={() => choose(v)}
								>
									<Icon size={18} /><span>{title}</span>
								</button>
								<button
									class="action move"
									aria-label={zh ? '上移 ' + title : 'Move ' + title + ' up'}
									aria-disabled={!ready || dirty || movedPosition(views, i, -1) === undefined}
									onclick={() => move(v, i, -1)}
								>
									<ArrowUp size={16} />
								</button>
								<button
									class="action move"
									aria-label={zh ? '下移 ' + title : 'Move ' + title + ' down'}
									aria-disabled={!ready || dirty || movedPosition(views, i, 1) === undefined}
									onclick={() => move(v, i, 1)}
								>
									<ArrowDown size={16} />
								</button>
							</div>
						{:else}
							<a class="entry" href={'/projects/' + pid + '/' + v.id} data-view-id={v.id}>
								<Icon size={18} /><span>{title}</span>
							</a>
						{/if}
					{/each}
					{#if can}
						<button class="action primary" disabled={!ready} onclick={() => choose({})}>
							<Plus size={18} />{localize('project.views.create', zh ? '新建视图' : 'New view')}
						</button>
					{/if}
				</aside>
				{#if can}
					<form
						bind:this={contents}
						onsubmit={(e) => {
							e.preventDefault()
							void save()
						}}
					>
						<div class="head">
							<strong>
								{selected.id
									? localize('project.views.header', zh ? '视图设置' : 'View settings')
									: localize('project.views.create', zh ? '新建视图' : 'New view')}
							</strong>
							{#if selected.id}<button
									type="button"
									class="action"
									onclick={() => nav.go('/projects/' + pid + '/' + selected.id)}
								>
									{zh ? '打开视图' : 'Open view'}<ArrowUpRight size={16} />
								</button>{/if}
						</div>
						<fieldset disabled={saving || needsReload}>
							<label>
								{localize('project.views.title', zh ? '视图名称' : 'View name')}
								<input bind:value={form.title} required maxlength="250" />
							</label>
							<div class="modes">
								{#each kinds as k}
									{const Icon = $derived(icons[k])}
									<button
										type="button"
										class="action"
										aria-pressed={form.view_kind === k}
										onclick={() => (form.view_kind = k)}
									>
										<Icon size={17} />{labelFor(
											{ view_kind: k, title: k[0].toUpperCase() + k.slice(1) },
											lang,
										)}
									</button>
								{/each}
							</div>
							{#if form.view_kind === 'kanban'}
								<label>
									{localize('project.views.bucketConfigMode', zh ? '分栏方式' : 'Column layout')}
									<select bind:value={form.mode}>
										<option value="manual">
											{localize('project.views.bucketConfigManual', zh ? '手动拖放' : 'Manual drag and drop')}
										</option>
										<option value="filter">{zh ? '按规则自动分栏' : 'Automatic by filter'}</option>
									</select>
								</label>
								{#if form.mode === 'filter'}
									<p>
										{zh
											? '一张任务卡可以出现在多个匹配的栏目里。修改任务后自动更新，不能直接拖动换栏。'
											: 'Tasks appear in every matching column. Edit tasks to change their placement. Dragging is disabled.'}
									</p>
									{#each form.columns as col, i}
										<div class="rule">
											<div class="row">
												<small>{String(i + 1).padStart(2, '0')}</small>
												<input
													placeholder={zh ? '栏目名称' : 'Column name'}
													aria-label={(zh ? '栏目名称 ' : 'Column name ') + (i + 1)}
													maxlength="250"
													required
													bind:value={col.title}
												/>
												<button
													class="icon-key"
													type="button"
													disabled={!i}
													aria-label={zh ? '上移' : 'Move up'}
													onclick={() => swap(i, i - 1)}
												>
													<ArrowUp size={16} />
												</button>
												<button
													class="icon-key"
													type="button"
													disabled={i + 1 === form.columns.length}
													aria-label={zh ? '下移' : 'Move down'}
													onclick={() => swap(i, i + 1)}
												>
													<ArrowDown size={16} />
												</button>
												<button
													class="icon-key remove"
													type="button"
													aria-label={zh ? '移除规则' : 'Remove rule'}
													onclick={() => form.columns.splice(i, 1)}
												>
													<Trash2 size={16} />
												</button>
											</div>
											<input
												aria-label={(zh ? '分栏条件 ' : 'Filter ') + (i + 1)}
												bind:value={col.filter.filter}
												placeholder="done = false"
											/>
											<label class="toggle">
												<input type="checkbox" bind:checked={col.filter.filter_include_nulls} />
												{localize(
													'filters.attributes.includeNulls',
													zh ? '包含筛选字段为空的任务' : 'Include tasks with missing values',
												)}
											</label>
										</div>
									{/each}
									<button
										type="button"
										class="action add"
										disabled={form.columns.length >= 50}
										onclick={() =>
											form.columns.push({ title: '', filter: { filter: '', filter_include_nulls: false } })}
									>
										<Plus size={16} />{zh ? '添加栏目规则' : 'Add column rule'}
									</button>
								{:else if manual}
									{#if lanes.isError}<button type="button" class="action" onclick={() => lanes.refetch()}>
											{zh ? '重新读取栏目' : 'Reload columns'}
										</button>
									{:else if lanes.data}
										<div class="pair">
											<label>
												{localize('project.kanban.defaultBucket', zh ? '默认栏目' : 'Default column')}
												<select bind:value={form.defaultId}>
													<option value={0}>{zh ? '最左侧栏目' : 'Leftmost'}</option>
													{#each lanes.data as lane}<option value={lane.id}>{lane.title}</option>{/each}
												</select>
											</label>
											<label>
												{localize('project.kanban.doneBucket', zh ? '完成栏目' : 'Done column')}
												<select bind:value={form.doneId}>
													<option value={0}>{zh ? '不联动完成状态' : 'No completion sync'}</option>
													{#each lanes.data as lane}<option value={lane.id}>{lane.title}</option>{/each}
												</select>
											</label>
										</div>
										<p>
											{zh
												? '拖到完成栏会完成任务。未指定栏目的新任务放入默认栏。'
												: 'Moving to the done column completes tasks. New tasks go to the default column.'}
										</p>
									{/if}
								{:else}
									<p>
										{zh
											? '首次创建手动看板时会准备待办、进行中和完成三栏。'
											: 'A new manual board starts with To-Do, Doing and Done.'}
									</p>
								{/if}
							{/if}
							<label>
								{zh ? '搜索任务文字' : 'Search task text'}<input bind:value={form.search} />
							</label>
							<label>
								{localize('project.views.filter', zh ? '视图筛选条件' : 'View filter')}<textarea
									bind:value={form.filter}
									placeholder="priority >= 3"
									maxlength="16384"
									rows="3"></textarea>
							</label>
							<p>
								{zh
									? '文字搜索和筛选可以一起使用。用 && 和 || 组合筛选条件。排序数值小的视图排在前面。'
									: 'Search text and filters can be used together. Combine rules using && and ||. Lower position numbers appear first.'}
							</p>
							<div class="pair">
								<label>
									{zh ? '排序位置' : 'Position'}<input
										type="number"
										step="any"
										required
										bind:value={form.position}
									/>
								</label>
								<label class="toggle">
									<input type="checkbox" bind:checked={form.include} />
									{localize(
										'filters.attributes.includeNulls',
										zh ? '包含筛选字段为空的任务' : 'Include tasks with missing values',
									)}
								</label>
							</div>
						</fieldset>
						{#if stale || error}{@render recovery(error || (zh ? '视图已发生变化。' : 'View changed.'))}{/if}
						{#if message}<p role="status">{message}</p>{/if}
						<footer class={{ stationary: stale || !!error }}>
							{#if selected.id}<button
									class="action remove"
									type="button"
									disabled={stale || !ready}
									onclick={() => (confirm = true)}
								>
									<Trash2 size={16} />{localize('project.views.delete', zh ? '删除视图' : 'Delete view')}
								</button>{/if}
							<button class="action solid" type="submit" disabled={!canSave}>
								<Check size={17} />{saving
									? localize('misc.saving', zh ? '保存中…' : 'Saving…')
									: localize('misc.save', zh ? '保存视图' : 'Save view')}
							</button>
						</footer>
					</form>
				{/if}
			</div>
		</div>
	</section>
{/snippet}
{#if masked}
	<section class="settings">
		<div class="page">
			<h1>{localize('project.views.header', zh ? '管理视图' : 'Manage views')}</h1>
			<button class="action" onclick={() => (masked = false)}>
				{zh ? '退出脱敏' : 'Exit privacy mode'}
			</button>
		</div>
	</section>
{:else}
	{@render editor()}
{/if}
{#if confirm && !masked}
	<Modal
		{lang}
		title={localize('project.views.delete', zh ? '删除视图' : 'Delete view')}
		kicker={selected.title ?? ''}
		locked={saving}
		close={() => (confirm = false)}
	>
		<p>
			{zh
				? '此视图的栏目和卡片排序将被删除。任务及其他视图会保留。'
				: 'This removes columns and card order for this view. Tasks and other views are kept.'}
		</p>
		{#snippet footer()}
			<button class="action" disabled={saving} onclick={() => (confirm = false)}>
				{localize('misc.cancel', zh ? '取消' : 'Cancel')}
			</button>
			<button class="action solid" disabled={!ready || stale} onclick={() => save(true)}>
				{localize('project.views.delete', zh ? '确认删除视图' : 'Delete permanently')}
			</button>
		{/snippet}
	</Modal>
{/if}

<style>
	.settings {
		overflow: auto;
		overscroll-behavior: contain;
		flex: 1;
		container-type: inline-size;
	}
	.page {
		max-width: 1060px;
		margin: auto;
		padding: clamp(12px, 3vw, 34px);
		overflow-wrap: anywhere;
	}
	header,
	.head,
	.row,
	footer,
	.entry,
	.modes,
	.toggle {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	header {
		color: var(--muted);
		font-size: 0.875rem;
	}
	header button {
		flex: none;
	}
	h1 {
		font: 800 clamp(1.45rem, 4cqw, 2rem)/1.2 var(--display);
		margin: 16px 0;
	}
	small {
		flex-shrink: 0;
		white-space: nowrap;
		font: 500 0.75rem var(--mono);
		color: var(--muted);
	}
	.spread {
		display: grid;
		grid-template-columns: minmax(180px, 30%) minmax(0, 1fr);
		gap: clamp(12px, 2vw, 24px);
	}
	aside,
	form {
		align-self: start;
		min-width: 0;
		background: var(--surface);
		border-top: 4px solid var(--ink);
		padding: 14px;
	}
	aside {
		display: grid;
		gap: 6px;
		grid-template-columns: minmax(0, 1fr);
	}
	.entry {
		padding: 10px 8px;
		text-align: start;
		font-size: 0.925rem;
		border-left: 4px solid transparent;
	}
	.view-row {
		position: relative;
		display: grid;
		grid-template-columns: minmax(0, 1fr) repeat(2, 44px);
	}
	.view-row[data-insert]::after {
		content: '';
		position: absolute;
		z-index: 1;
		inset-inline: 0;
		inset-block-start: 0;
		border-block-start: 2px solid var(--blue);
		pointer-events: none;
	}
	.view-row[data-insert='after']::after {
		inset-block-start: auto;
		inset-block-end: 0;
	}
	.view-grip {
		display: none;
		color: var(--muted);
	}
	.view-grip[draggable='true'] {
		cursor: grab;
	}
	.view-grip[draggable='true']:active {
		cursor: grabbing;
	}
	@media (pointer: fine) {
		.view-row {
			grid-template-columns: 24px minmax(0, 1fr) repeat(2, 44px);
		}
		.view-grip {
			display: grid;
			place-items: center;
		}
	}
	.view-row .entry :global(svg) {
		flex: none;
	}
	.move {
		padding: 0;
		min-block-size: 44px;
	}
	.move[aria-disabled='true'] {
		opacity: 0.45;
	}
	.entry[aria-pressed='true'] {
		background: var(--dim);
		border-color: var(--blue);
	}
	.head,
	footer {
		justify-content: space-between;
		flex-wrap: wrap;
	}
	.head {
		padding-bottom: 12px;
		border-bottom: 1px solid var(--line);
	}
	.head strong {
		font-size: 1.12rem;
	}
	fieldset {
		display: grid;
		gap: 14px;
		border: none;
		padding: 14px 0;
		margin: 0;
		min-width: 0;
		grid-template-columns: minmax(0, 1fr);
	}
	label,
	.rule {
		display: grid;
		gap: 6px;
		min-width: 0;
		font-size: 0.9rem;
		font-weight: 600;
	}
	input,
	select,
	textarea {
		min-width: 0;
		width: 100%;
		background: var(--paper);
		border: 1px solid var(--line);
		padding: 8px;
		color: inherit;
		font-size: 1rem;
	}
	textarea {
		resize: vertical;
		overflow-wrap: anywhere;
		font-family: var(--mono);
		font-weight: 400;
	}
	.toggle {
		align-self: end;
		min-height: 44px;
	}
	.toggle input {
		width: 18px;
		height: 18px;
		flex: none;
	}
	.modes {
		flex-wrap: wrap;
	}
	.modes button {
		flex: 1 0 auto;
		background: var(--paper);
	}
	.modes button[aria-pressed='true'] {
		background: var(--ink);
		color: var(--surface);
	}
	.pair {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 10px;
	}
	.rule {
		border-left: 3px solid var(--blue);
		padding-inline-start: 8px;
	}
	.row {
		gap: 3px;
	}
	.add {
		justify-self: start;
	}
	p {
		font-size: 0.875rem;
		line-height: 1.5;
		margin: 0;
		color: var(--muted);
	}
	p.issue,
	.remove {
		color: var(--error);
	}
	.issue {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px;
	}
	.issue span {
		flex: 1 1 12rem;
		min-width: 0;
	}
	.issue button {
		min-height: 44px;
	}
	p[role='status'] {
		color: var(--success);
	}
	footer {
		position: sticky;
		bottom: 0;
		background: var(--surface);
		padding-top: 10px;
		border-top: 1px solid var(--line);
	}
	footer button:last-child {
		margin-left: auto;
	}
	footer.stationary {
		position: static;
	}
	@media (max-height: 500px) {
		footer {
			position: static;
		}
	}
	@container (max-width:720px) {
		.spread,
		.pair {
			grid-template-columns: minmax(0, 1fr);
		}
		aside {
			max-height: 13rem;
			overflow: auto;
		}
		form,
		aside {
			padding: 10px;
		}
		footer {
			position: static;
		}
		.entry {
			min-height: 44px;
		}
		.modes {
			display: grid;
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
</style>
