<script lang="ts">
	import { onMount } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { tasksList } from '@sdk/sdk.gen'
	import { ArrowRight, ArrowUpRight, LocateFixed, CalendarClock } from '@lucide/svelte'
	import { projectURL, type Navigation } from '../core/navigation.svelte'
	import type { Lang, Project } from '../board/types'
	import { dueFormat } from '../board/cards'
	import type { Session } from '../core/session'
	import Issue from '../shell/Issue.svelte'
	import Library from './Library.svelte'
	import coast from '../art/scene-02.webp'
	let {
		session,
		lang,
		nav,
		projects,
	}: { session: Session; lang: Lang; nav: Navigation; projects: Project[] } = $props()
	let zh = $derived(lang === 'zh-CN')
	let now = $state(Date.now())
	let zone = $derived(session.user.settings?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone)
	let clock = $derived(dueFormat(lang, zone))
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
	let important = $derived(
		projects.find((p) => p.is_favorite) ?? projects.find((p) => p.identifier) ?? projects[0],
	)
	const agenda = createQuery(() => ({
		queryKey: ['upcoming', 'home'],
		queryFn: async ({ signal }) =>
			(
				await tasksList({
					client: session.client,
					signal,
					query: { sort_by: ['due_date'], order_by: ['asc'], filter: 'done = false', per_page: 8 },
				})
			).data,
	}))
	onMount(() => {
		const timer = setInterval(() => (now = Date.now()), 30000)
		return () => clearInterval(timer)
	})
</script>

<div class="desk">
	<section class="primary-block">
		<div class="date">
			<div class="cap">
				<h1>{zh ? '工作台' : 'Workspace'}</h1>
				<LocateFixed size={21} />
			</div>
			<div class="today">
				<strong>{day}</strong><span>{date}</span>
			</div>
			{#if important}
				<button class="action primary" onclick={() => nav.go(projectURL(important!))}>
					<span>{important.title}</span><ArrowRight size={20} />
				</button>
			{/if}
		</div>
		<div class="map"><img src={coast} alt="" /></div>
	</section>
	<div class="indexes">
		<section>
			<header>
				<h2>{zh ? '待办顺序' : 'Up next'}</h2>
				<span class="digits"><CalendarClock size={14} /> {clock.resolvedOptions().timeZone}</span>
			</header>
			{#if agenda.isError}
				<Issue {lang} error={agenda.error} retry={() => agenda.refetch()} />
			{:else if agenda.data}
				{#each agenda.data.items ?? [] as task (task.id)}
					{const p = $derived(projects.find((p) => p.id === task.project_id))}
					{const due = $derived(
						task.due_date && !task.due_date.startsWith('0001') ? Date.parse(task.due_date) : 0,
					)}
					<button
						class="next"
						onclick={() => nav.go(p ? projectURL(p) + '?task=' + task.id : '/tasks/' + task.id)}
					>
						<span class={{ late: due > 0 && due < now }}>
							{due > 0 ? clock.format(due) : zh ? '无截止时间' : 'Undated'}
						</span>
						<span><strong>{task.title}</strong><small>{p?.title || task.identifier}</small></span>
						<ArrowUpRight size={16} />
					</button>
				{:else}<div class="stage">{zh ? '暂时没有待办任务。' : 'No open tasks.'}</div>{/each}
			{:else}
				<div class="stage" role="status">{zh ? '正在读取待办任务…' : 'Loading tasks…'}</div>
			{/if}
		</section>
		<Library compact {session} {projects} {lang} {nav} />
	</div>
</div>

<style>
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
	.map img {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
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
		font: 800 clamp(5rem, 10vw, 11rem)/0.87 var(--display);
		letter-spacing: -0.032em;
		margin-left: -0.04em;
	}
	.today span {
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
			grid-template-columns: 1fr auto;
			align-items: center;
			gap: 10px;
		}
		.today {
			display: flex;
			gap: 12px;
			align-items: center;
			grid-area: 1/1;
		}
		.today strong {
			font-size: 2.1rem;
		}
		.today span {
			font-size: 0.81rem;
			margin: 0;
		}
		.cap {
			border: none;
			padding: 0;
		}
		.cap :global(svg) {
			display: none;
		}
		h1 {
			font-size: 1.24rem;
		}
		.primary {
			grid-column: 1/-1;
		}
		.map {
			height: clamp(148px, 27dvh, 230px);
		}
		.indexes {
			margin-top: 18px;
		}
	}
</style>
