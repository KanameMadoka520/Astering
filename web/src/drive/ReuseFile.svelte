<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import { Check, Link2, Search } from '@lucide/svelte'
	import { onDestroy } from 'svelte'
	import type { Session } from '../core/session'
	import type { Lang, Task } from '../board/types'
	import { boundedText, explain, failure } from './model'
	import { projectTasks, reuse, type SharedFile } from './projectFiles'
	import Modal from './Modal.svelte'
	import Pager from './Pager.svelte'

	let { session, lang, file, close, attached }: {
		session: Session
		lang: Lang
		file: SharedFile
		close: () => void
		attached: (task: Task, attachment: number) => void
	} = $props()
	const zh = $derived(lang === 'zh-CN')
	let text = $state(''), term = $state(''), page = $state(1)
	let composing = $state(false), busy = $state(false), message = $state('')
	let timer: ReturnType<typeof setTimeout>
	const lifetime = new AbortController()
	onDestroy(() => {
		clearTimeout(timer)
		lifetime.abort()
	})
	const search = createQuery(() => projectTasks(session, file.project_id, term, page))
	let selection = $state<number>()
	let selected = $derived(search.data?.items.find((task) => task.id === selection))
	const waiting = $derived(search.isFetching || search.isError || composing || text.trim() !== term)
	function query(raw: string) {
		clearTimeout(timer)
		text = boundedText(raw, 200)
		selection = undefined
		message = ''
		if (!composing) timer = setTimeout(() => {
			term = text.trim()
			page = 1
		}, 220)
	}
	function used(task: Task) {
		return task.id === file.task_id || task.attachments?.some((a) => a.file?.id === file.file.id)
	}
	async function attach() {
		const task = selected
		if (!task || busy || waiting || used(task)) return
		busy = true
		message = ''
		try {
			const id = await reuse(session, file, task, lifetime.signal)
			if (!lifetime.signal.aborted) attached(task, id)
		} catch (error) {
			if (!lifetime.signal.aborted) message = explain(failure(error), lang)
		} finally {
			busy = false
		}
	}
</script>

<Modal {lang} title={zh ? '附加到同项目任务' : 'Attach to a task in this project'}
	kicker={'PROJECT / ' + file.project_id} locked={busy} {close}>
	<p class="notice">
		<strong><bdi>{file.file.name}</bdi></strong><br/>
		{zh ? '使用同一份原件。可查看目标任务的成员将能下载该文件。' :
			'Reuse the original. Everyone who can view the destination task can download this file.'}
	</p>
	<label class="lookup">
		<Search size={16} aria-hidden="true" />
		<input type="search" value={text} maxlength="400" disabled={busy}
			placeholder={zh ? '搜索本项目任务，或输入 #编号' : 'Find a task by title or #ID'}
			aria-label={zh ? '搜索本项目任务' : 'Search tasks in this project'}
			oncompositionstart={() => { composing = true; clearTimeout(timer) }}
			oncompositionend={(e) => { composing = false; query(e.currentTarget.value) }}
			oninput={(e) => query(e.currentTarget.value)} />
	</label>
	<div class="task-choices" aria-busy={search.isFetching}>
		{#if search.isError}
			<button class="action frame" onclick={() => search.refetch()}>{zh ? '读取任务失败，重试' : 'Could not load tasks. Retry'}</button>
		{:else if waiting}
			<p class="hint" role="status">{zh ? '正在查找任务…' : 'Finding tasks…'}</p>
		{:else}
			{#each search.data?.items ?? [] as task (task.id)}
				<button class="target" disabled={busy || !!used(task)} aria-pressed={task.id === selection}
					onclick={() => (selection = task.id)}>
					<small>#{task.id}</small>
					<bdi>{task.title}</bdi>
					{#if used(task)}<small>{zh ? '已附加' : 'Attached'}</small>
					{:else if task.id === selection}<Check size={17} />{/if}
				</button>
			{:else}
				<p class="hint">{zh ? '找不到匹配的任务。' : 'No matching tasks.'}</p>
			{/each}
		{/if}
	</div>
	{#if (search.data?.pages ?? 1) > 1}
		<Pager {zh} {page} pages={search.data!.pages} disabled={busy || waiting}
			go={(n) => { selection = undefined; page = n }} />
	{/if}
	{#snippet footer()}
		{#if message}<p role="alert" class="issue">{message}</p>{/if}
		<button class="action frame" disabled={busy} onclick={close}>{zh ? '取消' : 'Cancel'}</button>
		<button class="action solid" disabled={waiting || busy || !selected || !!used(selected)} onclick={attach}>
			<Link2 size={16}/>{busy ? (zh ? '正在附加…' : 'Attaching…') : (zh ? '确认附加' : 'Attach file')}
			{#if selected} #{selected.id}{/if}
		</button>
	{/snippet}
</Modal>

<style>
	.notice, .target bdi { overflow-wrap: anywhere; }
	.lookup { display: flex; align-items: center; gap: 8px; margin-block: 12px; }
	.task-choices { max-height: 43dvh; min-height: 5rem; overflow: auto; overscroll-behavior: contain; }
	.target {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) auto;
		align-items: center;
		min-height: 46px;
		width: 100%;
		text-align: start;
		gap: 10px;
		padding: 8px 10px;
		border-bottom: 1px solid var(--dim);
	}
	.target small { font: .78rem var(--mono); color: var(--muted); }
	.target:hover:not(:disabled) { background: var(--paper); }
	.target[aria-pressed='true'] {
		background: color-mix(in srgb,var(--blue) 9%,var(--surface));
		box-shadow: inset 3px 0 var(--blue);
	}
</style>
