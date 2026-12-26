<script lang="ts">
	import Control from '../speech/Control.svelte'
	import McpPicker from './McpPicker.svelte'
	import Clarify from './Clarify.svelte'
	import { deletionPlan } from './evidence'
	import ImageReview from './ImageReview.svelte'
	import ChangeReview from './ChangeReview.svelte'
	import VersionReview from './VersionReview.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import {
		ArrowUp,
		Check,
		ChevronDown,
		FolderOpen,
		Paperclip,
		Pause,
		RotateCw,
		Square,
		X,
	} from '@lucide/svelte'
	import { onDestroy, onMount, tick, untrack } from 'svelte'
	import type { Navigation } from '../core/navigation.svelte'
	import type { AssistantOptions, AssistantProfile, Conversation, ReviewInputWritable } from '@sdk/types.gen'
	import { Failure, type Session } from '../core/session'
	import { models, profiles, unsupported } from './live'
	import { issue, refreshDraft, settings, watchRun } from './api'
	let {
		nav,
		initialDraft,
		consumed,
		session,
		chat,
		zh,
		busy,
		pick,
		drive,
		create,
	}: {
		nav: Navigation
		initialDraft?: string
		consumed: () => void
		session: Session
		chat: Conversation
		zh: boolean
		busy: boolean
		pick: () => void
		drive: () => void
		create: () => void
	} = $props()
	const services = createQuery(() => settings(session))
	let id = $derived(chat.id!)
	let list = $derived(models(services.data))
	let choices = $derived(profiles(services.data, zh))
	let preset = $state(''),
		connection = $state('')
	let manager = $state(false)
	let applied = $state.raw<AssistantProfile>()
	let profile = $derived(
		applied ??
			choices.find((x) => x.id === (preset || services.data?.preferences?.default_profile || 'ask')) ??
			choices[0],
	)
	let options = $derived(profile.options ?? {})
	let nextGroup = $state<boolean>()
	let remotes = $state<string[]>([])
	let group = $derived(nextGroup ?? options.enable_subagents ?? false)
	let nextSearch = $state<AssistantOptions['search_mode']>()
	let policy = $derived(nextSearch ?? options.search_mode ?? 'auto')
	let model = $derived(
		list.find((m) => m.id === (connection || options.connection_id || services.data?.assistant)),
	)
	let last = $derived(chat.turns?.at(-1))
	let running = $derived(last?.status === 'running' ? last.id : undefined)
	let watching = $derived(chat.compacting ? last?.id : running)
	let canCompact = $derived(
		!watching &&
			!!last &&
			!['awaiting_input', 'awaiting_approval', 'paused'].includes(last.status ?? '') &&
			(chat.compactions?.at(-1)?.through ?? 0) < (chat.turns?.length ?? 0),
	)
	let operation = $derived(last?.status === 'awaiting_approval' ? last.result?.pending : undefined)
	let deletion = $derived(operation && deletionPlan(operation))
	let paused = $derived(last?.status === 'paused')
	let retry = $derived(
		last?.status === 'failed' && last.retryable && last.result?.error_code?.startsWith('PROVIDER_'),
	)
	let full = $derived(!running && (chat.turns?.length ?? 0) >= 200)
	let incompatible = $derived(
		!running && model && !model.images && chat.draft_attachments?.some((a) => a.mime?.startsWith('image/')),
	)
	let unsupportedProfile = $derived(
		!running && unsupported({ ...options, search_mode: policy }, !!model?.search),
	)
	let text = $state(untrack(() => initialDraft ?? '')),
		failure = $state(''),
		pending = $state(false),
		lost = $state(false)
	let dialog = $state<HTMLDialogElement>(),
		review = $state<HTMLDialogElement>(),
		box = $state<HTMLTextAreaElement>()
	let edited = $state('')
	let lock = $derived(pending || busy)
	let allow = $derived(
		!lock &&
			text.trim().length > 0 &&
			(!!running || (!!model && !full && !unsupportedProfile && !incompatible)),
	)
	let alive = true
	let lastAttempt: { request: string; token: string } | undefined
	onMount(() => {
		if (initialDraft) {
			fit()
			consumed()
		}
	})
	onDestroy(() => {
		alive = false
	})
	function explain(error: unknown) {
		if (error instanceof Failure) {
			if (error.status === 409)
				return zh
					? '会话已更新，请确认最近的回复再操作。'
					: 'The conversation changed. Check the latest reply before continuing.'
			if (error.status === 429)
				return zh ? '当前任务较多，请稍后重试。' : 'Too many active requests. Try again in a moment.'
			if (error.detail === 'mcp_connection_unavailable')
				return zh
					? '外接工具已停用，请检查当前会话的 MCP 选择。'
					: 'An external server is unavailable. Check your MCP selection.'
			if (error.detail === 'search_required_unavailable')
				return zh
					? '当前连接无法搜索，请更改模型或本轮搜索要求。'
					: 'This connection cannot search. Change the model or search mode.'
			if (error.status === 422)
				return zh
					? '请检查模型是否支持图片，以及附件是否仍可读取。'
					: 'Check image support and attachment availability.'
			if (error.status === 400 || error.status === 403)
				return zh
					? '模型不可用，请检查模型设置或共享状态。'
					: 'Check the selected model and its sharing status.'
			if (error.status === 501)
				return zh
					? '此模板需要暂未接入的工具，请切换模板。'
					: 'This profile requires unavailable tools. Choose another profile.'
		}
		return zh
			? '尚未收到确认，请先核对会话。重试同一条消息不会重复发送。'
			: 'No confirmation. Check the conversation before retrying the same message.'
	}
	function dictate(words: string) {
		const next = text && !/\s$/.test(text) ? text + ' ' + words : text + words
		if (lock || next.length > (running ? 64000 : 12000)) return false
		text = next
		void tick().then(fit)
		return true
	}
	function fit() {
		if (!box) return
		box.style.height = 'auto'
		box.style.height = box.scrollHeight + 2 + 'px'
	}
	async function perform(command: Parameters<typeof issue>[2]) {
		if (lock) return
		const active = id
		pending = true
		failure = ''
		try {
			await issue(session, active, command)
			if (!alive || session.signal.aborted) return
			review?.close()
			if ('steer' in command || 'send' in command) {
				if ('send' in command) {
					nextSearch = undefined
					nextGroup = undefined
				}
				lastAttempt = undefined
				text = ''
				if (box) box.style.height = 'auto'
			}
		} catch (e) {
			if (!alive || session.signal.aborted) return
			failure = explain(e)
			if (e instanceof Failure && [400, 403].includes(e.status)) void services.refetch()
			void refreshDraft(session, active)
		} finally {
			pending = false
		}
	}
	function submit() {
		if (!allow) return
		const message = text.trim()
		const body = running
			? { turn_id: running, message }
			: {
					...options,
					search_mode: policy,
					enable_subagents: group,
					mcp_server_ids: [...remotes],
					message,
					connection_id: model!.id,
					attachment_ids: (chat.draft_attachments ?? []).map((a) => a.id!),
				}
		const request = JSON.stringify(body)
		if (lastAttempt?.request !== request) lastAttempt = { request, token: crypto.randomUUID() }
		const payload = { ...body, request_id: lastAttempt.token }
		void perform(running ? { steer: payload } : { send: payload })
	}
	function decide(decision: ReviewInputWritable['decision']) {
		const body: ReviewInputWritable = { turn_id: last?.id, decision }
		if (operation) body.operation_id = operation.id
		if (decision === 'edit') body.arguments = edited
		void perform({ review: body })
	}
	function onKey(e: KeyboardEvent) {
		if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || e.shiftKey || e.altKey) return
		if (matchMedia('(pointer:coarse)').matches && !e.ctrlKey && !e.metaKey) return
		e.preventDefault()
		submit()
	}
	function pretty(value?: string) {
		if (!value) return '—'
		try {
			return JSON.stringify(
				JSON.parse(value),
				(key, field) => (key === 'preview_jpeg' && typeof field === 'string' ? '[JPEG]' : field),
				2,
			)
		} catch {
			return value
		}
	}
	$effect(() => {
		const turn = watching,
			key = id,
			account = session
		lost = false
		if (!turn) return
		const controller = new AbortController(),
			signal = controller.signal
		let clock: number,
			attempts = 0
		async function listen() {
			if (signal.aborted || account.signal.aborted) return
			try {
				await watchRun(account, key, turn!, signal)
				attempts = 0
				lost = false
			} catch {
				if (signal.aborted || account.signal.aborted) return
				lost = true
				attempts++
				void refreshDraft(account, key)
			}
			if (!signal.aborted && !account.signal.aborted)
				clock = window.setTimeout(listen, Math.min(15000, 600 * 2 ** Math.min(attempts, 5)))
		}
		untrack(() => void listen())
		return () => {
			controller.abort()
			clearTimeout(clock)
		}
	})
	$effect(() => {
		if (!operation) review?.close()
	})
</script>

{#if failure && !review?.open}
	<div class="ar-warning" role="alert">
		{failure}<button class="icon-key" onclick={() => (failure = '')} aria-label={zh ? '关闭' : 'Dismiss'}>
			<X size={15} />
		</button>
	</div>
{/if}
{#if lost}
	<div role="status" class="ar-meta">
		{zh ? '正在重新连接，后台任务继续执行。' : 'Reconnecting. The run continues in the background.'}
	</div>
{/if}
{#if chat.compacting}
	<div class="ar-row ar-waiting">
		<span role="status">
			{zh ? '正在压缩上下文' : 'Summarizing context'} · {chat.compact_progress?.batch ?? 1}/{chat
				.compact_progress?.batches ?? 1}
		</span>
		<button class="action" disabled={lock} onclick={() => perform({ stop: true })}>
			<Square size={13} fill="currentColor" />{zh ? '停止压缩' : 'Stop'}
		</button>
	</div>
	{#if chat.compact_text}<small class="ar-compact-text">{chat.compact_text.slice(-200)}</small>{/if}
{:else if last?.status === 'awaiting_input'}
	{#key last.id}
		<Clarify
			{zh}
			choices={last.result?.choices ?? []}
			{lock}
			onanswer={(answer) => perform({ review: { turn_id: last?.id, decision: 'answer', answer } })}
			onstop={() => perform({ stop: true })}
		/>
	{/key}
{:else if operation}
	<div class="ar-row ar-waiting">
		<strong>{zh ? '等待你审核' : 'Needs review'} · {operation.tool}</strong>
		<button
			class="action solid"
			onclick={() => {
				edited = operation?.arguments ?? ''
				review?.showModal()
			}}
		>
			{zh ? '查看变更' : 'Review changes'}
		</button>
	</div>
{:else if paused}
	<div class="ar-row ar-waiting">
		<span><Pause size={15} />{zh ? '已达到本段预算上限' : 'Segment limit reached'}</span>
		<button class="action" disabled={lock} onclick={() => decide('continue')}>
			{zh ? '继续执行' : 'Continue'}
		</button>
	</div>
{:else if full}
	<div class="ar-row ar-waiting">
		<span>{zh ? '已达到本会话的轮数上限。' : 'This conversation reached its turn limit.'}</span>
		<button class="action" onclick={create}>{zh ? '新建对话' : 'New chat'}</button>
	</div>
{:else}
	{#if retry}
		<div class="ar-row ar-waiting">
			<span>
				{zh ? '模型响应中断，已完成的操作保留。' : 'The model response stopped. Completed changes remain.'}
			</span>
			<button class="action" disabled={lock} onclick={() => decide('retry')}>
				<RotateCw size={15} />{zh ? '重试' : 'Retry'}
			</button>
		</div>
	{/if}
	{#if incompatible || unsupportedProfile}
		<p class="ar-warning">
			{policy === 'required' && !model?.search
				? zh
					? '本轮必须联网，请选择支持搜索的模型或调整本轮策略。'
					: 'This turn needs web search. Select a search-enabled model or change the search mode.'
				: incompatible
					? zh
						? '请选择能读取图片的模型，或移除图片。'
						: 'Choose an image model or remove the images.'
					: zh
						? '模板要求尚未接入的功能，请切换模板。'
						: 'This profile requires unavailable tools. Choose another profile.'}
		</p>
	{/if}
	<div class="ar-composer">
		{#if running || list.length || text}
			<textarea
				rows="1"
				bind:this={box}
				bind:value={text}
				maxlength={running ? 64000 : 12000}
				readonly={pending}
				oninput={fit}
				onkeydown={onKey}
				aria-label={running ? (zh ? '补充指令' : 'Add instruction') : zh ? '发送消息' : 'Message Arona'}
				placeholder={running
					? zh
						? '补充这次任务的要求…'
						: 'Add to the current request…'
					: zh
						? '告诉阿罗娜你想做什么…'
						: 'Message Arona…'}></textarea>
		{/if}
		<div class="ar-row">
			<Control {session} lang={zh ? 'zh-CN' : 'en'} ondictate={dictate} disabled={lock} />
			{#if !running}
				<button
					class="icon-key"
					disabled={lock}
					onclick={pick}
					title={zh ? '添加附件' : 'Attach'}
					aria-label={zh ? '添加附件' : 'Attach'}
				>
					<Paperclip size={17} />
				</button>
				<button
					class="icon-key"
					disabled={lock}
					onclick={drive}
					title={zh ? '从网盘选择' : 'Choose from drive'}
					aria-label={zh ? '从网盘选择' : 'Choose from drive'}
				>
					<FolderOpen size={18} />
				</button>
				{#if services.isPending}
					<small>{zh ? '加载模型…' : 'Loading models…'}</small>
				{:else if !list.length}
					<button class="action" onclick={() => services.refetch()} disabled={services.isFetching}>
						<RotateCw size={15} />{services.isError
							? zh
								? '重试加载模型'
								: 'Reload models'
							: zh
								? '暂无可用模型 · 刷新'
								: 'No model · Refresh'}
					</button>
				{:else}
					<button
						class="ar-profile"
						onclick={() => dialog?.showModal()}
						aria-label={zh ? '选择模板和模型' : 'Choose profile and model'}
					>
						<strong>{profile.name}</strong><span>
							{remotes.length ? 'MCP × ' + remotes.length + ' · ' : ''}{policy === 'required'
								? zh
									? '联网 · '
									: 'Web · '
								: policy === 'off' && model?.search
									? zh
										? '不联网 · '
										: 'Web off · '
									: ''}{model?.name || (zh ? '选择模型' : 'Choose model')}
						</span><ChevronDown size={14} />
					</button>
				{/if}
			{:else}
				<small role="status">
					{last?.result?.stage === 'compacting'
						? zh
							? '正在压缩'
							: 'Summarizing'
						: zh
							? '执行中'
							: 'Working'}
				</small>
				<button
					class="icon-key ar-stop"
					disabled={lock}
					onclick={() => perform({ stop: true })}
					title={zh ? '停止执行' : 'Stop'}
					aria-label={zh ? '停止执行' : 'Stop'}
				>
					<Square size={13} fill="currentColor" />
				</button>
			{/if}
			{#if running || list.length}
				<button
					class="ar-send"
					disabled={!allow}
					onclick={submit}
					title={running ? (zh ? '插话' : 'Steer') : zh ? '发送' : 'Send'}
					aria-label={running ? (zh ? '插话' : 'Steer') : zh ? '发送' : 'Send'}
				>
					<ArrowUp size={19} />
				</button>
			{/if}
		</div>
	</div>
{/if}
<dialog class="ar-modal ar-config" bind:this={dialog} aria-label={zh ? '模板与模型' : 'Profile and model'}>
	<header class="ar-line">
		<strong>{zh ? '本次对话' : 'This conversation'}</strong>
		<button class="icon-key" onclick={() => dialog?.close()} aria-label={zh ? '关闭' : 'Close'}>
			<X size={19} />
		</button>
	</header>
	<label>
		{zh ? '工作模板' : 'Profile'}
		<select
			value={profile.id}
			onchange={(e) => {
				preset = e.currentTarget.value
				applied = undefined
				nextGroup = undefined
				nextSearch = undefined
				connection = ''
			}}
		>
			{#each choices as item (item.id)}<option value={item.id}>{item.name}</option>{/each}
		</select>
	</label>
	<button
		class="action"
		data-scenarios
		onclick={() => {
			dialog?.close()
			manager = true
		}}
	>
		{zh ? '场景、权限与偏好…' : 'Scenarios, permissions and preferences…'}
	</button>
	<p>
		{options.mode !== 'write'
			? zh
				? '只查询和建议，不修改数据。'
				: 'Read and propose changes only.'
			: options.approval === 'review'
				? zh
					? '每次修改前都需要你确认。'
					: 'Review each proposed change.'
				: options.approval === 'unattended'
					? zh
						? '自动执行模板允许的操作，不再逐项询问。'
						: 'Allowed changes run without review.'
					: options.approval === 'auto'
						? zh
							? '普通修改自动执行，删除和通知需确认。'
							: 'Ordinary edits run automatically. Review deletions and notifications.'
						: zh
							? '普通修改自动执行，批量、删除和通知需确认。'
							: 'Review batches, deletions and notifications.'}
	</p>
	{#if options.mode === 'write' && options.write_project_ids?.length}
		<p>{zh ? '只允许修改项目' : 'Changes restricted to projects'} {options.write_project_ids.join(', ')}</p>
	{/if}
	<label>
		{zh ? '模型连接' : 'Model'}
		<select value={model?.id ?? ''} onchange={(e) => (connection = e.currentTarget.value)}>
			<option disabled value="">{zh ? '请选择模型' : 'Choose a model'}</option>
			{#each list as item (item.id)}
				<option value={item.id}>
					{item.name}{item.model && item.model !== item.name ? ' · ' + item.model : ''}{item.shared
						? ' · ' + item.shared
						: ''}
				</option>
			{/each}
		</select>
	</label>
	{#if model}
		<p>
			{model.shared ? (zh ? '共享者 ' : 'Shared by ') + model.shared + ' · ' : ''}{model.images
				? zh
					? '支持文字和图片'
					: 'Text and images'
				: zh
					? '仅支持文字'
					: 'Text only'}
		</p>
	{/if}
	<McpPicker
		{session}
		{zh}
		selected={remotes}
		change={(ids) => (remotes = ids)}
		settings={() => {
			dialog?.close()
			nav.go('/user/settings/ai?tab=mcp')
		}}
	/>
	<label class="ar-delegate">
		<input
			type="checkbox"
			data-delegate
			checked={group}
			onchange={(e) => (nextGroup = e.currentTarget.checked)}
		/>
		{zh ? '本轮允许并行子代理（实验）' : 'Allow subagents this turn (experimental)'}
	</label>
	{#if group}<small>
			{zh
				? '最多 4 项只读调查，可能增加用量。本轮发送后恢复模板设置。'
				: 'Up to four read-only investigations may increase usage. Resets after sending.'}
		</small>{/if}
	{#if model?.search || policy === 'required'}
		<label>
			{zh ? '本轮联网搜索' : 'Web search this turn'}
			<select
				data-search-mode
				value={policy}
				onchange={(e) => (nextSearch = e.currentTarget.value as AssistantOptions['search_mode'])}
			>
				<option value="off">{zh ? '关闭' : 'Off'}</option>
				<option value="auto">{zh ? '由模型按需搜索' : 'Let the model decide'}</option>
				<option value="required" disabled={!model?.search}>
					{zh ? '必须先联网搜索' : 'Require search before answering'}
				</option>
			</select>
		</label>
		<p>
			{model?.search ?? (zh ? '此模型未配置联网搜索。' : 'Search is not configured.')}{zh
				? ' · 搜索词会交给服务商。涉及隐私时请关闭。本轮发送后恢复模板设置。'
				: ' · Queries go to the provider. Turn off for private requests. Resets to your profile after sending.'}
		</p>
	{/if}
	<p>
		{zh
			? '非图片附件只会发送文件名、大小和编号。'
			: 'Only names, sizes and IDs are sent for non-image files.'}
	</p>
	{#if chat.compact_error}<small>
			{zh ? '上次压缩未完成，旧记录已保留。' : 'The last summary failed. Existing records are preserved.'}
			{chat.compact_error}
		</small>{/if}
	{#if canCompact}
		<details>
			<summary>{zh ? '压缩对话上下文' : 'Compact conversation'}</summary>
			<p>
				{zh
					? '使用所选模型总结现有消息，后续请求可以使用摘要。保留完整历史记录与附件。'
					: 'Use this model to summarize prior messages for future requests. The original conversation and files stay intact.'}
			</p>
			<button
				class="action ar-compact"
				disabled={lock || !model}
				onclick={() => {
					if (model) {
						dialog?.close()
						void perform({ compact: model.id })
					}
				}}
			>
				{zh ? '开始压缩' : 'Start summary'}
			</button>
		</details>
	{/if}
	<div class="ar-line">
		<button class="action" disabled={services.isFetching} onclick={() => services.refetch()}>
			<RotateCw size={15} />{zh ? '刷新列表' : 'Refresh'}
		</button>
		<button class="action solid" onclick={() => dialog?.close()}>
			<Check size={16} />{zh ? '完成' : 'Done'}
		</button>
	</div>
</dialog>
<dialog class="ar-modal ar-config" bind:this={review} aria-label={zh ? '审核变更' : 'Review changes'}>
	{#if operation}
		<header class="ar-line">
			<strong>{operation.tool}</strong>
			<button class="icon-key" onclick={() => review?.close()} aria-label={zh ? '关闭' : 'Close'}>
				<X size={19} />
			</button>
		</header>
		{#if failure}<div class="ar-warning" role="alert">{failure}</div>{/if}
		{#if !operation.external && (operation.tool === 'save_project_version' || operation.tool === 'restore_project_version')}
			<VersionReview {operation} {zh} dirty={edited !== operation.arguments} />
		{/if}
		{#if deletion && edited === operation.arguments}
			<p class="ar-warning">
				{zh ? '将移除栏目' : 'Remove column'} <strong>{deletion.title}</strong> · {deletion.count}
				{zh ? '项任务将保留并移至' : 'tasks will be kept and moved to'} <strong>{deletion.to}</strong>{zh
					? '。'
					: '.'}
				{#if deletion.clear}{zh
						? '同时清除该栏目的默认或完成标记。'
						: 'This also clears its default or Done status.'}{/if}
			</p>
		{/if}
		<ChangeReview {operation} {zh} dirty={edited !== operation.arguments} />
		<ImageReview {operation} {zh} dirty={edited !== operation.arguments} />
		<strong>{zh ? '修改前' : 'Before'}</strong>
		<pre>{pretty(operation.before)}</pre>
		<strong>{zh ? '修改后' : 'After'}</strong>
		<pre>{pretty(operation.after)}</pre>
		<label>
			{zh ? '工具参数' : 'Arguments'}<textarea rows="4" bind:value={edited} readonly={lock}></textarea>
		</label>
		<div class="ar-line">
			<button class="action" disabled={lock} onclick={() => decide('reject')}>
				{zh ? '拒绝' : 'Reject'}
			</button>
			{#if edited !== operation.arguments}
				<button class="action" disabled={lock} onclick={() => decide('edit')}>
					{zh ? '更新预览' : 'Update preview'}
				</button>
			{:else}
				<button class="action solid" disabled={lock} onclick={() => decide('approve')}>
					{zh ? '批准执行' : 'Approve'}
				</button>
			{/if}
		</div>
	{/if}
</dialog>

{#if manager}
	{#await import('./ScenarioEditor.svelte')}
		<p class="ar-meta" role="status">{zh ? '正在读取模板…' : 'Loading scenarios…'}</p>
	{:then module}
		<module.default
			{session}
			{zh}
			{nav}
			active={{
				...profile,
				options: { ...options, connection_id: connection || options.connection_id || '' },
			}}
			onapply={(item) => {
				applied = item
				nextGroup = undefined
				nextSearch = undefined
				preset = item.id!
				connection = ''
			}}
			onclose={() => (manager = false)}
		/>
	{:catch}
		<button class="action" onclick={() => (manager = false)}>
			{zh ? '加载失败，返回对话' : 'Could not load. Back to conversation'}
		</button>
	{/await}
{/if}
