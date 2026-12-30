<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { untrack, onDestroy } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import {
		noteOrganizationRead,
		noteOrganizationCreate,
		noteOrganizationControl,
		noteOrganizationApply,
		tcyAiSettings,
	} from '@sdk/sdk.gen'
	import { models } from '../conversations/live'
	import { size } from '../drive/model'
	import Modal from '../drive/Modal.svelte'
	import { publish, record } from './api'
	import { article, isId, type Context, type Article } from './model'
	import Preview from './Preview.svelte'
	let {
		session,
		lang,
		nav,
		note,
		locked,
		close,
		applying = $bindable(false),
	}: Context & { note: Article; locked: boolean; applying: boolean; close: () => void } = $props()
	let zh = $derived(lang === 'zh-CN')
	let canOrganize = $derived(note.role !== 'viewer')
	const life = new AbortController()
	const id = untrack(() => note.id)
	const client = untrack(() => session.client)
	const key = ['notes', 'organization', id]
	const jobQuery = createQuery(() => ({
		queryKey: key,
		enabled: canOrganize,
		queryFn: async ({ signal }) => {
			const { data } = await noteOrganizationRead({ client, path: { id }, signal })
			session.check()
			if (data.job && (data.job.note_id !== id || !isId(data.job.id))) throw new Error('Invalid job')
			return data
		},
		gcTime: 0,
		refetchInterval: ({ state }) =>
			['running', 'queued'].includes(state.data?.job?.status ?? '') ? 1400 : false,
	}))
	const settings = createQuery(() => ({
		queryKey: ['notes', 'models'],
		enabled: canOrganize,
		gcTime: 0,
		queryFn: async ({ signal }) => {
			const { data } = await tcyAiSettings({ client, signal })
			session.check()
			return data
		},
	}))
	let list = $derived(models(settings.data))
	let picked = $state('')
	let connection = $derived(
		picked || settings.data?.cleanup || settings.data?.assistant || list.find((i) => !i.shared)?.id || '',
	)
	let selected = $derived(list.find((i) => i.id === connection))
	let source = $state<'transcript' | 'article'>(
		untrack(() => (note.segment_count ? 'transcript' : 'article')),
	)
	let job = $derived(canOrganize ? jobQuery.data?.job : undefined)
	let active = $derived(job?.status === 'running' || job?.status === 'queued')
	let missing = $derived(source === 'transcript' ? !note.segment_count : !note.content.trim())
	let busy = $state(false),
		error = $state('')
	let checkingArticle = $state(false),
		reviewArticle = $state(false)
	let action = $state<'discard' | 'replace' | 'append'>()
	let revision = $state(0)
	let chosen = $state('')
	let identity = $derived(job?.id + '-' + job?.attempt + '-' + job?.status)
	let outdated = $derived(
		!!action && (chosen !== identity || (action !== 'discard' && revision !== note.revision)),
	)
	let labels = $derived({
		running: zh ? '整理中' : 'Running',
		queued: zh ? '排队中' : 'Queued',
		failed: zh ? '整理失败' : 'Failed',
		interrupted: zh ? '已中断' : 'Interrupted',
		cancelled: zh ? '已取消' : 'Cancelled',
		completed: zh ? '整理完成' : 'Ready',
	})
	function ask(mode: typeof action) {
		if (!canOrganize) return
		chosen = identity
		action = mode
		revision = note.revision
	}
	async function run(command: 'start' | 'discard' | 'cancel' | 'retry' | 'replace' | 'append') {
		if (!canOrganize || busy || jobQuery.isError || outdated) return
		const creating = command === 'start',
			writing = command === 'append' || command === 'replace'
		const job_id = job?.id ?? 0
		if ((creating && (active || missing || !selected || locked)) || (!creating && !job_id)) return
		if (writing && (locked || reviewArticle || revision !== note.revision || job?.status !== 'completed'))
			return
		const expectedRevision = revision
		const result = writing ? job?.result : undefined
		const expectedContent =
			command === 'append' && note.content && result ? `${note.content}\n\n${result}` : result
		const request = { client, signal: life.signal }
		error = ''
		busy = true
		applying = writing
		try {
			await session.cache.cancelQueries({ queryKey: key })
			if (life.signal.aborted || !canOrganize) return
			if (writing) {
				const { data } = await noteOrganizationApply({
					...request,
					path: { id, job_id },
					body: { expected_revision: expectedRevision, mode: command },
				})
				if (life.signal.aborted) return
				await publish(session, article(data, id))
				close()
			} else {
				const { data } = creating
					? await noteOrganizationCreate({
							...request,
							path: { id },
							body: { connection_id: connection, source },
						})
					: await noteOrganizationControl({ ...request, path: { id, job_id }, body: { action: command } })
				session.check()
				if (data.job && (data.job.note_id !== id || !isId(data.job.id))) throw new Error('Invalid job')
				if (!life.signal.aborted) session.cache.setQueryData(key, data)
			}
			action = undefined
		} catch (e) {
			if (life.signal.aborted || session.signal.aborted) return
			const status = (e as { status?: number })?.status
			if (writing && (!status || status === 408 || status >= 500)) {
				action = undefined
				checkingArticle = true
				const articleKey = record(id)
				const checked = await session.cache
					.refetchQueries({ queryKey: articleKey, exact: true }, { throwOnError: true })
					.then(
						() => session.cache.getQueryData<Article>(articleKey),
						() => undefined,
					)
				if (life.signal.aborted || session.signal.aborted) return
				if (checked?.revision === expectedRevision + 1 && checked.content === expectedContent) {
					close()
					return
				}
				reviewArticle = true
				error = zh
					? '未能确认是否已写入，请检查正文后再决定是否重试。'
					: 'Could not confirm the change. Review the article before trying again.'
				return
			}
			if (status === 409 && writing) {
				action = undefined
				void session.cache.invalidateQueries({ queryKey: record(id), exact: true })
			}
			error =
				status === 409
					? zh
						? '正文或任务已更新，请检查后重新操作。'
						: 'Article or job changed. Refresh first.'
					: status === 429
						? zh
							? '当前整理任务较多，请稍后重试。'
							: 'Too many active jobs. Try later.'
						: zh
							? '请求未确认，请核对整理状态。'
							: 'Could not confirm. Check the current job.'
		} finally {
			checkingArticle = false
			busy = false
			applying = false
			if (!life.signal.aborted && !session.signal.aborted) void jobQuery.refetch()
		}
	}
	onDestroy(() => {
		life.abort()
	})
</script>

<Modal
	{lang}
	wide
	title={zh ? '阿罗娜整理' : 'Organize with Arona'}
	kicker={'NOTES / ' + note.id}
	locked={busy}
	{close}
>
	<div class="organize">
		{#if checkingArticle}
			<p role="status">{zh ? '正在核对已保存的正文…' : 'Checking the saved article…'}</p>
		{:else if jobQuery.isError}
			<p role="alert">
				{zh ? '未能读取整理状态，笔记仍可正常编辑。' : 'Could not read the job. Editing remains available.'}
			</p>
			<button class="action frame" onclick={() => jobQuery.refetch()}>
				{localize('sharing.retry', zh ? '重试' : 'Retry')}
			</button>
		{:else if jobQuery.isPending}<p role="status">{zh ? '正在读取整理状态…' : 'Loading…'}</p>
		{:else if action}
			{#if outdated}<p class="issue">
					{zh ? '整理任务或正文已有更新，请返回复核。' : 'The job or article changed. Go back and review it.'}
				</p>{/if}
			<p>
				{action === 'discard'
					? zh
						? '删除这次整理的结果与进度？不会更改原始分段和正文。'
						: 'Discard this job? The original segments and article will stay intact.'
					: action === 'append'
						? zh
							? '确认把整理结果追加到当前正文末尾？已有正文和原始分段都会保留。'
							: 'Append this result to the article? Existing article text and original segments will be retained.'
						: zh
							? '整理结果将替换整篇正文，原始分段保留。确认替换？'
							: 'Replace the entire article? Original segments will be retained.'}
			</p>
			<div class="row">
				<button class="action" disabled={busy} onclick={() => (action = undefined)}>
					{localize('misc.cancel', zh ? '取消' : 'Cancel')}
				</button><button
					class={['action', action === 'append' ? 'solid' : 'danger']}
					disabled={busy || outdated || (action !== 'discard' && locked)}
					onclick={() => {
						if (action) void run(action)
					}}
				>
					{localize('misc.confirm', zh ? '确认' : 'Confirm')}
				</button>
			</div>
		{:else if job}
			<div class="row">
				<strong>{labels[job.status ?? 'failed']} · {job.model}</strong><small>
					{job.source === 'article' ? (zh ? '正文' : 'Article') : zh ? '原始转录' : 'Transcript'} · {size(
						job.processed_bytes,
					)} / {size(job.source_bytes)}
				</small>
			</div>
			{#if active}
				<progress
					aria-label={zh ? '整理进度' : 'Organization progress'}
					max={Math.max(1, job.source_bytes ?? 1)}
					value={job.processed_bytes ?? 0}
				></progress>
				<p class="hint">
					{zh
						? '离开后仍会继续整理。回来可以查看进度或预览结果。'
						: 'The job continues when you leave. Return to check progress or preview the result.'}
				</p>
			{/if}
			<p class="hint">
				{job.completed_steps ?? 0}
				{zh ? '步' : job.completed_steps === 1 ? 'step' : 'steps'} · {job.input_tokens ?? 0}
				{zh ? '输入' : 'input'} / {job.output_tokens ?? 0}
				{zh ? '输出' : 'output'} tokens {job.usage_partial ? '*' : ''}
			</p>
			{#if job.status === 'failed'}<p class="issue">
					{zh ? '上次整理没有完成，请检查连接和模型配置后重试。' : 'Check your model settings and retry.'}
				</p>{/if}
			{#if job.status === 'failed' || job.status === 'interrupted' || job.status === 'cancelled'}
				<p class="hint">
					{zh
						? '已保存的片段会保留。继续整理时，可能会重新发送上次未完成的请求。'
						: 'Saved fragments are retained. The last unfinished request may run again when you resume.'}
				</p>
			{/if}
			{#if job.source === 'article' && job.source_revision && job.source_revision !== note.revision}
				<p class="issue">
					{zh
						? '整理基于早期版本。请先核对最新正文。'
						: 'This result uses an earlier version. Review your current article first.'}
				</p>
			{/if}
			{#if job.source === 'transcript' && job.source_end_id}<small>
					{zh ? '原始转录截至分段' : 'Transcript through segment'} #{job.source_end_id}
				</small>{/if}
			{#if job.result}<div class="result"><Preview {lang} {nav} text={job.result} /></div>{/if}
			<div class="row">
				{#if active}<button class="action frame" disabled={busy} onclick={() => run('cancel')}>
						{zh ? '停止整理' : 'Stop job'}
					</button>
				{:else}
					<button class="action frame" disabled={busy} onclick={() => ask('discard')}>
						{zh ? '删除整理记录' : 'Discard job'}
					</button>
					{#if job.status === 'completed' && job.result}
						<button
							class="action frame"
							disabled={busy || locked || reviewArticle}
							onclick={() => ask('replace')}
						>
							{zh ? '替换正文' : 'Replace'}
						</button>
						<button
							class="action solid"
							disabled={busy || locked || reviewArticle}
							onclick={() => ask('append')}
						>
							{zh ? '追加到正文' : 'Append'}
						</button>
					{:else}<button class="action solid" disabled={busy || locked} onclick={() => run('retry')}>
							{zh ? '继续整理' : 'Resume from checkpoint'}
						</button>{/if}
				{/if}
			</div>
		{:else}
			<label class="field">
				{zh ? '整理内容' : 'Source'}<select disabled={busy} bind:value={source}>
					<option value="article">{zh ? '已保存的正文' : 'Saved article'}</option><option value="transcript">
						{zh ? '整篇原始转录' : 'All transcript segments'}
					</option>
				</select>
			</label>
			<label class="field">
				{zh ? '语言模型' : 'Language model'}<select
					value={connection}
					disabled={busy || settings.isPending}
					onchange={(e) => (picked = e.currentTarget.value)}
				>
					<option value="">{zh ? '请选择模型' : 'Choose model'}</option>
					{#each list as model}<option value={model.id}>
							{model.name} · {model.model}{model.shared ? ' · ' + model.shared : ''}
						</option>{/each}
				</select>
			</label>
			<p class="hint">
				{zh
					? '所选内容会发送到此模型。整理结果生成后，先预览，再决定追加或替换正文。'
					: 'Sends the selected content to this model. Preview the result before appending or replacing.'}
			</p>
			{#if note.shared}
				<p class="hint">
					{localize(
						'notes.speech.personal',
						zh
							? '整理进度和预览仅你可见。将结果写入正文后，有权访问笔记的成员可以查看。'
							: 'Only you can see your progress and preview. Members can see the result once you add it to the article.',
					)}
				</p>
			{/if}
			<div class="row">
				{#if !selected}<button class="action frame" onclick={() => nav.go('/user/settings/ai')}>
						{zh ? '设置模型' : 'Configure models'}
					</button>{/if}
				<button
					class="action solid"
					disabled={busy || missing || !selected || locked}
					onclick={() => run('start')}
				>
					{zh ? '开始整理' : 'Start job'}
				</button>
			</div>
		{/if}
		{#if locked && !applying}<p class="hint">
				{zh ? '请先结束录音并确认正文保存。' : 'Stop recording and save the article first.'}
			</p>{/if}
		{#if error}<p role="alert" class="issue">{error}</p>{/if}
		{#if reviewArticle}<button class="action solid" onclick={close}>
				{zh ? '检查正文' : 'Review article'}
			</button>{/if}
	</div>
</Modal>

<style>
	.organize {
		display: grid;
		gap: 14px;
		min-width: 0;
		grid-template-columns: minmax(0, 1fr);
	}
	.row {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	.result {
		display: flex;
		flex-direction: column;
		max-height: 45dvh;
		border: 1px solid var(--line);
	}
</style>
