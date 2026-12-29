<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { openView } from '../core/viewLoader'
	import { onMount, untrack } from 'svelte'
	import { ArrowLeft, Plus, Trash2, ArrowRight, Star, Check } from '@lucide/svelte'
	import { tasksList } from '@sdk/sdk.gen'
	import type { SavedFilter, Project, Task } from '@sdk/types.gen'
	import { Failure, type Session } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Lang } from '../board/types'
	import { draft, presets, replacements, sorts, titleLength } from './model'
	import { save } from './api'
	import Expression from './Expression.svelte'
	let {
		session,
		lang,
		nav,
		remove,
		old,
		projects,
	}: {
		session: Session
		lang: Lang
		nav: Navigation
		remove: boolean
		old?: SavedFilter
		projects: Project[]
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	const snapshot = untrack(() => old)
	let d = $state(draft(snapshot))
	const initial = draft(snapshot)
	let expanded = $state(!!initial.description || initial.sort.length > 0)
	let loadDescription = $state(untrack(() => expanded))
	let recipes = $derived(presets(zh, session.user.username!))
	let pending = $state(false),
		leaving = false,
		problem = $state('')
	let preview = $state.raw<{ tasks: Task[]; total: number }>()
	let failed = $state(false)
	let zone = $derived(session.user.settings?.timezone || 'UTC')
	let project = $state(0)
	let options = $derived(projects.filter((p) => p.id! > 0 && !p.is_archived))
	let changed = $derived(replacements(d, initial).length > 0)
	let length = $derived(titleLength(d))
	let unchanged = $derived(!!snapshot && !remove && !changed)
	let blocked = $derived(pending || unchanged || (!remove && (!length || length > 250)))
	let available = $derived(sorts.filter(([key]) => !d.sort.some((entry) => entry.field === key)))
	onMount(() =>
		nav.guard(
			(quiet) =>
				leaving ||
				(!pending &&
					(!changed ||
						(!quiet &&
							window.confirm(zh ? '离开将放弃未保存的筛选条件。' : 'Discard unsaved filter changes?')))),
		),
	)
	$effect(() => {
		if (remove) return
		// A position only has meaning inside a specific view.
		const sorted = d.sort.filter((s) => s.field !== 'position')
		const query = {
			sort_by: sorted.map((s) => s.field),
			order_by: sorted.map((s) => s.order),
			q: d.term.trim(),
			filter: d.filter.trim(),
			filter_include_nulls: d.nulls,
			filter_timezone: zone,
			per_page: 4,
		}
		preview = undefined
		failed = false
		const controller = new AbortController()
		const timer = setTimeout(async () => {
			try {
				const { data } = await tasksList({ client: session.client, query, signal: controller.signal })
				if (!controller.signal.aborted && !session.signal.aborted)
					preview = { tasks: data.items ?? [], total: data.total ?? 0 }
			} catch {
				if (!controller.signal.aborted && !session.signal.aborted) failed = true
			}
		}, 320)
		return () => {
			clearTimeout(timer)
			controller.abort()
		}
	})
	function back() {
		nav.go('/filters')
	}
	async function submit() {
		if (blocked) return
		pending = true
		problem = ''
		try {
			const dest = await save(session, d, snapshot, remove)
			leaving = true
			nav.go(dest, true)
		} catch (e) {
			problem =
				e instanceof Failure && [409, 412].includes(e.status)
					? zh
						? '其他页面已修改这个筛选。请保留你的修改，重新打开对比。'
						: 'This filter changed elsewhere. Keep a copy and reopen it to compare.'
					: e instanceof Failure && [403, 404].includes(e.status)
						? zh
							? '这个筛选已删除或无法访问。请返回筛选列表。'
							: 'This filter is no longer available. Return to your filters.'
						: e instanceof Failure && [400, 422].includes(e.status)
							? zh
								? '请检查条件、排序和名称。'
								: 'Check your expression, sorting and name.'
							: zh
								? '没能确认保存结果，请检查网络和筛选列表。'
								: 'Could not confirm changes. Check the connection and filter list.'
		} finally {
			pending = false
		}
	}
	function addProject() {
		if (!project) return
		d.filter = (d.filter.trim() ? '(' + d.filter.trim() + ') && ' : '') + 'project_id = ' + project
		project = 0
	}
</script>

<section class="filter-bay">
	<div class="filter-paper">
		<header class="filter-heading">
			<button class="action" onclick={back} disabled={pending}>
				<ArrowLeft size={15} />{zh ? '我的筛选' : 'Filters'}
			</button>
			<h1>
				{remove
					? zh
						? '删除筛选'
						: 'Delete filter'
					: snapshot
						? zh
							? '编辑筛选'
							: 'Edit filter'
						: zh
							? '新建筛选'
							: 'New filter'}
			</h1>
		</header>
		<form
			onsubmit={(e) => {
				e.preventDefault()
				void submit()
			}}
		>
			{#if remove}
				<h2>{snapshot?.title}</h2>
				<p>
					{zh
						? '只会移除这个筛选和它的视图，所有原始项目与任务都将保留。'
						: 'This removes the filter and its views. All projects and tasks will remain intact.'}
				</p>
			{:else}
				<div class="filter-grid">
					<fieldset disabled={pending}>
						<label>
							<span>
								{zh ? '名称' : 'Name'}{#if length >= 220}<span
										class={['filter-count', { over: length > 250 }]}
									>
										{length} / 250
									</span>{/if}
							</span>
							<input name="name" required maxlength="502" aria-invalid={length > 250} bind:value={d.title} />
						</label>
						<label>
							{zh ? '搜索任务' : 'Task search'}<input
								name="term"
								type="search"
								placeholder={zh ? '标题、说明或 #编号' : 'Title, description or #index'}
								bind:value={d.term}
							/>
						</label>
						<Expression {zh} projects={options} bind:value={d.filter} />
						<p>
							{zh
								? '输入 project = 后选择项目。点按日期或在日期上按 Alt + ↓ 可调整日期。'
								: 'Type project = to find a project. Click a date or press Alt + ↓ on it to change it.'}
						</p>
						<p>
							{zh
								? '点击下方模板替换条件。用 && 表示同时满足，用 || 表示任一满足，留空匹配所有任务。'
								: 'Choose a preset to replace the expression. Use && for both, || for either. Leave blank for all tasks.'}
						</p>
						<div class="filter-line">
							{#each recipes as [title, rule]}
								<button
									type="button"
									class="action"
									aria-pressed={d.filter === rule}
									onclick={() => (d.filter = rule)}
								>
									{title}
								</button>
							{/each}
						</div>
						<div class="filter-line">
							<select aria-label={zh ? '限定项目' : 'Limit to project'} bind:value={project}>
								<option value={0}>
									{zh ? '选择项目' : 'Select project'}
								</option>{#each options as p (p.id)}<option value={p.id}>{p.title}</option>{/each}
							</select>
							<button class="action" type="button" disabled={!project} onclick={addProject}>
								<Plus size={15} />{zh ? '加入条件' : 'Add condition'}
							</button>
						</div>
						<label class="filter-check">
							<input type="checkbox" bind:checked={d.nulls} />{zh
								? '包含相应字段为空的任务'
								: 'Include tasks with missing values'}
						</label>
						<label class="filter-check">
							<input type="checkbox" bind:checked={d.favorite} /><Star size={14} />{zh
								? '收藏此筛选'
								: 'Favorite this filter'}
						</label>
						<details
							bind:open={expanded}
							ontoggle={(e) => {
								if (e.currentTarget.open) loadDescription = true
							}}
						>
							<summary>{zh ? '排序与说明' : 'Sorting and description'}</summary>
							{#each d.sort as s, i}
								<div class="filter-line filter-sort">
									<select aria-label={zh ? '排序字段' : 'Sort by'} bind:value={s.field}>
										{#if !sorts.some((k) => k[0] === s.field)}<option value={s.field}>{s.field}</option>{/if}
										{#each sorts as [key, cn, en]}<option
												value={key}
												disabled={key !== s.field && !available.some((k) => k[0] === key)}
											>
												{zh ? cn : en}
											</option>{/each}
									</select>
									<select aria-label={zh ? '方向' : 'Order'} bind:value={s.order}>
										<option value="asc">{zh ? '升序' : 'Asc'}</option><option value="desc">
											{zh ? '降序' : 'Desc'}
										</option>
									</select>
									<button
										type="button"
										class="action"
										aria-label={zh ? '移除排序' : 'Remove sort'}
										onclick={() => d.sort.splice(i, 1)}
									>
										<Trash2 size={14} />
									</button>
								</div>
							{/each}
							<button
								type="button"
								class="action"
								disabled={!available.length}
								onclick={() => d.sort.push({ field: available[0][0], order: 'asc' })}
							>
								<Plus size={15} />{zh ? '增加排序字段' : 'Add sort field'}
							</button>
							{#if loadDescription}
								{#await openView('editor/Editor', () => import('../editor/Editor.svelte')) then page}
									<page.default
										{lang}
										label={zh ? '说明' : 'Description'}
										disabled={pending}
										initial={snapshot?.description ?? ''}
										change={(html) => (d.description = html)}
									/>
								{/await}
							{/if}
						</details>
					</fieldset>
					<aside aria-live="polite">
						<small>PREVIEW / {zone}</small>
						{#if failed}<p>
								{zh ? '无法预览，请检查条件或网络连接。' : 'Check the expression or network connection.'}
							</p>
						{:else if preview}
							<h2>{preview.total} {zh ? '项匹配' : 'matching tasks'}</h2>
							{#each preview.tasks as t (t.id)}
								<div class="filter-sample">
									<span>{projects.find((p) => p.id === t.project_id)?.title}</span>{t.title}
								</div>
							{/each}
							{#if preview.total > preview.tasks.length}<p>
									{zh ? '这里显示部分样例。保存后可查看全部结果。' : 'Sample shown. Save to see all matches.'}
								</p>{/if}
						{:else}<p>{zh ? '正在匹配…' : 'Checking…'}</p>{/if}
					</aside>
				</div>
			{/if}
			<footer aria-busy={pending}>
				{#if problem}<p role="alert">{problem}</p>{/if}
				{#if length > 250 && !remove}<p role="alert">
						{zh ? '名称最多 250 个字符。' : 'Use up to 250 characters for the name.'}
					</p>{/if}
				{#if !remove}
					<output class="filter-state">
						{pending
							? localize('misc.saving', zh
								? '保存中…'
								: 'Saving…')
							: unchanged
								? zh
									? '未修改'
									: 'No edits'
								: changed
									? zh
										? '未保存'
										: 'Unsaved'
									: ''}
					</output>
				{/if}
				<button type="button" class="action" onclick={back} disabled={pending}>
					{localize('misc.cancel', zh ? '取消' : 'Cancel')}
				</button>
				<button type="submit" class={['action solid', { danger: remove }]} disabled={blocked}>
					{#if remove}<Trash2 size={16} />{zh ? '确认删除筛选' : 'Delete filter'}
					{:else if snapshot}<Check size={16} />{zh ? '保存修改' : 'Save changes'}
					{:else}{zh ? '保存并查看' : 'Save and open'}<ArrowRight size={16} />{/if}
				</button>
			</footer>
		</form>
	</div>
</section>
