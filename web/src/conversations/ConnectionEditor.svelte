<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { ArrowDown, ArrowUp, KeyRound, Plus, Trash2, X } from '@lucide/svelte'
	import { untrack, onMount, tick } from 'svelte'
	import SearchProbe from './SearchProbe.svelte'
	import ModelList from './ModelList.svelte'
	import { connectionEndpoint, workspaceEndpoint, type Region } from './connection-endpoint'
	import type { Connection, ShareControl, SpeechProvider, SpeechOptions } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import {
		canDiscardConnection,
		channel,
		closeModal,
		connectionDraft,
		fallbackKeyLimit,
		modal,
		presets,
		savedFallbackKeys,
		temporaryConnection,
		type ConnectionForm,
		type Entry,
	} from './model-settings'
	let {
		session,
		nav,
		zh,
		draft,
		fields,
		source,
		control,
		reviewedRevision,
		busy,
		error,
		shareNotice,
		saveBlocked,
		onrefresh,
		onclose,
		onkeep,
		onsave,
	}: {
		session: Session
		nav: Navigation
		zh: boolean
		draft: Entry
		fields?: Pick<ConnectionForm, 'words' | 'input'>
		source?: Connection
		control?: ShareControl
		reviewedRevision?: string
		busy: boolean
		error: string
		shareNotice: string
		saveBlocked: boolean
		onrefresh?: () => void
		onclose: () => void
		onkeep?: (form: ConnectionForm) => void
		onsave: (item: Entry) => void
	} = $props()
	let form = $state<Entry>(untrack(() => ({ ...draft })))
	let speech = $state<SpeechOptions>(untrack(() => ({ ...draft.speech })))
	let words = $state(untrack(() => fields?.words ?? draft.speech?.hotwords?.join('\n') ?? ''))
	let input = $state(
		untrack(
			() =>
				fields?.input ??
				(draft.input_types?.includes('image') ? 'image' : draft.input_types?.length ? 'text' : ''),
		),
	)
	let list = $state.raw<SpeechProvider[]>([]),
		failed = $state(false)
	let voice = $derived(form.kind === 'transcription')
	let current = $derived(form.id === source?.id)
	let copying = $derived(!!form.copy_key_from)
	let models = $derived(list.flatMap((p) => (p.models ?? []).map((model) => ({ model, provider: p }))))
	let realtimePreset = $derived(
		form.protocol === 'openai-realtime'
			? models.find(
					({ model, provider }) =>
						provider.id === 'openai' && model.protocol === form.protocol && model.id === form.model?.trim(),
				)?.model
			: undefined,
	)
	const endpointOf = (value?: string) => value?.trim().replace(/\/+$/, '') ?? ''
	function aliyunRegions(base?: string) {
		const beijing = endpointOf(base)
		const singapore = beijing.replace(
			/^(wss|https):\/\/dashscope\.aliyuncs\.com\//,
			'$1://dashscope-intl.aliyuncs.com/',
		)
		return beijing !== singapore ? { beijing, singapore } : undefined
	}
	let regional = $derived(
		aliyunRegions(
			models.find(({ provider, model }) => provider.id === 'aliyun' && model.protocol === form.protocol)
				?.model.base_url,
		),
	)
	let endpoint = $derived(endpointOf(form.base_url))
	let workspaceRequired = $derived(voice && endpoint.includes('{workspace_id}'))
	let dedicated = $derived<Region | undefined>(
		regional && endpoint === workspaceEndpoint(regional.beijing, 'beijing')
			? 'beijing'
			: regional && endpoint === workspaceEndpoint(regional.singapore, 'singapore')
				? 'singapore'
				: undefined,
	)
	let region = $derived(
		endpoint === regional?.beijing
			? 'beijing'
			: endpoint === regional?.singapore
				? 'singapore'
				: dedicated
					? 'workspace'
					: 'custom',
	)
	const keyHosts = new Map([
		['aliyun', 'bailian.console.aliyun.com'],
		['volcengine', 'console.volcengine.com'],
		['mimo', 'platform.xiaomimimo.com'],
		['openai', 'platform.openai.com'],
		['elevenlabs', 'elevenlabs.io'],
		['soniox', 'console.soniox.com'],
	])
	let keyURL = $derived.by(() => {
		if (!voice || !endpoint) return
		const active = models.find(
			({ model, provider }) =>
				model.protocol === form.protocol &&
				(endpoint === endpointOf(model.base_url) || (provider.id === 'aliyun' && region !== 'custom')),
		)
		const provider = active?.provider
		const host = keyHosts.get(provider?.id ?? '')
		if (!host || !provider?.key_url) return
		try {
			const url = new URL(provider.key_url)
			if (
				url.protocol === 'https:' &&
				url.host === host &&
				!url.username &&
				!url.password &&
				!url.search &&
				!url.hash
			)
				return url.href
		} catch {
			return
		}
	})
	let requestURL = $derived(connectionEndpoint(form, speech.workspace_id))
	let endpointInput = $state<HTMLInputElement>()
	const keyTarget = () =>
		JSON.stringify([form.protocol, endpointOf(form.base_url), speech.workspace_id ?? '', speech.app_id ?? ''])
	let currentKeyTarget = $derived(keyTarget())
	let typedKeyTarget = untrack(keyTarget)
	$effect(() => {
		if (voice && form.api_key && typedKeyTarget !== currentKeyTarget) forgetKey()
	})
	let changedKeyRoute = $derived(
		source &&
			(source.base_url !== endpoint ||
				(voice &&
					(source.protocol !== form.protocol ||
						(speech.workspace_id ?? '') !== (source.speech?.workspace_id ?? '') ||
						(speech.app_id ?? '') !== (source.speech?.app_id ?? ''))) ||
				(!current && form.protocol !== source.protocol)),
	)
	let preserve = $derived(source?.has_key && !changedKeyRoute)
	let needsKey = $derived(current && source?.has_key && changedKeyRoute)
	let savedBackups = $derived(current ? savedFallbackKeys(source) : [])
	let changedBackupRoute = $derived(changedKeyRoute || (source && form.protocol !== source.protocol))
	let fallbackKeys = $derived(form.fallback_keys ?? [])
	let changedBackups = $derived(
		fallbackKeys.length !== savedBackups.length ||
			fallbackKeys.some((key, index) => key.id !== savedBackups[index]?.id || !!key.api_key),
	)
	let fallbackTarget = untrack(keyTarget)
	let addBackupButton = $state<HTMLButtonElement>()
	$effect(() => {
		const target = currentKeyTarget
		if (!voice && target !== fallbackTarget) {
			fallbackTarget = target
			form.fallback_keys = savedBackups.length ? (changedBackupRoute ? [] : savedBackups) : undefined
			approvedRevision = undefined
		}
	})
	let approvedRevision = $state<string>()
	let reviewKey = $derived(
		!!(reviewedRevision && current && ((source?.has_key && form.api_key) || changedBackups)),
	)
	let blocked = $derived(busy || saveBlocked || (reviewKey && reviewedRevision !== approvedRevision))
	const snapshot = () => connectionDraft(form, speech, words, input)
	const initial = untrack(snapshot)
	let keeping = $state(false)
	let keepToggle = $state<HTMLButtonElement>()
	let keepCancel = $state<HTMLButtonElement>()
	let dirty = $derived(!!fields || snapshot() !== initial)
	function forgetKey() {
		form.api_key = ''
		approvedRevision = undefined
	}
	async function addBackup() {
		if (fallbackKeys.length >= fallbackKeyLimit) return
		const id = crypto.randomUUID()
		form.fallback_keys = [...fallbackKeys, { id }]
		approvedRevision = undefined
		await tick()
		document.getElementById('ar-backup-' + id)?.focus()
	}
	function moveBackup(index: number, step: number) {
		const next = index + step
		if (next < 0 || next >= fallbackKeys.length) return
		const keys = [...fallbackKeys]
		const key = keys[index]
		keys[index] = keys[next]
		keys[next] = key
		form.fallback_keys = keys
		approvedRevision = undefined
	}
	async function removeBackup(index: number) {
		form.fallback_keys = fallbackKeys.filter((_, n) => n !== index)
		approvedRevision = undefined
		const next = form.fallback_keys[index] ?? form.fallback_keys.at(-1)
		await tick()
		if (next) document.getElementById('ar-backup-' + next.id)?.focus()
		else addBackupButton?.focus()
	}
	function selectRegion(event: Event & { currentTarget: HTMLSelectElement }) {
		const choice = event.currentTarget.value
		if (choice === 'custom') {
			event.currentTarget.value = region
			endpointInput?.focus()
			endpointInput?.select()
			return
		}
		if (!regional || (choice !== 'beijing' && choice !== 'singapore')) return
		setAddress(regional[choice])
	}
	function setAddress(next: string) {
		if (next !== endpoint) forgetKey()
		form.base_url = next
	}
	function selectWorkspace(choice: Region) {
		if (regional) setAddress(workspaceEndpoint(regional[choice], choice))
	}
	function leave(physical: boolean) {
		return !busy && canDiscardConnection(dirty, zh, physical)
	}
	async function toggleKeep(next: boolean) {
		keeping = next
		await tick()
		if (keeping === next) (next ? keepCancel : keepToggle)?.focus()
	}
	function dismiss(event: Event) {
		if (keeping) void toggleKeep(false)
		else if (leave(false)) closeModal(event, onclose)
	}
	function keep() {
		if (busy || !onkeep || !dirty) return
		const raw = $state.snapshot(form)
		if (voice) raw.speech = $state.snapshot(speech)
		onkeep(temporaryConnection({ draft: raw, words, input }))
	}
	onMount(() => {
		if (voice)
			void presets(session)
				.then((data) => (list = data))
				.catch(() => (failed = true))
		return nav.guard(leave)
	})
	function preset(value: string) {
		if (value === '') return
		const active = models[Number(value)]
		if (!active) return
		const { model, provider } = active
		if (!channel('transcription').includes(model.protocol as Entry['protocol'])) return
		const defaults = aliyunRegions(model.base_url)
		const sameProvider = provider.id === speech.provider
		const workspace = speech.workspace_id
		const targetWorkspace =
			sameProvider && provider.id === 'aliyun' && dedicated && defaults
				? workspaceEndpoint(defaults[dedicated], dedicated)
				: undefined
		const sameEndpoint =
			!!endpoint &&
			(endpoint === endpointOf(model.base_url) ||
				(provider.id === 'aliyun' && endpoint === defaults?.singapore) ||
				endpoint === targetWorkspace)
		if (sameEndpoint && form.protocol === model.protocol && speech.provider === provider.id) {
			const previous = models.find(
				({ model: item, provider: source }) => source.id === provider.id && item.id === form.model,
			)
			if (previous?.model.name === form.name) form.name = model.name
			form.model = model.id
			return
		}
		forgetKey()
		form.model = model.id
		form.base_url =
			targetWorkspace ??
			(provider.id === 'aliyun' && sameProvider && region === 'singapore'
				? defaults?.singapore
				: undefined) ??
			model.base_url
		form.protocol = model.protocol as Entry['protocol']
		form.name = model.name
		speech = { provider: provider.id, ...(targetWorkspace ? { workspace_id: workspace } : {}) }
		words = ''
	}
	function submit(e: SubmitEvent) {
		e.preventDefault()
		if (blocked || keeping || !form.id) return
		if (voice && form.api_key && typedKeyTarget !== currentKeyTarget) forgetKey()
		const body: Entry = { ...form, name: form.name?.trim(), model: form.model?.trim() }
		if (voice) {
			body.speech = {
				...speech,
				hotwords: words
					.split('\n')
					.map((w) => w.trim())
					.filter(Boolean),
			}
		} else {
			body.input_types = input === 'image' ? ['text', 'image'] : input === 'text' ? ['text'] : []
			if (changedBackups) {
				body.fallback_keys = fallbackKeys.map(({ id, api_key }) => (api_key ? { id, api_key } : { id }))
			} else delete body.fallback_keys
		}
		if (body.api_key || !preserve) delete body.copy_key_from
		onsave(body)
	}
</script>

{#snippet workspaceField(required: boolean)}
	<label>
		{zh ? '工作空间 ID' : 'Workspace ID'}
		<input {required} maxlength="100" bind:value={speech.workspace_id} />
	</label>
{/snippet}

<dialog
	class="ar-ui-dialog"
	{@attach modal}
	aria-labelledby="ar-editor-title"
	oncancel={(e) => {
		e.preventDefault()
		dismiss(e)
	}}
>
	<form onsubmit={submit} autocomplete="off">
		<header>
			<h2 id="ar-editor-title">
				{current
					? zh
						? '编辑连接'
						: 'Edit connection'
					: source
						? zh
							? '复制连接'
							: 'Copy connection'
						: zh
							? '添加连接'
							: 'Add connection'}
			</h2>
			<button
				class="icon-key"
				type="button"
				disabled={busy}
				aria-label={localize('misc.close', zh ? '关闭' : 'Close')}
				onclick={dismiss}
			>
				<X size={20} />
			</button>
		</header>
		<div class="ar-dialog-body">
			<fieldset disabled={busy} class="ar-ui-fields">
				{#if voice}
					<label class="ar-wide">
						{zh ? '使用服务商预设' : 'Provider preset'}
						<select data-preset onchange={(e) => preset(e.currentTarget.value)}>
							<option value="">{zh ? '自定义连接' : 'Custom connection'}</option>
							{#each models as row, i}<option value={i}>{row.provider.name} · {row.model.id}</option>{/each}
						</select>
						<small>
							{failed
								? zh
									? '预设暂时无法读取，可以手动填写。'
									: 'Presets unavailable. Enter the connection manually.'
								: zh
									? '在同一服务地址和协议下切换模型会保留识别选项。'
									: 'Changing models at the same endpoint and protocol keeps your recognition options.'}
						</small>
					</label>
				{/if}
				<label>
					{zh ? '连接名称' : 'Connection name'}<input
						name="name"
						required
						maxlength="100"
						bind:value={form.name}
					/>
				</label>
				<label>
					{zh ? '请求协议' : 'Protocol'}
					<select bind:value={form.protocol}>
						{#each channel(form.kind!) as protocol}<option value={protocol}>{protocol}</option>{/each}
					</select>
				</label>
				{#if voice && regional && (speech.provider === 'aliyun' || region !== 'custom')}
					<label class="ar-wide">
						{zh ? '阿里云服务地域' : 'Alibaba Cloud region'}
						<select data-aliyun-region value={region} onchange={selectRegion}>
							<option value="beijing">{zh ? '中国内地（北京）' : 'China (Beijing)'}</option>
							<option value="singapore">{zh ? '国际（新加坡）' : 'International (Singapore)'}</option>
							{#if dedicated}<option value="workspace">
									{zh ? '专属工作空间' : 'Dedicated workspace'}
								</option>{/if}
							<option value="custom">{zh ? '自定义地址' : 'Custom endpoint'}</option>
						</select>
						<small>{zh ? '不同地域使用各自的 API 密钥。' : 'Use the API key for the selected region.'}</small>
					</label>
					<details class="ar-wide">
						<summary>{zh ? '专属工作空间地址' : 'Dedicated workspace endpoint'}</summary>
						<div class="ar-workspace-regions">
							<button class="action" type="button" onclick={() => selectWorkspace('beijing')}>
								{zh ? '使用北京专属工作空间地址' : 'Use a Beijing workspace endpoint'}
							</button>
							<button class="action" type="button" onclick={() => selectWorkspace('singapore')}>
								{zh ? '使用新加坡专属工作空间地址' : 'Use a Singapore workspace endpoint'}
							</button>
						</div>
					</details>
				{/if}
				{#if workspaceRequired}{@render workspaceField(true)}{/if}
				<label class="ar-wide">
					{zh ? '接口基础地址' : 'API base URL'}
					<input
						name="endpoint"
						required
						placeholder={voice ? 'wss://…' : 'https://…/v1'}
						autocapitalize="off"
						spellcheck="false"
						bind:this={endpointInput}
						bind:value={form.base_url}
					/>
				</label>
				{#if requestURL}
					<dl class="ar-wide ar-request-address">
						<dt>{zh ? '请求地址' : 'Request endpoint'}</dt>
						<dd><code data-request-endpoint>{requestURL}</code></dd>
					</dl>
				{/if}
				<label>
					{zh ? '模型 ID' : 'Model ID'}<input
						name="model"
						required
						maxlength="150"
						bind:value={form.model}
						autocapitalize="off"
						spellcheck="false"
					/>
				</label>
				<label>
					{voice ? (zh ? 'API 密钥' : 'API key') : zh ? '主 API 密钥' : 'Primary API key'}<input
						name="api_key"
						type="password"
						placeholder={preserve ? (zh ? '留空保留现有密钥' : 'Blank keeps saved key') : ''}
						required={!!needsKey || (!preserve && fallbackKeys.length > 0)}
						autocomplete="new-password"
						value={form.api_key ?? ''}
						oninput={(e) => {
							typedKeyTarget = keyTarget()
							form.api_key = e.currentTarget.value
							approvedRevision = undefined
						}}
					/>
				</label>
				{#if keyURL}
					<div class="ar-wide">
						<a href={keyURL} target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">
							{zh ? '获取 API 密钥' : 'Get an API key'}
						</a>
					</div>
				{/if}
				{#if !voice || ['openai-transcription', 'openai-audio', 'gemini'].includes(form.protocol ?? '')}
					<ModelList
						{form}
						{session}
						{zh}
						{busy}
						from={preserve && copying && !form.api_key ? source?.id : undefined}
						onpick={(id) => (form.model = id)}
						{input}
						onapply={(hints) => {
							if (hints.context) form.context_window = hints.context
							if (hints.output) form.max_output_tokens = hints.output
							if (hints.input) input = hints.input
						}}
					/>
				{/if}
				{#if preserve && copying}
					<p class="ar-wide">
						<KeyRound size={15} />
						{zh
							? '保持相同地址和协议并将主密钥留空，即可复制原连接的主密钥。'
							: 'Keep the same endpoint and protocol and leave the primary key blank to copy it.'}
					</p>
				{:else if needsKey}
					<p class="ar-warning ar-wide">
						{zh ? '凭据目标已更改，必须重新填写密钥。' : 'The destination changed. Enter a new key.'}
					</p>
				{/if}
				{#if !voice}
					<section class="ar-wide ar-backup-keys" aria-labelledby="ar-backup-title">
						<h3 id="ar-backup-title">{zh ? '备用 API 密钥' : 'Backup API keys'}</h3>
						<p>
							{zh
								? '新会话从主密钥开始。遇到认证失败、余额不足或限流时，会按顺序尝试其他密钥，并在该会话中沿用成功的密钥。'
								: 'New chats start with the primary key. If the provider rejects authentication, requires payment, or rate-limits a request, Astering tries the other keys in order and keeps using the working key in that chat.'}
						</p>
						{#if changedBackupRoute && savedBackups.length}
							<p class="ar-warning">
								{zh
									? '更改地址或协议会在保存时移除原有备用密钥。可在下方重新添加。'
									: 'Saving a new address or protocol removes the old backup keys. Add keys for the new configuration below.'}
							</p>
						{/if}
						{#if fallbackKeys.length}
							<ol>
								{#each fallbackKeys as key, index (key.id)}
									{const saved = $derived(savedBackups.some((row) => row.id === key.id))}
									<li>
										<label>
											{zh ? `备用密钥 ${index + 1}` : `Backup key ${index + 1}`}
											{#if saved}<small>{zh ? '已保存' : 'Saved'}</small>{/if}
											<input
												id={'ar-backup-' + key.id}
												type="password"
												autocomplete="new-password"
												autocapitalize="off"
												spellcheck="false"
												maxlength="4096"
												required={!saved}
												placeholder={saved ? (zh ? '留空保留现有密钥' : 'Blank keeps saved key') : ''}
												value={key.api_key ?? ''}
												oninput={(e) => {
													key.api_key = e.currentTarget.value
													approvedRevision = undefined
												}}
											/>
										</label>
										<div class="ar-backup-actions">
											<button
												class="action"
												type="button"
												aria-label={zh ? `上移备用密钥 ${index + 1}` : `Move backup key ${index + 1} up`}
												aria-disabled={index === 0}
												onclick={() => moveBackup(index, -1)}
											>
												<ArrowUp size={16} aria-hidden="true" />
											</button>
											<button
												class="action"
												type="button"
												aria-label={zh ? `下移备用密钥 ${index + 1}` : `Move backup key ${index + 1} down`}
												aria-disabled={index === fallbackKeys.length - 1}
												onclick={() => moveBackup(index, 1)}
											>
												<ArrowDown size={16} aria-hidden="true" />
											</button>
											<button
												class="action issue"
												type="button"
												aria-label={zh ? `移除备用密钥 ${index + 1}` : `Remove backup key ${index + 1}`}
												onclick={() => removeBackup(index)}
											>
												<Trash2 size={16} aria-hidden="true" />
											</button>
										</div>
									</li>
								{/each}
							</ol>
						{/if}
						<button
							class="action"
							type="button"
							bind:this={addBackupButton}
							disabled={fallbackKeys.length >= fallbackKeyLimit}
							onclick={addBackup}
						>
							<Plus size={16} aria-hidden="true" />{zh ? '添加备用密钥' : 'Add backup key'}
						</button>
						{#if fallbackKeys.length >= fallbackKeyLimit}
							<small>{zh ? '每条连接最多 7 个备用密钥。' : 'Up to 7 backup keys per connection.'}</small>
						{/if}
					</section>
				{/if}
				{#if voice}
					{#if form.protocol === 'mimo-asr'}
						<label class="ar-switch">
							<input
								type="checkbox"
								checked={form.non_streaming}
								onchange={(e) => (form.non_streaming = e.currentTarget.checked)}
							/>
							{zh ? '使用非流式回复' : 'Disable streaming'}
						</label>
					{/if}
					<label>
						{zh ? '语言提示' : 'Language hint'}<input
							placeholder="auto"
							maxlength="35"
							bind:value={speech.language}
						/>
					</label>
					<label class="ar-switch">
						<input
							type="checkbox"
							checked={speech.disabled}
							onchange={(e) => (speech.disabled = e.currentTarget.checked)}
						/>{zh ? '禁用此连接并解除其默认设置' : 'Disable and clear matching defaults'}
					</label>
					{#if form.protocol === 'openai-realtime'}
						<label>
							{zh ? '转录延迟' : 'Transcript delay'}
							<select
								value={speech.delay ?? ''}
								onchange={(e) =>
									(speech.delay = (e.currentTarget.value || undefined) as SpeechOptions['delay'])}
							>
								<option value="">{zh ? '服务商默认' : 'Provider default'}</option>
								{#each ['minimal', 'low', 'medium', 'high', 'xhigh'] as level}<option value={level}>
										{level}
									</option>{/each}
							</select>
						</label>
					{/if}
					{#if !realtimePreset || realtimePreset.prompt || realtimePreset.hotwords}<details class="ar-wide">
							<summary>{zh ? '热词与识别选项' : 'Vocabulary & recognition options'}</summary>
							<div class="ar-ui-fields">
								{#if !realtimePreset || realtimePreset.prompt}<label class="ar-wide">
										{zh ? '识别提示' : 'Prompt'}<textarea maxlength="8000" bind:value={speech.prompt}
										></textarea>
									</label>{/if}
								{#if !realtimePreset || realtimePreset.hotwords}<label>
										{zh ? '热词，每行一个' : 'Hotwords, one per line'}<textarea bind:value={words}></textarea>
									</label>{/if}
								{#if !realtimePreset}
									<label>
										{zh ? '词表 ID · 可选' : 'Vocabulary ID · optional'}<input
											maxlength="200"
											bind:value={speech.vocabulary_id}
										/>
									</label>
									{#if !workspaceRequired}{@render workspaceField(false)}{/if}
									<label>
										{zh ? '应用 ID' : 'App ID'}<input maxlength="200" bind:value={speech.app_id} />
									</label>
									<label>
										{zh ? '服务资源 ID' : 'Resource ID'}<input
											maxlength="200"
											bind:value={speech.resource_id}
										/>
									</label>
								{/if}
							</div>
						</details>{/if}
				{:else}
					<label>
						{zh ? '可用输入' : 'Input types'}
						<select data-model-input bind:value={input}>
							<option value="">{zh ? '自动判断' : 'Automatic'}</option><option value="text">
								{zh ? '仅文字' : 'Text'}
							</option><option value="image">{zh ? '文字与图片' : 'Text and images'}</option>
						</select>
					</label>
					<label class="ar-switch">
						<input
							type="checkbox"
							checked={form.non_streaming}
							onchange={(e) => (form.non_streaming = e.currentTarget.checked)}
						/>{zh ? '使用非流式回复' : 'Disable streaming'}
					</label>
					<details class="ar-wide">
						<summary>{zh ? '上下文、输出与压缩' : 'Context, output & compaction'}</summary>
						<div class="ar-ui-fields">
							<label>
								{zh ? '上下文容量' : 'Context window'}<input
									type="number"
									min="0"
									max="9007199254740991"
									placeholder="0"
									data-model-context
									bind:value={form.context_window}
								/>
							</label>
							<label>
								{zh ? '输出上限' : 'Max output tokens'}<input
									type="number"
									min="0"
									max="9007199254740991"
									placeholder="0"
									data-model-output
									bind:value={form.max_output_tokens}
								/>
							</label>
							<label>
								{zh ? '输出参数' : 'Output parameter'}
								<select
									value={form.output_token_field ?? ''}
									onchange={(e) =>
										(form.output_token_field = e.currentTarget.value as Entry['output_token_field'])}
								>
									<option value="">{zh ? '自动' : 'Automatic'}</option><option>max_tokens</option><option>
										max_completion_tokens
									</option>
								</select>
							</label>
							<label>
								{zh ? '自动压缩阈值' : 'Auto-compact threshold'}<input
									type="number"
									min="0"
									max="9007199254740991"
									placeholder="0"
									disabled={form.disable_auto_compact}
									bind:value={form.auto_compact_tokens}
								/>
							</label>
							<small class="ar-wide">
								{zh
									? '单位为 token，0 表示使用默认策略。'
									: 'Values are in tokens. Zero uses the default policy.'}
							</small>
							<label class="ar-switch ar-wide">
								<input
									type="checkbox"
									checked={form.disable_auto_compact}
									onchange={(e) => (form.disable_auto_compact = e.currentTarget.checked)}
								/>{zh ? '禁用自动压缩' : 'Disable automatic compaction'}
							</label>
						</div>
					</details>
					<details class="ar-wide">
						<summary data-search-config>{zh ? '联网搜索配置' : 'Web search configuration'}</summary>
						<div class="ar-ui-fields">
							<label>
								{zh ? '搜索协议' : 'Search protocol'}
								<select
									data-search-protocol
									value={form.web_search_protocol ?? ''}
									onchange={(e) =>
										(form.web_search_protocol = e.currentTarget.value as Entry['web_search_protocol'])}
								>
									<option value="">{zh ? '关闭' : 'Off'}</option><option>
										deepseek
									</option>{#each channel('chat') as p}<option value={p}>{p}</option>{/each}
								</select>
							</label>
							<label>
								{zh ? '搜索模型' : 'Search model'}<input maxlength="150" bind:value={form.web_search_model} />
							</label>
							<label class="ar-wide">
								{zh ? '搜索地址 · 仅限同源' : 'Search base URL · same origin only'}<input
									bind:value={form.web_search_base_url}
								/>
							</label>
							{#if form.web_search_protocol}<SearchProbe
									{session}
									{zh}
									{form}
									preserve={!!preserve}
									{busy}
								/>{/if}
						</div>
					</details>
				{/if}
			</fieldset>
			{#if control?.count}
				{#key reviewedRevision}
					<label class="ar-switch ar-warning">
						<input type="checkbox" required />
						{zh
							? `已共享给 ${control.count} 人。除更名和轮换密钥外，修改配置会撤销现有共享。我已了解。`
							: `Shared with ${control.count}. I understand edits revoke grants except renaming or rotating keys.`}
					</label>
				{/key}
			{/if}
		</div>
		{#if reviewKey && !saveBlocked}
			<label class="ar-switch ar-warning ar-key-replacement">
				<input
					data-key-replacement
					type="checkbox"
					required
					disabled={busy}
					checked={approvedRevision === reviewedRevision}
					onchange={(e) => (approvedRevision = e.currentTarget.checked ? reviewedRevision : undefined)}
				/>
				<span>
					{#if changedBackups}
						{zh
							? '设置已在别处保存。我确认把这些密钥更改应用到最新设置。'
							: 'Settings changed elsewhere. I agree to apply these key changes to the latest settings.'}
					{:else}
						{zh
							? '设置已在别处保存。我确认替换服务器上的最新密钥。'
							: 'Settings changed elsewhere. I agree to replace the latest saved key.'}
					{/if}
					{#if preserve && !changedBackups}
						{zh ? '如需沿用，请清空密钥栏。' : 'To keep it, clear the key field.'}
					{/if}
				</span>
			</label>
		{/if}
		{#if shareNotice}<p class="ar-warning ar-key-replacement" role="status">{shareNotice}</p>{/if}
		{#if error}<p class="issue" role="alert">{error}</p>{/if}
		{#if keeping}<p class="ar-warning ar-key-replacement" role="status">
				{zh
					? '只在当前设置页保留草稿，离开、刷新或切换账号后会清除。API 密钥和含凭据或参数的地址不会暂存。'
					: 'Keep this draft on the current settings page. Leaving, reloading or switching accounts clears it. API keys and URLs containing credentials or parameters are left out.'}
			</p>{/if}
		<footer>
			{#if keeping}
				<button class="action" type="button" bind:this={keepCancel} onclick={() => toggleKeep(false)}>
					{zh ? '继续当前编辑' : 'Keep editing'}
				</button>
				<button class="action primary" type="button" data-confirm-keep onclick={keep}>
					{zh ? '暂存于此页' : 'Keep on this page'}
				</button>
			{:else}
				{#if onrefresh}
					<button class="action" type="button" disabled={busy} onclick={onrefresh}>
						{zh ? '刷新设置' : 'Refresh settings'}
					</button>
				{/if}
				{#if onkeep && dirty}
					<button
						type="button"
						class="action"
						data-keep-connection
						bind:this={keepToggle}
						disabled={busy}
						onclick={() => toggleKeep(true)}
					>
						{zh ? '暂存草稿' : 'Keep as draft'}
					</button>
				{/if}
				<button type="button" class="action" disabled={busy} onclick={dismiss}>
					{localize('misc.cancel', zh ? '取消' : 'Cancel')}
				</button>
				<button data-connection-save class="action primary" type="submit" disabled={blocked}>
					{busy ? localize('misc.saving', zh ? '正在保存…' : 'Saving…') : zh ? '保存连接' : 'Save connection'}
				</button>
			{/if}
		</footer>
	</form>
</dialog>

<style>
	.ar-backup-keys,
	.ar-backup-keys ol {
		display: grid;
		gap: 9px;
	}
	.ar-backup-keys h3,
	.ar-backup-keys p,
	.ar-backup-keys ol {
		margin: 0;
	}
	.ar-backup-keys ol {
		padding: 0;
		list-style: none;
	}
	.ar-backup-keys li {
		display: flex;
		flex-wrap: wrap;
		align-items: end;
		gap: 8px;
	}
	.ar-backup-keys label {
		flex: 1 1 180px;
	}
	.ar-backup-actions {
		display: flex;
		gap: 4px;
	}
	.ar-backup-actions button[aria-disabled='true'] {
		opacity: 0.5;
		cursor: default;
	}
	.ar-backup-keys > button {
		justify-self: start;
	}
	.ar-request-address {
		min-width: 0;
		margin: 0;
		font-size: 0.875rem;
	}
	.ar-request-address dd {
		margin: 4px 0 0;
		overflow-wrap: anywhere;
	}
	.ar-workspace-regions {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		margin-top: 8px;
	}
</style>
