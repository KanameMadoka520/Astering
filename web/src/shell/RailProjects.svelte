<script module lang="ts">
	import type { Session } from '../core/session'
	const folded = new WeakMap<Session, Set<number>>()
</script>

<script lang="ts">
	import { ChevronDown, ChevronLeft, ChevronRight, Ellipsis, GripVertical, ArrowDown, ArrowUp, Search, X } from '@lucide/svelte'
	import { tick, untrack } from 'svelte'
	import { patchProjectsRead } from '@sdk/sdk.gen'
	import type { Project } from '@sdk/types.gen'
	import { projectURL } from '../core/navigation.svelte'
	import { projectBranches, railPage, railSize, projectOrder } from './rail'
	let {
		projects,
		current,
		session,
		zh,
		go,
	}: {
		projects: Project[]
		current: number | undefined
		session: Session
		zh: boolean
		go: (e: MouseEvent, url: string) => void
	} = $props()
	let query = $state('')
	let selected = $state<number>()
	let found = $state(0)
	let searching = $derived(!!query.trim())
	let collapsed = $state.raw(untrack(() => folded.get(session) ?? new Set<number>()))
	let branches = $derived(projectBranches(projects, collapsed))
	let available = $derived(projects.filter(({ id }) => !id || !branches.get(id)?.hidden))
	let page = $derived(railPage(searching ? projects : available, current, query, searching ? found : selected))
	let links = $state<HTMLElement>()
	let searchInput = $state<HTMLInputElement>()
	let searchButton = $state<HTMLButtonElement>()
	let menu = $state<number>()
	let moving = $state<number>()
	let busy = $state(false)
	let failure = $state(false)
	let message = $state('')
	let origin = $state.raw<{ id: number; pointer: number; y: number }>()
	let over = $state<number>()
	let preventClick = false
	function fold(id: number) {
		const next = new Set(collapsed)
		if (!next.delete(id)) next.add(id)
		folded.set(session, next)
		collapsed = next
	}
	function closeMenu(restore = false) {
		if (restore && menu) links?.querySelector<HTMLButtonElement>('[data-rail-menu="' + menu + '"]')?.focus()
		menu = undefined
	}
	function outsideMenu(event: Event) {
		if (menu && event.target instanceof Element && !event.target.closest('[data-rail-row="' + menu + '"]'))
			closeMenu()
	}
	function menuKeys(event: KeyboardEvent, id: number) {
		if (menu !== id || event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return
		if (event.key === 'Escape') {
			event.preventDefault()
			event.stopPropagation()
			closeMenu(true)
		} else if (event.key === 'ArrowDown' && event.target instanceof HTMLButtonElement) {
			event.preventDefault()
			links?.querySelector<HTMLAnchorElement>('#project-options-' + id + ' a')?.focus()
		}
	}
	function navigate(event: MouseEvent, href: string) {
		closeMenu()
		go(event, href)
	}
	function key(event: KeyboardEvent, id: number) {
		if (event.key === 'Escape') {
			event.preventDefault()
			event.stopPropagation()
			moving = undefined
			cancel()
		} else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
			event.preventDefault()
			void step(id, event.key === 'ArrowDown' ? 1 : -1)
		}
	}
	function step(id: number, delta: number) {
		const from = available.findIndex((p) => p.id === id)
		const target = from < 0 ? undefined : available[from + delta]
		if (target) void reorder(id, projects.indexOf(target))
	}
	async function reorder(id: number, to: number) {
		if (busy || session.guest || searching || session.signal.aborted) return
		const from = projects.findIndex((p) => p.id === id)
		const plan = projectOrder(projects, from, to)
		if (!plan) {
			failure = true
			return
		}
		const restore = links?.contains(document.activeElement)
		failure = false
		busy = true
		message = zh ? '正在保存顺序…' : 'Saving order…'
		try {
			await patchProjectsRead({
				client: session.client,
				signal: session.signal,
				path: { id },
				body: [
					{ op: 'test', path: '/updated', value: plan.updated },
					{ op: 'test', path: '/parent_project_id', value: plan.parent },
					{ op: 'replace', path: '/position', value: plan.position },
				],
			})
			session.check()
			await session.cache.invalidateQueries({ queryKey: ['projects'] }, { throwOnError: true })
			session.check()
			await tick()
			if (projects[to]?.id !== id) throw Error()
			selected = Math.floor(available.findIndex((project) => project.id === id) / railSize)
			message = zh ? '已移至第 ' + (to + 1) + ' 位' : 'Moved to position ' + (to + 1)
		} catch {
			if (!session.signal.aborted) {
				message = ''
				failure = true
				void session.cache.invalidateQueries({ queryKey: ['projects'] })
			}
		} finally {
			busy = false
			await tick()
			if (
				restore &&
				links?.isConnected &&
				(links.contains(document.activeElement) || document.activeElement === document.body)
			)
				links.querySelector<HTMLButtonElement>('[data-order="' + id + '"]')?.focus()
		}
	}
	function begin(event: PointerEvent, id: number) {
		if (!event.isPrimary || event.button !== 0 || busy || origin) return
		preventClick = false
		const grip = event.currentTarget as HTMLButtonElement
		grip.focus({ preventScroll: true })
		grip.setPointerCapture(event.pointerId)
		origin = { id, pointer: event.pointerId, y: event.clientY }
	}
	function drag(event: PointerEvent) {
		if (
			!origin ||
			event.pointerId !== origin.pointer ||
			(!preventClick && Math.abs(event.clientY - origin.y) < 6)
		)
			return
		preventClick = true
		const row = document
			.elementFromPoint(event.clientX, event.clientY)
			?.closest<HTMLElement>('[data-rail-row]')
		over = row && links?.contains(row) ? Number(row.dataset.railRow) : undefined
	}
	function finish(event: PointerEvent) {
		if (!origin || event.pointerId !== origin.pointer) return
		drag(event)
		if (over && over !== origin.id)
			void reorder(
				origin.id,
				projects.findIndex((p) => p.id === over),
			)
		cancel()
	}
	function cancel() {
		origin = undefined
		over = undefined
	}
	function search(event: KeyboardEvent) {
		if (event.isComposing || event.keyCode === 229) return
		if (event.key === 'Escape') {
			event.preventDefault()
			event.stopPropagation()
			query = ''
			searchButton?.focus()
			return
		}
		if (!links || !page.count) return
		const first = links.querySelector('a')
		if (event.key === 'ArrowDown' || event.key === 'Enter') {
			event.preventDefault()
			if (event.key === 'Enter' && page.count === 1) first?.click()
			else first?.focus()
		}
	}
	function turn(delta: number) {
		const target = Math.min(page.pages - 1, Math.max(0, page.selected + delta))
		if (searching) found = target
		else selected = target
		closeMenu()
	}
</script>

<svelte:document onpointerdown={outsideMenu} onfocusin={outsideMenu} />
<section class="shortcuts" aria-label={zh ? '项目快捷入口' : 'Project shortcuts'}>
	{#if projects.length > railSize || query}
		<div class="find">
			<button
				class="icon-key"
				aria-label={zh ? '聚焦项目搜索' : 'Focus project search'}
				bind:this={searchButton}
				onclick={() => searchInput?.focus()}
			><Search size={17} /></button>
			<input
				type="search"
				aria-label={zh ? '在项目中查找' : 'Find a project'}
				placeholder={zh ? '名称、标识或编号' : 'Name or identifier'}
				bind:this={searchInput}
				value={query}
				oninput={(e) => {
					found = 0
					query = e.currentTarget.value
					closeMenu()
				}}
				onkeydown={search}
			/>
		</div>
		<div class="pages">
			<button
				class="icon-key"
				aria-label={zh ? '上一页项目' : 'Previous projects'}
				aria-disabled={page.selected === 0}
				onclick={() => turn(-1)}
			>
				<ChevronLeft size={17} />
			</button>
			<span role="status">
				{page.count ? page.selected + 1 + ' / ' + page.pages : zh ? '没有匹配项' : 'No match'}
			</span>
			<button
				class="icon-key"
				aria-label={zh ? '下一页项目' : 'Next projects'}
				aria-disabled={page.selected === page.pages - 1}
				onclick={() => turn(1)}
			>
				<ChevronRight size={17} />
			</button>
		</div>
	{/if}
	<div bind:this={links}>
		{#each page.rows as p (p.id)}
			{const href = $derived(projectURL(p, session.user.settings))}
			{const branch = $derived(p.id === undefined ? undefined : branches.get(p.id))}
			{const canEdit = $derived(!session.guest && p.id && (p.max_permission ?? 0) >= 1)}
			{const color = $derived(
				/^#?[0-9a-f]{6}$/i.test(p.hex_color ?? '') ? '#' + p.hex_color!.replace('#', '') : undefined,
			)}
			{const reorderable = $derived(
				canEdit && !searching && projects.length > 1 && !!p.updated,
			)}
			<div
				class={['entry', { reorderable, over: over === p.id && origin?.id !== p.id }]}
				data-rail-row={p.id}
			>
				{#if color}<span aria-hidden="true" class="swatch" style:background={color}></span>{/if}
				{#if reorderable}
					<button
						class="order"
						data-order={p.id}
						title={zh ? '拖动或按上下键调整项目顺序' : 'Drag or use arrow keys to reorder projects'}
						aria-label={(zh ? '调整顺序 · ' : 'Reorder · ') + p.title}
						aria-expanded={moving === p.id}
						aria-disabled={busy}
						aria-keyshortcuts="ArrowUp ArrowDown"
						onkeydown={(e) => key(e, p.id!)}
						onpointerdown={(e) => begin(e, p.id!)}
						onpointermove={drag}
						onpointerup={finish}
						onpointercancel={cancel}
						onlostpointercapture={cancel}
						onclick={(e) => {
							if (!busy && (!preventClick || !e.detail)) moving = moving === p.id ? undefined : p.id
						}}
					>
						<GripVertical size={17} />
					</button>
				{/if}
				<a
					class="project-link"
					style:--indent={(searching ? 0 : Math.min(branch?.depth ?? 0, 3)) * 7 + 'px'}
					aria-current={current === p.id ? 'page' : undefined}
					data-project-drop={p.id && p.id > 0 && !p.is_archived && (p.max_permission ?? 0) >= 1
						? p.id
						: undefined}
					{href}
					onclick={(e) => navigate(e, href)}
				>
					<span class="project-identifier">{p.identifier || '#' + p.id}</span><span class="project-title">
						{p.title}
					</span>
				</a>
				{#if p.id && branch?.hasChildren && !searching}
					<button
						class="icon-key branch"
						aria-expanded={!collapsed.has(p.id)}
						aria-label={collapsed.has(p.id)
							? (zh ? '展开子项目 · ' : 'Expand subprojects · ') + p.title
							: (zh ? '收起子项目 · ' : 'Collapse subprojects · ') + p.title}
						onclick={() => fold(p.id!)}
					>{#if collapsed.has(p.id)}<ChevronRight size={16} />{:else}<ChevronDown size={16} />{/if}</button>
				{/if}
				{#if p.id && !session.guest}
					<button
						class="icon-key project-menu"
						aria-expanded={menu === p.id}
						aria-label={(zh ? '项目操作 · ' : 'Project actions · ') + p.title}
						data-rail-menu={p.id}
						onclick={() => (menu = menu === p.id ? undefined : p.id)}
						onkeydown={(event) => menuKeys(event, p.id!)}
					><Ellipsis size={17} /></button>
					{#if menu === p.id}
						<div class="project-options" id={'project-options-' + p.id}>
							<a href={'/projects/' + p.id + '/info'} onkeydown={(event) => menuKeys(event, p.id!)}
								onclick={(event) => navigate(event, event.currentTarget.pathname)}
							>{zh ? '项目说明' : 'Project information'}</a>
							{#if canEdit}
								<a href={'/projects/' + p.id + '/new'} onkeydown={(event) => menuKeys(event, p.id!)}
									onclick={(event) => navigate(event, event.currentTarget.pathname)}
								>{zh ? '新建子项目' : 'New subproject'}</a>
								<a href={'/projects/' + p.id + '/settings/edit'} onkeydown={(event) => menuKeys(event, p.id!)}
									onclick={(event) => navigate(event, event.currentTarget.pathname)}
								>{zh ? '编辑项目' : 'Edit project'}</a>
							{/if}
						</div>
					{/if}
				{/if}
				{#if reorderable && moving === p.id}
					<div class="commands">
						<button
							class="icon-key"
							disabled={busy || available[0]?.id === p.id}
							aria-label={zh ? '上移项目' : 'Move project up'}
							onclick={() => step(p.id!, -1)}
						>
							<ArrowUp size={18} />
						</button>
						<button
							class="icon-key"
							disabled={busy || available.at(-1)?.id === p.id}
							aria-label={zh ? '下移项目' : 'Move project down'}
							onclick={() => step(p.id!, 1)}
						>
							<ArrowDown size={18} />
						</button>
						<button
							class="icon-key"
							aria-label={zh ? '完成排序' : 'Finish reordering'}
							onclick={() => {
								moving = undefined
								links?.querySelector<HTMLButtonElement>('[data-order="' + p.id + '"]')?.focus()
							}}
						>
							<X size={18} />
						</button>
					</div>
				{/if}
			</div>
		{/each}
	</div>
	<div class="notice" role="status">{message}</div>
	{#if failure}
		<div class="notice" role="alert">
			{zh ? '未能确认新顺序，请刷新后重试。' : 'Could not verify the new order. Refresh and retry.'}
			<button
				class="action"
				onclick={() => {
					failure = false
					void session.cache.invalidateQueries({ queryKey: ['projects'] })
				}}
			>
				{zh ? '刷新' : 'Refresh'}
			</button>
		</div>
	{/if}
</section>

<style>
	.shortcuts a:global([data-dropping]) {
		outline: 2px solid var(--ink);
		background: var(--accent);
		color: var(--hot);
	}
	section {
		margin: 8px 0;
		border-top: 1px solid var(--line);
		padding-top: 8px;
	}
	input {
		width: 100%;
		padding: 8px 10px;
		border: 1px solid var(--line);
		color: var(--ink);
		background: var(--surface);
		font-size: 1rem;
		min-width: 0;
	}
	.find {
		display: flex;
	}
	.find button,
	.branch,
	.project-menu {
		flex: none;
		width: 32px;
		height: 44px;
	}
	.pages {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font: 600 0.79rem var(--mono);
		color: var(--muted);
	}
	.pages button {
		width: 44px;
		height: 44px;
	}
	.pages [aria-disabled='true'] {
		opacity: 0.5;
	}
	.project-link {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 10px;
		overflow-wrap: anywhere;
		line-height: 1.28;
		padding: 10px 6px;
		min-height: 44px;
		text-decoration: none;
		font-size: 0.94rem;
		font-weight: 650;
		margin-inline-start: var(--indent);
	}
	a:hover,
	a[aria-current] {
		background: var(--dim);
	}
	.project-identifier {
		font: 500 0.68rem var(--mono);
		color: var(--muted);
	}
	.project-options {
		flex-basis: 100%;
		border-inline-start: 1px solid var(--line);
	}
	.project-options a {
		display: flex;
		align-items: center;
		min-height: 44px;
		padding-inline: 8px;
		text-decoration: none;
		overflow-wrap: anywhere;
	}
	.entry {
		display: flex;
		position: relative;
		align-items: center;
		flex-wrap: wrap;
		padding-left: 28px;
	}
	.entry.over {
		outline: 2px solid currentColor;
		outline-offset: -2px;
		background: var(--dim);
	}
	.order,
	.swatch {
		position: absolute;
		left: 0;
		top: 0;
	}
	.swatch {
		width: 12px;
		height: 12px;
		left: 8px;
		top: 16px;
		border: 1px solid #0003;
		border-radius: 50%;
		pointer-events: none;
	}
	.order {
		display: grid;
		place-items: center;
		min-height: 44px;
		width: 28px;
		border: none;
		background: none;
		padding: 0;
		touch-action: none;
		cursor: grab;
		color: var(--ink);
		opacity: 0;
	}
	@media (width > 840px) {
		.entry {
			display: grid;
			grid-template-columns: 28px minmax(0, 1fr) auto auto;
			padding: 0;
		}
		.order,
		.swatch {
			position: static;
			grid-area: 1 / 1;
			justify-self: center;
		}
		.swatch {
			border-color: color-mix(in srgb, var(--ink) 32%, transparent);
			box-shadow: inset 0 0 0 1px #fff3;
		}
		.project-link {
			grid-area: 1 / 2;
			display: grid;
			align-content: center;
			gap: 3px;
			padding-block: 7px;
		}
		.project-title {
			min-width: 0;
		}
		.branch {
			grid-area: 1 / 3;
		}
		.project-menu {
			grid-area: 1 / 4;
		}
		.project-options,
		.commands {
			grid-column: 2 / -1;
		}
	}
	.entry:hover .order,
	.order:focus-visible,
	.order[aria-expanded='true'] {
		opacity: 1;
	}
	@media (pointer: fine) and (hover: hover) {
		.reorderable:hover .swatch,
		.entry:has(.order:focus-visible, .order[aria-expanded='true']) .swatch {
			opacity: 0;
		}
	}
	.commands {
		display: flex;
		flex-basis: 100%;
		justify-content: space-between;
	}
	.commands button {
		min-width: 44px;
		min-height: 44px;
	}
	.notice {
		font-size: 0.82rem;
		line-height: 1.45;
	}
	.notice:not(:empty) {
		position: sticky;
		bottom: 0;
		padding: 6px;
		background: var(--surface);
		border-top: 1px solid var(--line);
	}
	@media (pointer: coarse), (hover: none) {
		.find button,
		.branch,
		.project-menu {
			width: 44px;
		}
		.entry.reorderable {
			padding-left: 60px;
		}
		.order {
			width: 44px;
			opacity: 1;
		}
		.entry.reorderable .swatch {
			left: 45px;
		}
	}
</style>
