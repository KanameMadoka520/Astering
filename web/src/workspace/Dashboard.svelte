<script lang="ts">
	import { onMount, untrack } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { tasksList, projectTasksList } from '@sdk/sdk.gen'
	import { ArrowRight, ArrowUpRight, SlidersHorizontal, CalendarClock, X, Undo2 } from '@lucide/svelte'
	import { projectURL, type Navigation } from '../core/navigation.svelte'
	import type { Lang, Project, Task } from '../board/types'
	import { taskDates } from '../settings/preferred'
	import { dueTime } from '../board/cards'
	import type { Session } from '../core/session'
	import { readPreference, writePreference } from '../shell/prefs'
	import Issue from '../shell/Issue.svelte'
	import Gauge from '../instruments/Gauge.svelte'
	import type { Monitor } from '../instruments/monitor.svelte'
	import Library from './Library.svelte'
	import Terrain from '../terrain/Terrain.svelte'
	import type { Site, Quality } from '../terrain/types'
	import { stations } from '../terrain/stops'

	let {
		session,
		lang,
		nav,
		projects,
		meter,
		welcome,
		guide,
		hideWelcome,
	}: {
		welcome?: boolean
		guide?: () => void
		hideWelcome?: () => void
		meter?: Monitor
		session: Session
		lang: Lang
		nav: Navigation
		projects: Project[]
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let now = $state(Date.now())
	let zone = $derived(session.user.settings?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone)
	let clock = $derived(taskDates(lang, zone, session.user.settings))
	let date = $derived(
		new Intl.DateTimeFormat(lang, {
			month: 'long',
			year: 'numeric',
			weekday: 'long',
			timeZone: clock.resolvedOptions().timeZone,
		}).format(now),
	)
	let day = $derived(
		new Intl.DateTimeFormat('en', { day: '2-digit', timeZone: clock.resolvedOptions().timeZone }).format(now),
	)

	const key = untrack(() => 'terrain.' + session.user.id + '.')
	const sites = ['coast', 'snow', 'red'] as const
	const levels = ['auto', 'fine', 'standard', 'eco', 'static'] as const
	let scene = $state<Site>(readPreference(key + 'site', sites, 'coast'))
	let quality = $state<Quality>(readPreference(key + 'quality', levels, 'auto'))
	let siteLabels = $derived(
		zh ? ['海岸高架', '雪线观测', '赤沙阵列'] : ['Coastal viaduct', 'Snow observatory', 'Sand array'],
	)
	let levelLabels = $derived(
		zh ? ['自动', '精细', '标准', '节能', '静态'] : ['Auto', 'Fine', 'Standard', 'Eco', 'Static'],
	)
	let options = $state<HTMLDialogElement>()
	let choices = $derived(stations(projects))
	let picked = $state<number>()
	let focused = $derived(choices.find((p) => p.id === picked))
	let destination = $derived(focused ?? choices[0])
	let settingsTitle = $derived(zh ? '地图设置' : 'Map settings')
	let allTasks = $derived(zh ? '全部待办' : 'All open tasks')
	let homeTitle = $derived(zh ? '工作台' : 'Workspace')
	const agenda = createQuery(() => {
		const project = focused?.id
		return {
			queryKey: ['upcoming', 'home', project ?? null],
			queryFn: async ({ signal }) => {
				const params = {
					client: session.client,
					signal,
					query: { sort_by: ['due_date'], order_by: ['asc'], filter: 'done = false', per_page: 8 },
				}
				const result = project
					? await projectTasksList({ ...params, path: { project } })
					: await tasksList(params)
				session.check()
				return result.data
			},
		}
	})

	function choose(project: Project) {
		picked = project.id
	}
	function open(project: Project) {
		nav.go(projectURL(project, session.user.settings))
	}
	function link(event: MouseEvent, url: string) {
		if (event.shiftKey || event.metaKey || event.altKey || event.ctrlKey || event.button !== 0) return
		event.preventDefault()
		nav.go(url)
	}
	function detail(task: Task, project?: Project) {
		return project ? projectURL(project, session.user.settings) + '?task=' + task.id : '/tasks/' + task.id
	}
	$effect(() => {
		writePreference(key + 'site', scene)
	})
	$effect(() => {
		writePreference(key + 'quality', quality)
	})
	onMount(() => {
		const timer = setInterval(() => {
			if (!document.hidden) now = Date.now()
		}, 30000)
		const resume = () => {
			if (!document.hidden) now = Date.now()
		}
		document.addEventListener('visibilitychange', resume)
		return () => {
			clearInterval(timer)
			document.removeEventListener('visibilitychange', resume)
		}
	})
</script>

<div class="desk">
	<section class="primary-block" aria-label={homeTitle}>
		<div class="date">
			<div class="cap">
				<h1>{homeTitle}</h1>
				{#if meter && !session.guest}<Gauge {meter} {lang} mode="home" />{/if}
				<button
					class="icon-key"
					aria-label={settingsTitle}
					title={settingsTitle}
					onclick={() => options?.showModal()}
				>
					<SlidersHorizontal size={19} />
				</button>
			</div>
			{#if welcome && guide && !session.guest}
				<div class="welcome">
					<button class="learn" onclick={guide}>
						{zh ? '第一次用？查看使用指南' : 'New here? Take a tour'}
						<ArrowUpRight size={16} />
					</button>
					<button
						class="icon-key"
						aria-label={zh ? '收起指南提示' : 'Dismiss tour tip'}
						onclick={hideWelcome}
					>
						<X size={15} />
					</button>
				</div>
			{/if}
			<div class="today">
				<strong>{day}</strong><span>
					{#each date.split(/(?<=年)/) as part, index}{#if index}<wbr />{/if}{part}{/each}
				</span>
			</div>
			{#if focused}
				<div class="summary" aria-live="polite">
					<span>{zh ? '下一项' : 'Next up'}</span>
					{#if agenda.isError}
						<button onclick={() => agenda.refetch()}>
							{zh ? '读取失败，重试' : 'Could not load. Retry'}
						</button>
					{:else if agenda.data}
						{const next = $derived(agenda.data.items?.[0])}
						{#if next}
							{const url = $derived(detail(next, focused))}
							<a href={url} onclick={(e) => link(e, url)}>{next.title}</a>
						{:else}
							<strong>{zh ? '项目下没有待办任务' : 'No open tasks in this project'}</strong>
						{/if}
					{:else}
						<strong>{zh ? '正在读取任务…' : 'Loading tasks…'}</strong>
					{/if}
				</div>
			{/if}
			{#if destination}
				{const url = $derived(projectURL(destination, session.user.settings))}
				<a class="action primary" href={url} onclick={(e) => link(e, url)}>
					<span>{destination.title}</span><ArrowRight size={20} />
				</a>
			{/if}
		</div>
		<div class="map">
			<Terrain
				{lang}
				{projects}
				{scene}
				{quality}
				selectedId={destination?.id}
				onselect={choose}
				onopen={open}
				onmore={() => nav.go('/projects')}
			/>
		</div>
	</section>
	<div class="indexes">
		<section>
			<header>
				<h2>
					{focused?.title ?? (zh ? '待办顺序' : 'Up next')}
					{#if agenda.data?.total !== undefined}<span class="digits">{agenda.data.total}</span>{/if}
				</h2>
				{#if focused}
					<button class="action" onclick={() => (picked = undefined)}><Undo2 size={16} />{allTasks}</button>
				{:else}
					<span class="digits"><CalendarClock size={14} /> {clock.resolvedOptions().timeZone}</span>
				{/if}
			</header>
			{#if agenda.isError}
				<Issue {lang} error={agenda.error} retry={() => agenda.refetch()} />
			{:else if agenda.data}
				{#each agenda.data.items ?? [] as task (task.id)}
					{const project = $derived(projects.find((p) => p.id === task.project_id))}
					{const due = $derived(dueTime(task))}
					{const url = $derived(detail(task, project))}
					<a class="next" href={url} onclick={(e) => link(e, url)}>
						<span class={{ late: due < now }}>
							{Number.isFinite(due) ? clock.format(due, now) : zh ? '无截止时间' : 'Undated'}
						</span>
						<span><strong>{task.title}</strong><small>{project?.title || task.identifier}</small></span>
						<ArrowUpRight size={16} />
					</a>
				{:else}
					<div class="stage">{zh ? '暂时没有待办任务。' : 'No open tasks.'}</div>
				{/each}
			{:else}
				<div class="stage" role="status">{zh ? '正在读取待办任务…' : 'Loading tasks…'}</div>
			{/if}
		</section>
		<Library compact {session} {projects} {lang} {nav} />
	</div>
</div>
<dialog bind:this={options} aria-label={settingsTitle}>
	<header>
		<h2>{settingsTitle}</h2>
		<button class="icon-key" aria-label={zh ? '关闭' : 'Close'} onclick={() => options?.close()}>
			<X size={20} />
		</button>
	</header>
	<label>
		{zh ? '场景' : 'Scene'}
		<select bind:value={scene}>
			{#each sites as value, i}<option {value}>{siteLabels[i]}</option>{/each}
		</select>
	</label>
	<label>
		{zh ? '画质' : 'Quality'}
		<select bind:value={quality}>
			{#each levels as value, i}<option {value}>{levelLabels[i]}</option>{/each}
		</select>
	</label>
	<p>
		{zh
			? '自动模式会根据设备性能、网络和减少动态效果设置调整画质。静态模式保留选点和项目列表。'
			: 'Auto adjusts for device capacity, network and reduced motion. Static keeps project selection and list access.'}
	</p>
	<p>
		{zh
			? '地图显示最多三个未归档项目。收藏优先，同组按最近更新时间排列。选择站点可查看项目待办。'
			: 'The map shows up to three active projects, favorites first, then recent updates. Select a station to see open tasks.'}
	</p>
	<button class="action solid" onclick={() => options?.close()}>{zh ? '完成' : 'Done'}</button>
</dialog>

<style>
	.welcome {
		display: flex;
		align-items: center;
		border-inline-start: 4px solid var(--accent);
		background: var(--dim);
	}
	.learn {
		flex: 1;
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 44px;
		color: var(--ink);
		font: inherit;
		font-weight: 600;
		font-size: 0.81rem;
		text-align: start;
		padding: 5px 8px;
		cursor: pointer;
		border: none;
		background: none;
	}
	.learn:hover {
		text-decoration: underline;
	}

	.desk {
		overflow: auto;
		flex: 1;
		padding: clamp(14px, 2.1vw, 48px);
	}
	.primary-block {
		min-height: clamp(300px, 42vh, 580px);
		display: grid;
		grid-template-columns: 35% minmax(0, 1fr);
		background: var(--surface);
		border: 1px solid var(--line);
	}
	.map {
		position: relative;
		background: var(--dim);
	}
	.summary {
		font-size: 0.875rem;
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		gap: 10px;
		align-items: baseline;
	}
	.summary span {
		color: var(--muted);
	}
	.summary a,
	.summary strong {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-weight: 650;
	}
	.summary a {
		text-decoration: none;
	}
	.summary a:hover {
		text-decoration: underline;
	}
	dialog {
		width: min(27rem, 94vw);
		max-height: 90dvh;
		padding: 18px 24px;
		color: var(--ink);
		background: var(--surface);
		border: 1px solid var(--line);
		border-top: 5px solid var(--ink);
	}
	dialog::backdrop {
		background: #121c25a1;
	}
	dialog label {
		display: grid;
		grid-template-columns: fit-content(45%) minmax(0, 1fr);
		align-items: center;
		gap: 14px;
		margin: 12px 0;
	}
	dialog select {
		min-height: 44px;
		background: var(--surface);
		padding: 4px 10px;
		border: 1px solid var(--muted);
	}
	dialog p {
		color: var(--muted);
		font-size: 0.875rem;
		line-height: 1.55;
	}
	dialog .solid {
		min-height: 44px;
		width: 100%;
	}
	.next,
	.primary {
		text-decoration: none;
	}
	.next:hover strong {
		text-decoration: underline;
	}
	h2 {
		overflow-wrap: anywhere;
	}
	.date {
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		padding: clamp(14px, 2.3vw, 52px);
		min-width: 0;
		gap: 12px;
	}
	.cap,
	header {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	.cap {
		border-top: 5px solid var(--ink);
		padding-top: 10px;
	}
	h1,
	h2 {
		margin: 0;
		letter-spacing: -0.045em;
	}
	h1 {
		font-size: clamp(1.65rem, 2.2vw, 2.5rem);
	}
	h2 {
		font-size: 1.28rem;
	}
	.today strong {
		font: 800 clamp(5rem, 9.5vw, 10rem)/0.87 var(--display);
		letter-spacing: -0.032em;
		margin-left: -0.04em;
	}
	.today span {
		word-break: keep-all;
		display: block;
		font-weight: 650;
		font-size: 1rem;
		margin: 8px 0;
	}
	.primary {
		justify-content: space-between;
		min-width: 0;
		padding: 10px 16px;
	}
	.primary span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.indexes {
		display: grid;
		grid-template-columns: 1.24fr 1fr;
		gap: clamp(22px, 3vw, 64px);
		margin-top: 30px;
	}
	.indexes section {
		min-width: 0;
	}
	header {
		border-bottom: 2px solid var(--ink);
		padding-bottom: 8px;
		min-height: 46px;
		margin-bottom: 4px;
	}
	h2 .digits {
		display: inline-block;
		margin-inline-start: 0.55em;
		padding: 0 0.36em;
		border-inline-start: 1px solid var(--line);
	}
	.digits,
	.next small {
		color: var(--muted);
	}
	.next {
		width: 100%;
		border-bottom: 1px solid var(--line);
		display: grid;
		align-items: center;
		grid-template-columns: minmax(5rem, 26%) minmax(0, 1fr) auto;
		gap: 12px;
		padding: 12px 6px;
		text-align: start;
		font-size: 0.94rem;
		overflow-wrap: anywhere;
	}
	.next:hover {
		background: var(--surface);
	}
	.next span:first-child,
	.next small {
		display: block;
		font-size: 0.78rem;
		font-weight: 550;
	}
	.next small {
		margin-top: 3px;
	}
	.late {
		color: var(--error);
	}
	@media (max-width: 850px) {
		.indexes {
			grid-template-columns: 1fr;
		}
		.primary-block {
			grid-template-columns: 45% minmax(0, 1fr);
		}
	}
	@media (max-width: 600px) {
		.primary-block {
			display: flex;
			flex-direction: column;
			min-height: 0;
		}
		.date {
			padding: 12px;
			display: grid;
			grid-template-columns: minmax(0, 1fr) auto;
			align-items: center;
			gap: 10px;
		}
		.today {
			display: flex;
			flex-wrap: wrap;
			gap: 4px 12px;
			align-items: center;
			grid-area: 1/1;
		}
		.today strong {
			font-size: 2.1rem;
		}
		.today span {
			flex: 1 1 5em;
			min-width: 0;
			word-break: keep-all;
			overflow-wrap: anywhere;
			font-size: 0.81rem;
			margin: 0;
		}
		.cap {
			grid-area: 1/2;
			border: none;
			padding: 0;
			gap: 4px;
		}
		.welcome,
		.summary {
			grid-column: 1/-1;
		}
		h1 {
			font-size: 1.24rem;
		}
		.primary {
			grid-column: 1/-1;
		}
		.map {
			height: clamp(210px, 28dvh, 246px);
		}
		.indexes {
			margin-top: 18px;
		}
	}
	@media (max-width: 460px) {
		/* The date identifies this screen visually. Keep its title for heading navigation. */
		h1 {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
		}
	}
</style>
