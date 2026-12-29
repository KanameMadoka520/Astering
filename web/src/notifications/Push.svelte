<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { RefreshCw, Send } from '@lucide/svelte'
	import { barkSettings, barkSave, barkTest } from '@sdk/sdk.gen'
	import type { BarkSettings } from '@sdk/types.gen'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Lang } from '../board/types'
	import { Failure, type Session } from '../core/session'
	import { taskDates } from '../settings/preferred'
	import { time } from './model'
	import { containsDeviceKey, deviceKeyUrlProblem, validation, draftFrom, normalize } from './delivery'
	import './delivery.css'
	let { session, lang, nav }: { session: Session; lang: Lang; nav: Navigation } = $props()
	let zh = $derived(lang === 'zh-CN')
	const states = {
		accepted: ['已受理', 'Accepted'],
		pending: ['等待发送', 'Pending'],
		failed: ['发送失败', 'Failed'],
		skipped: ['已跳过', 'Skipped'],
	} as const
	const key = ['bark-settings']
	let saved = $state.raw<BarkSettings>(),
		draft = $state<ReturnType<typeof draftFrom>>()
	let snapshot = $state(''),
		posting = $state<'test' | 'save'>()
	let dirty = $derived(!!draft && JSON.stringify(draft) !== snapshot)
	let status = $state(''),
		problem = $state(''),
		keyCleared = $state(false),
		misplacedKey = $state(false),
		saveUnconfirmed = $state(false),
		conflict = $state<'save' | 'test'>()
	let changed = $derived(!!saved?.has_key && normalize(saved.server_url) !== normalize(draft?.server_url))
	let invalid = $derived(
		misplacedKey ? deviceKeyUrlProblem(zh) : draft && saved ? validation(draft, saved, zh) : '',
	)
	let endpoint = $derived(normalize(draft?.server_url))
	const showEndpoint = $derived(endpoint && !containsDeviceKey(endpoint, draft?.device_key ?? ''))
	let format = $derived(taskDates(lang, session.user.settings?.timezone, session.user.settings))
	async function readSettings(signal: AbortSignal) {
		const { data } = await barkSettings({ client: session.client, signal })
		session.check()
		if (!data.settings) throw new Failure(500)
		return { ...data, settings: data.settings }
	}
	const query = createQuery(() => ({
		queryKey: key,
		enabled: !session.guest && !posting,
		gcTime: 0,
		retry: false,
		refetchInterval: 10000,
		queryFn: ({ signal }) => readSettings(signal),
	}))
	let stale = $derived(
		saveUnconfirmed ||
			!!conflict ||
			(!!saved && !!query.data?.settings && saved.revision !== query.data.settings.revision),
	)
	const testReady = $derived(
		!stale && !dirty && !invalid && !!saved?.has_key && !!normalize(saved.server_url),
	)
	function edit(settings: BarkSettings) {
		saved = settings
		draft = draftFrom(settings, zh)
		snapshot = JSON.stringify(draft)
		conflict = undefined
		keyCleared = false
		misplacedKey = false
		saveUnconfirmed = false
	}
	function changeServer(field: HTMLInputElement) {
		if (!draft) return
		const value = field.value
		const target = normalize(value)
		misplacedKey = containsDeviceKey(target, draft.device_key)
		if (misplacedKey) {
			field.value = draft.server_url
			return
		}
		if (draft.device_key && target !== normalize(draft.server_url)) {
			draft.device_key = ''
			keyCleared = true
		}
		draft.server_url = value
	}
	$effect(() => {
		const current = query.data?.settings
		if (
			current &&
			!posting &&
			(!saved || (!dirty && !conflict && !saveUnconfirmed && saved.revision !== current.revision))
		)
			edit(current)
	})
	onMount(() =>
		nav.guard(
			(quiet) =>
				!posting &&
				(!dirty ||
					(!quiet &&
						window.confirm(zh ? '离开将放弃尚未保存的推送设置。' : 'Leave without saving push settings?'))),
		),
	)
	async function reload() {
		if (
			posting ||
			(!saveUnconfirmed &&
				dirty &&
				!window.confirm(zh ? '重新读取将丢弃当前更改，继续吗？' : 'Discard your changes and reload?'))
		)
			return
		const result = await query.refetch()
		if (result.isSuccess && result.data.settings) {
			edit(result.data.settings)
			problem = status = ''
		} else if (!session.signal.aborted)
			problem = zh ? '未能读取推送设置。请重试。' : 'Could not read the push settings. Try again.'
	}
	async function submit(op: 'test' | 'save') {
		if (!draft || !saved || posting || session.guest || stale || invalid || (op === 'test' && !testReady))
			return
		posting = op
		problem = status = ''
		const client = session.client
		const revision = saved.revision
		try {
			await session.cache.cancelQueries({ queryKey: key })
			session.check()
			if (op === 'test') {
				try {
					if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0)
						throw new Failure(500)
					const data = await readSettings(session.signal)
					if (data.settings.revision !== revision) {
						session.cache.setQueryData(key, data)
						edit(data.settings)
						problem = zh
							? '已保存的推送设置已更改，请核对后再发送测试。'
							: 'Saved push settings changed. Review them before sending a test.'
						return
					}
				} catch {
					if (session.signal.aborted) return
					problem = zh
						? '无法核对已保存的连接，未发送测试。'
						: 'Could not verify the saved connection. No test was sent.'
					return
				}
			}
			const { data } =
				op === 'save'
					? await barkSave({ client, signal: session.signal, body: { ...draft, server_url: endpoint } })
					: await barkTest({ client, signal: session.signal, headers: { 'If-Match': `"${revision}"` } })
			session.check()
			if (!data.settings) throw new Failure(500)
			session.cache.setQueryData(key, data)
			edit(data.settings)
			if (op === 'save') status = zh ? '推送设置已保存。' : 'Settings saved.'
			else {
				const delivery = data.deliveries?.find((item) => item.notification_id === 0)
				if (delivery?.status === 'accepted')
					status = zh
						? '推送服务已受理测试通知，请到设备上检查。'
						: 'Push service accepted the test. Check your device.'
				else if (delivery?.status === 'failed')
					problem = zh
						? '测试投递失败。请检查服务地址和最近投递记录。'
						: 'Test delivery failed. Check the server URL and recent deliveries.'
				else throw new Failure(500)
			}
		} catch (e) {
			if (session.signal.aborted) return
			if (op === 'save' && e instanceof Failure && e.status === 409) {
				conflict = 'save'
				draft.device_key = ''
			} else if (
				op === 'save' &&
				(!(e instanceof Failure) || e.status === 0 || e.status === 408 || e.status >= 500)
			) {
				saveUnconfirmed = true
				draft.device_key = ''
			} else if (e instanceof Failure && e.status === 412 && op === 'test') {
				try {
					const data = await readSettings(session.signal)
					session.cache.setQueryData(key, data)
					edit(data.settings)
					problem = zh
						? '设置在发送前已更改，未发送测试。请核对最新设置。'
						: 'Settings changed before sending. No test was sent. Review the latest settings.'
				} catch {
					if (!session.signal.aborted) conflict = 'test'
				}
			} else
				problem =
					op === 'save'
						? zh
							? '保存未确认。请检查设备密钥、地址和网络后重新读取。'
							: 'Save unconfirmed. Verify the key, URL and connection, then reload.'
						: zh
							? '测试未确认。请检查最近的记录，短时间内请勿重复发送。'
							: 'Test unconfirmed. Check recent delivery attempts before retrying.'
		} finally {
			posting = undefined
		}
	}
</script>

<div class="dispatch">
	<div class="report">
		<header>
			<span class="digits"><span class="tape"></span> ASTERING / BARK</span>
			<h1>{zh ? '手机推送' : 'Mobile push'}</h1>
			<button class="action frame" onclick={() => nav.go('/notifications')}>
				{zh ? '返回通知中心' : 'Back to inbox'}
			</button>
		</header>
		<div class="split">
			<section>
				<h2>Bark</h2>
				<p>
					{zh
						? '先在手机安装 Bark，复制设备密钥。每个账户可绑定一个设备地址。提醒时间由任务或自动化决定。'
						: 'Install Bark on your phone and copy its device key. Each account can use one destination. Set reminders on tasks or automations.'}
				</p>
				{#if query.isError && !stale}
					<p class="warning" role="alert">
						{zh
							? '暂时无法读取推送服务，请确认站点已启用 Bark。'
							: 'Push service unavailable. Check that the site supports Bark.'}
					</p>
					<button class="action frame" onclick={reload}>{zh ? '重新读取' : 'Reload'}</button>
				{/if}
				{#if draft && saved}
					<form
						onsubmit={(e) => {
							e.preventDefault()
							submit('save')
						}}
					>
						<fieldset disabled={!!posting || saveUnconfirmed}>
							<label class="toggle">
								<input type="checkbox" bind:checked={draft.enabled} />{zh
									? '启用手机推送'
									: 'Enable push delivery'}
							</label>
							<label>
								{zh ? '服务地址' : 'Server URL'}<input
									type="url"
									autocomplete="off"
									maxlength={500}
									required
									value={draft.server_url}
									oninput={(e) => changeServer(e.currentTarget)}
								/>
							</label>
							<p>
								{zh
									? '仅填写你信任的 HTTPS 服务地址。测试和发送时会把设备密钥交给该服务。'
									: 'Use a trusted HTTPS server. It receives the device key when sending a test or notification.'}
							</p>
							<label>
								{zh ? '设备密钥' : 'Device key'}
								<input
									type="password"
									maxlength={300}
									autocomplete="off"
									spellcheck={false}
									bind:value={draft.device_key}
									oninput={() => (keyCleared = false)}
									placeholder={saved.has_key && !changed
										? zh
											? '已保存，留空保留'
											: 'Saved. Leave blank to keep'
										: zh
											? '仅填写设备密钥'
											: 'Device key only'}
								/>
							</label>
							{#if keyCleared}<p class="warning" role="status">
									{zh
										? '服务地址已更换，请输入该服务的密钥。'
										: 'Server changed. Enter the key for this server.'}
								</p>{/if}
							{#if changed}<p class="warning">
									{zh
										? '更换服务地址后须重新填写密钥。保持关闭并留空将清除旧密钥。'
										: 'Enter a new key when changing servers. Leaving it blank while disabled clears the previous key.'}
								</p>{/if}
							<div class="pair">
								<label>
									{zh ? '发送范围' : 'Send'}
									<select bind:value={draft.scope}>
										<option value="reminders">{zh ? '仅提醒' : 'Reminders only'}</option><option value="all">
											{zh ? '所有站内通知' : 'All notifications'}
										</option>
									</select>
								</label>
								<label>
									{zh ? '提醒级别' : 'Alert level'}
									<select bind:value={draft.level}>
										<option value="timeSensitive">{zh ? '时效性' : 'Time sensitive'}</option><option
											value="active"
										>
											{zh ? '正常' : 'Standard'}
										</option><option value="passive">{zh ? '静默' : 'Quiet'}</option>
									</select>
								</label>
							</div>
							<label>
								{zh ? '推送语言' : 'Message language'}<select bind:value={draft.language}>
									<option value="zh-CN">简体中文</option><option value="en">English</option>
								</select>
							</label>
							<label class="toggle">
								<input type="checkbox" bind:checked={draft.preview} />{zh
									? '显示内容预览'
									: 'Show content previews'}
							</label>
							<p>
								{zh
									? '启用预览会把任务标题或提醒内容发送至推送服务，锁屏时也可能显示。'
									: 'Previews send task titles or reminders to the push service. They may also appear on your lock screen.'}
							</p>
							{#if showEndpoint}<p>{zh ? '请求地址' : 'Endpoint'} · <bdi>{endpoint}/push</bdi></p>{/if}
							{#if invalid}<p class="warning">{invalid}</p>{/if}
							{#if stale && !saveUnconfirmed}
								<p class="warning" role="alert">
									{#if conflict === 'test'}
										{zh
											? '设置在发送前已更改，未发送测试。请重新读取并核对。'
											: 'Settings changed before sending. No test was sent. Reload and review them.'}
									{:else}{zh
											? '其他设备更改了设置。请重新读取后再修改。'
											: 'Settings changed elsewhere. Reload before editing.'}{/if}
								</p>
								<button type="button" class="action frame" onclick={reload}>
									{zh ? '重新读取' : 'Reload'}
								</button>
							{/if}
							{#if problem && !saveUnconfirmed}<p class="warning" role="alert">{problem}</p>{/if}
							{#if status}<p role="status">{status}</p>{/if}
							<div class="row">
								<button class="action solid" disabled={stale || !!invalid || !dirty}>
									{posting === 'save' ? (localize('misc.saving', zh ? '正在保存…' : 'Saving…')) : zh ? '保存设置' : 'Save settings'}
								</button>
								<button
									type="button"
									class="action frame"
									disabled={!testReady}
									onclick={() => submit('test')}
								>
									<Send size={15} />{posting === 'test'
										? zh
											? '正在发送…'
											: 'Sending…'
										: zh
											? '发送测试'
											: 'Send test'}
								</button>
							</div>
							{#if dirty}<p>
									{zh ? '测试使用已保存的连接，请先保存。' : 'Save these changes before testing.'}
								</p>{/if}
						</fieldset>
						{#if saveUnconfirmed}
							<p class="warning" role="alert">
								{problem ||
									(zh
										? '未收到保存回执。请读取已保存的推送设置。'
										: 'Save unconfirmed. Read the current push settings.')}
							</p>
							<button type="button" class="action frame" disabled={query.isFetching} onclick={reload}>
								{zh ? '重新读取' : 'Reload'}
							</button>
						{/if}
					</form>
				{:else if query.isPending}<progress aria-label={zh ? '正在读取设置' : 'Loading push settings'}
					></progress>{/if}
			</section>
			<section>
				<div class="row">
					<h2>{zh ? '最近投递' : 'Recent deliveries'}</h2>
					<button
						class="icon-key"
						disabled={query.isFetching || !!posting}
						aria-label={zh ? '刷新记录' : 'Refresh log'}
						onclick={() => query.refetch()}
					>
						<RefreshCw size={17} />
					</button>
				</div>
				<p>
					{zh
						? '已受理表示推送服务接受了请求。是否弹出通知取决于设备和系统权限。'
						: 'Accepted means the push service received the request. Check device permissions if an alert does not appear.'}
				</p>
				{#if query.data && !query.isError}
					{#each query.data.deliveries ?? [] as d}
						{const updated = $derived(time(d.updated))}
						{const next = $derived(time(d.next))}
						<div class="entry">
							<strong>
								{d.notification_id ? '#' + d.notification_id : zh ? '测试通知' : 'Test'} · {d.status &&
								states[d.status]
									? states[d.status][zh ? 0 : 1]
									: '—'}
							</strong>
							<p>
								{updated === null ? '—' : format.format(updated)} · {zh
									? '尝试 ' + (d.attempts ?? 0) + ' 次'
									: 'Attempts ' + (d.attempts ?? 0)}
							</p>
							{#if d.error && /^[a-z0-9_-]{1,42}$/i.test(d.error)}<p class="warning">
									{zh ? '错误代码' : 'Error'} · {d.error}
								</p>{/if}
							{#if next !== null}<p>{zh ? '下次尝试' : 'Next attempt'} · {format.format(next)}</p>{/if}
						</div>
					{:else}<p>{zh ? '暂无投递记录。' : 'No deliveries yet.'}</p>{/each}
				{/if}
			</section>
		</div>
	</div>
</div>
