<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount, tick, untrack } from 'svelte'
	import { Trash2, TriangleAlert } from '@lucide/svelte'
	import { projectsDelete } from '@sdk/sdk.gen'
	import { Failure, type Session } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Lang } from '../board/types'
	import { invalidateDrive } from '../drive/service'
	import Modal from '../drive/Modal.svelte'
	type Impact = {
		etag: string
		projects: {
			id: number
			title: string
			parent: number
			archived: boolean
			tasks: number
			versions: number
		}[]
	}
	let {
		session,
		lang,
		nav,
		id,
		close,
	}: { session: Session; lang: Lang; nav: Navigation; id: number; close: () => void } = $props()
	const target = untrack(() => id)
	const controller = new AbortController()
	let zh = $derived(lang === 'zh-CN')
	let plan = $state.raw<Impact>()
	let title = $derived(plan?.projects.find((p) => p.id === target)?.title)
	let tasks = $derived(plan?.projects.reduce((n, p) => n + p.tasks, 0))
	let versions = $derived(plan?.projects.reduce((n, p) => n + p.versions, 0))
	let input = $state(''),
		issue = $state(''),
		saving = $state(false),
		loading = $state(false)
	let allowed = $derived(plan && title && input === title && !saving && !loading)
	function reason(e: unknown) {
		if (e instanceof Failure) {
			if (e.code === 3012)
				return zh
					? '有成员把其中的项目设为默认项目，请先更改默认项目。'
					: 'A member must change their default project first.'
			if (e.status === 409 || e.status === 412)
				return zh
					? '项目范围或内容已变化，请重新核对后确认。'
					: 'This project has changed. Check the updated scope and confirm again.'
			if ([403, 404].includes(e.status))
				return zh
					? '项目不存在，或你无法管理其中的所有项目。'
					: 'Project missing or you cannot manage every included project.'
		}
		return zh
			? '无法确认服务器状态，请刷新后核对项目。'
			: 'Could not confirm the server state. Refresh and check your projects.'
	}
	async function refresh() {
		if (saving || loading) return
		if (!nav.clean()) {
			issue = zh ? '有未保存的编辑，请先保存或放弃。' : 'Save or discard your pending edits first.'
			return
		}
		loading = true
		input = issue = ''
		try {
			const { data } = await session.client.get<{ 200: Impact }, { default: unknown }, true>({
				url: '/projects/{project}/deletion-preview',
				path: { project: target },
				signal: controller.signal,
				throwOnError: true,
			})
			if (
				!Array.isArray(data.projects) ||
				!data.projects.some((p) => p.id === target) ||
				!/^"[a-f0-9]{64}"$/.test(data.etag)
			)
				throw new Error()
			plan = data
		} catch (e) {
			issue = reason(e)
		} finally {
			loading = false
		}
	}
	onMount(() => {
		void refresh()
		return () => controller.abort()
	})
	async function remove() {
		if (!allowed || !plan || !nav.clean()) return
		const review = plan
		const { cache } = session
		const release = nav.guard(() => false)
		saving = true
		try {
			await projectsDelete({
				client: session.client,
				path: { id: target },
				headers: { 'If-Match': review.etag },
			})
			session.check()
		} catch (e) {
			issue = reason(e)
			plan = undefined
			input = ''
			return
		} finally {
			saving = false
			release()
		}
		const gone = new Set(review.projects.map((p) => p.id))
		close()
		nav.go('/projects', true)
		await tick()
		// Drop in-flight reads with deleted data, including cross-project views.
		await cache.cancelQueries({ queryKey: ['projects'] })
		cache.setQueryData<import('@sdk/types.gen').Project[]>(['projects'], (old) =>
			old?.filter((p) => !gone.has(p.id!)),
		)
		const domains = new Set([
			'task',
			'task-image',
			'task-reactions',
			'comments',
			'routine',
			'routine-history',
			'board',
			'views',
			'history',
			'calendar-tasks',
			'upcoming',
			'versions',
			'project-versions',
			'announcement',
		])
		cache.removeQueries({ predicate: (q) => domains.has(String(q.queryKey[0])) })
		void cache.invalidateQueries({ queryKey: ['projects'] })
		void invalidateDrive(session)
	}
</script>

<Modal
	title={zh ? '永久删除项目' : 'Permanently delete project'}
	kicker={'PROJECT / ' + target}
	{lang}
	{close}
	locked={saving}
>
	{#if loading}<p role="status">
			{zh ? '正在核对项目范围、任务和历史版本…' : 'Checking projects, tasks and saved versions…'}
		</p>
	{:else if issue}<p role="alert" class="notice critical">{issue}</p>
	{:else if plan}
		<p class="risk">
			<TriangleAlert size={20} />{zh
				? '删除后无法从历史版本恢复。项目及子项目的任务、评论、打卡和共享链接会一并移除。'
				: 'Project history cannot undo this. Tasks, comments, check-ins and shared links in these projects will be permanently removed.'}
		</p>
		<div class="summary">
			{#each [[localize('project.projects', zh ? '项目' : 'Projects'), plan.projects.length], [localize('quickActions.tasks', zh ? '任务' : 'Tasks'), tasks], [zh ? '历史版本' : 'Versions', versions]] as row}
				<div>{row[0]}<strong class="digits">{row[1]}</strong></div>
			{/each}
		</div>
		<ul>
			{#each plan.projects as p (p.id)}
				<li>
					<span class="digits">#{p.id}</span><b>
						{p.title}{p.archived ? (zh ? ' · 已归档' : ' · Archived') : ''}
					</b><span>{p.tasks}{zh ? ' 项任务' : ' tasks'}</span>
				</li>
			{/each}
		</ul>
		<label class="field">
			{zh ? '输入项目名称以确认' : 'Type the project name to confirm'}
			<strong>{title}</strong>
			<input
				autocomplete="off"
				spellcheck="false"
				disabled={saving}
				aria-label={zh ? '确认项目名称' : 'Confirm project name'}
				bind:value={input}
			/>
		</label>
	{/if}
	{#snippet footer()}
		<button class="action" onclick={close} disabled={saving}>{localize('misc.cancel', zh ? '取消' : 'Cancel')}</button>
		{#if issue}<button class="action frame" onclick={refresh}>{zh ? '重新核对' : 'Check again'}</button>
		{:else}<button class="action danger" disabled={!allowed} onclick={remove}>
				<Trash2 size={16} />{saving ? (zh ? '删除中…' : 'Deleting…') : zh ? '永久删除' : 'Delete permanently'}
			</button>{/if}
	{/snippet}
</Modal>

<style>
	.risk {
		display: flex;
		align-items: flex-start;
		gap: 0.7rem;
		line-height: 1.55;
		color: var(--error);
		margin: 0;
	}
	.risk :global(svg) {
		flex: none;
	}
	.summary,
	li {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 8px;
	}
	.summary div {
		background: var(--paper);
		padding: 0.5rem;
		font-size: 0.81rem;
	}
	strong {
		color: var(--ink);
		font-size: 1rem;
		overflow-wrap: anywhere;
		white-space: pre-wrap;
	}
	.summary strong {
		display: block;
		font-size: 1.05rem;
	}
	ul {
		list-style: none;
		padding: 0;
		max-height: 24dvh;
		overflow: auto;
		overscroll-behavior: contain;
		margin: 0;
	}
	li {
		grid-template-columns: auto minmax(0, 1fr) auto;
		padding: 0.6rem 0;
		border-bottom: 1px solid var(--line);
		align-items: baseline;
		color: var(--muted);
		font-size: 0.82rem;
	}
	li b {
		color: var(--ink);
		overflow-wrap: anywhere;
	}
	input {
		font-size: 1rem;
	}
</style>
