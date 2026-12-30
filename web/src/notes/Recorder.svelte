<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onDestroy, onMount, tick, untrack } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { ChevronDown, Mic, Square, SlidersHorizontal } from '@lucide/svelte'
	import { liveSpeechQuery } from '../core/liveSpeech'
	import { elapsed, type Context, type Receipt } from './model'
	import {
		normalize,
		persist,
		preferenceQuery,
		recordingSource,
		type RecordingSource,
		type Preferences,
	} from './preferences'
	import { capture, type UnconfirmedCaption } from './capture.svelte'
	import { deviceCapture } from '../native/capture.svelte'
	import Offline from '../native/Offline.svelte'
	import { holdMicrophone, microphoneInUse } from '../native/playback'
	import Modal from '../drive/Modal.svelte'
	import Instrument from './Instrument.svelte'
	import CaptionRecovery from './CaptionRecovery.svelte'
	import { CAPTION_DRAFT_LIMIT, confirmCaption, rememberCaption } from './captions'
	import { size } from '../drive/model'
	import { cloudValue, saveCloud, watchCloud } from '../core/cloudPreferences'
	import { speechReference } from '../speech/binding'
	import { qualityLevel } from '../terrain/schedule'
	let {
		session,
		lang,
		nav,
		id,
		receive,
		recover,
		lastSegmentID,
		captionAccessLost,
		visible,
		segmentCount,
		recording = $bindable(false),
		pendingCaption = $bindable(false),
		blocked,
	}: Context & {
		id: number
		receive: (receipt: Receipt) => void
		recover: () => void
		lastSegmentID: () => number | undefined
		captionAccessLost: boolean
		visible: boolean
		segmentCount: number
		recording: boolean
		pendingCaption: boolean
		blocked: boolean
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	const account = untrack(() => session)
	const life = new AbortController()
	onDestroy(() => life.abort())
	let captions = $state.raw<UnconfirmedCaption[]>([])
	let discardedCaptions = $state(0)
	let unconfirmedCount = $derived(captions.filter((draft) => draft.text).length)
	function setCaptions(next: UnconfirmedCaption[]) {
		captions = next
		if (!next.some((draft) => draft.text)) discardedCaptions = 0
	}
	const connections = createQuery(() => ({
		...liveSpeechQuery(session),
		enabled: !captionAccessLost,
		refetchInterval: ({ state }) => (state.data?.some((item) => item.shared_by) ? 30000 : false),
	}))
	const prefs = createQuery(() => ({ ...preferenceQuery(session), enabled: !captionAccessLost }))
	let pending = $state<Partial<Preferences>>({}),
		saving = $state(false),
		saveError = $state(false),
		options = $state(false)
	let current = $derived({
		...(prefs.data ?? normalize(session.user.settings?.frontend_settings, session.user.settings?.timezone)),
		...pending,
	})
	// undefined is first load. An explicitly empty selection (including a
	// revoked grant) must never be replaced by a different default provider.
	const sourceKey = 'notes.speech'
	const languageKey = 'notes.language'
	let savedSource = $state.raw(cloudValue(account, sourceKey))
	let savedLanguage = $state.raw(cloudValue(account, languageKey))
	let picked = $state.raw<RecordingSource>()
	$effect(() => watchCloud(account, sourceKey, (value) => (savedSource = value)))
	$effect(() => watchCloud(account, languageKey, (value) => (savedLanguage = value)))
	let expired = $state(false)
	let selection = $derived(
		expired
			? undefined
			: connections.data?.find((c) => c.id === picked?.id && c.connection_version === picked?.version),
	)
	let language = $state(untrack(() => lang))
	let zones = $derived([
		...new Set([
			current.live_notes_timezone,
			session.user.settings?.timezone || 'UTC',
			'UTC',
			...(Intl.supportedValuesOf?.('timeZone') ?? []),
		]),
	])
	$effect(() => {
		if (active) return
		language = savedLanguage === 'zh-CN' || savedLanguage === 'en' ? savedLanguage : lang
	})
	$effect(() => {
		picked = recordingSource(connections.data, savedSource, picked, active)
	})
	$effect(() => {
		const row = connections.data?.find((c) => c.id === picked?.id && c.connection_version === picked?.version)
		expired = false
		if (!row?.expires_at) return
		const expiresAt = Date.parse(row.expires_at)
		if (!Number.isFinite(expiresAt)) return
		let timer: ReturnType<typeof setTimeout>
		function update() {
			const remaining = expiresAt - Date.now()
			if (remaining > 0) timer = setTimeout(update, Math.min(remaining, 2147483647))
			else expired = true
		}
		update()
		return () => clearTimeout(timer)
	})
	const requested: Parameters<typeof capture>[1] = {
		noteID: () => id,
		connectionID: () => selection?.id ?? '',
		connectionVersion: () => selection?.connection_version,
		sampleRate: () => selection?.sample_rate ?? 16000,
		language: () => language,
		timezone: () => current.live_notes_timezone,
		appendToArticle: () => current.live_notes_auto_append,
		allowBackground: () => current.live_notes_allow_background,
		keepAwake: () => current.live_notes_keep_awake,
		onSegment: (receipt) => receive(receipt),
		onRecover: () => recover(),
		lastSegmentID: () => lastSegmentID(),
		onUnconfirmed: (draft) => {
			// Keep only recent captions in the open note, never in the query cache or browser storage.
			const next = rememberCaption(captions, draft)
			setCaptions(next.captions)
			if (next.discarded) discardedCaptions++
		},
		onClearUnconfirmed: () => setCaptions([]),
	}
	const device = account.deviceSid
		? untrack(() => deviceCapture(account, requested, () => current.live_notes_engine))
		: undefined
	const rec = device ?? capture(account, requested)
	let active = $derived(rec.active())
	let local = $derived(!!device && (active ? device.extra.engine : current.live_notes_engine) === 'local')
	let localReady = $derived(
		!!device?.extra.status?.ready && device.extra.status.model_ready !== false && !!device.extra.status.model,
	)
	let available = $derived(
		(local ? localReady : !!selection && !connections.isError) &&
			(!prefs.isError || local) &&
			!!prefs.data &&
			!saving &&
			!saveError &&
			!captionAccessLost &&
			!blocked,
	)
	const speechSettings = '/user/settings/ai?tab=transcription'
	let needsSetup = $derived(
		!local &&
			!active &&
			!captionAccessLost &&
			!blocked &&
			!saving &&
			!saveError &&
			!!prefs.data &&
			!prefs.isError &&
			!connections.isError &&
			!connections.isFetching &&
			connections.data?.length === 0 &&
			!unconfirmedCount,
	)
	let unavailableReason = $derived.by(() => {
		if (active || available || captionAccessLost) return ''
		if (blocked)
			return localize(
				'notes.speech.finishEdit',
				zh ? '请先完成当前编辑或保存。' : 'Finish the pending edit or save first.',
			)
		if (saving)
			return localize('notes.speech.savingSettings', zh ? '正在保存录音选项…' : 'Saving recording settings…')
		if (saveError)
			return localize(
				'notes.speech.retrySettings',
				zh ? '打开录音选项，重试保存后再开始听写。' : 'Retry saving recording settings before dictating.',
			)
		if (local && !localReady)
			return localize(
				'notes.speech.checkOffline',
				zh ? '请在客户端设置中检查离线模型。' : 'Check the offline model in App settings.',
			)
		if (prefs.isError || connections.isError)
			return localize(
				'notes.speech.retryConnection',
				zh ? '点按语音连接重试。' : 'Select the speech connection to retry.',
			)
		if (!prefs.data || connections.isPending)
			return localize('notes.speech.loading', zh ? '正在读取录音设置…' : 'Loading recording settings…')
		if (needsSetup)
			return localize(
				'notes.speech.setupHint',
				zh ? '使用你自己的识别配置。' : 'Use your own speech settings.',
			)
		return localize(
			'notes.speech.selectFirst',
			zh ? '请先选择语音连接。' : 'Choose a speech connection first.',
		)
	})
	let meter = $derived(rec.display)
	let restoredSpeech = $derived(
		meter.endpoint.startsWith('shared:')
			? connections.data?.find((row) => row.id === 'shared-' + meter.endpoint.slice(7))?.name
			: meter.endpoint,
	)
	let sourceFailed = $derived(!local && !active && (connections.isError || prefs.isError))
	let sourceName = $derived.by(() => {
		if (local && device)
			return (
				device.extra.status?.model ||
				localize('notes.speech.offline', zh ? '检查离线模型' : 'Check offline model')
			)
		if (active && device?.extra.restored)
			return [restoredSpeech, meter.model].filter(Boolean).join(' · ') || (zh ? '正在连接' : 'Connecting')
		if (sourceFailed)
			return localize('notes.speech.retry', zh ? '连接不可用，点击重试' : 'Connection unavailable. Retry')
		if (selection) return [selection.name, selection.model, selection.shared_by].filter(Boolean).join(' · ')
		if (connections.isPending || prefs.isPending)
			return localize('notes.speech.loading', zh ? '正在读取录音设置…' : 'Loading recording settings…')
		if (needsSetup) return localize('notes.speech.setup', zh ? '配置语音识别' : 'Set up speech recognition')
		return localize('notes.speech.choose', zh ? '选择语音连接' : 'Choose a speech connection')
	})
	let lostAccess = $derived(['authentication', 'connection', 'permission_changed'].includes(meter.error))
	let showInterim = $derived(!captionAccessLost && !lostAccess && meter.error !== 'note_unavailable')
	$effect(() => {
		if (!lostAccess || local || captionAccessLost) return
		picked = { id: '', saved: untrack(() => picked?.saved) }
		// The separate account change event can arrive late or be offline.
		// Recheck immediately, sharing any read already in flight.
		untrack(() => void connections.refetch({ cancelRefetch: false }))
	})
	$effect(() => {
		if (meter.error === 'note_unavailable' && !captionAccessLost) untrack(() => recover())
	})
	let diagnostic = $derived(meter.diagnostics)
	let decibels = $derived(diagnostic.rms ? 20 * Math.log10(diagnostic.rms) : null)
	let energy = $state.raw<number[]>([])
	let open = $state(false)
	const displayPreference = 'notes.instrument'
	const displayModes = ['auto', 'fine', 'eco', 'static'] as const
	const meterMode = (value: unknown) => displayModes.find((m) => m === value) ?? 'auto'
	let mode = $state(meterMode(cloudValue(account, displayPreference)))
	$effect(() => watchCloud(account, displayPreference, (value) => (mode = meterMode(value))))
	const media = matchMedia('(prefers-reduced-motion: reduce)')
	let reduced = $state(media.matches)
	let automatic = $state(qualityLevel('auto', innerWidth, navigator, media.matches))
	let detail = $derived(reduced ? 'static' : mode === 'auto' ? automatic : mode)
	let foreground = $state(!document.hidden)
	let signalInView = $state(false)
	let meterInView = $state(false)
	let paperInView = $state(false)
	function observeIntersection(node: Element, setVisible: (next: boolean) => void) {
		if (typeof IntersectionObserver === 'undefined') {
			setVisible(true)
			return () => setVisible(false)
		}
		const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting))
		observer.observe(node)
		return () => {
			observer.disconnect()
			setVisible(false)
		}
	}
	const observeSignal = (node: Element) => observeIntersection(node, (next) => (signalInView = next))
	const observeMeter = (node: Element) => observeIntersection(node, (next) => (meterInView = next))
	const observePaper = (node: Element) => observeIntersection(node, (next) => (paperInView = next))
	onMount(() => {
		const network = (navigator as Navigator & { connection?: EventTarget }).connection
		const listeners = new AbortController()
		const sync = () => {
			reduced = media.matches
			automatic = qualityLevel('auto', innerWidth, navigator, reduced)
		}
		window.addEventListener('resize', sync, { signal: listeners.signal })
		media.addEventListener('change', sync, { signal: listeners.signal })
		network?.addEventListener?.('change', sync, { signal: listeners.signal })
		document.addEventListener('visibilitychange', () => (foreground = !document.hidden), {
			signal: listeners.signal,
		})
		return () => listeners.abort()
	})
	$effect(() => {
		if (active) return holdMicrophone()
	})
	let sampling = $derived(visible && foreground && ['recording', 'reconnecting'].includes(meter.state))
	let signalSampling = $derived(sampling && signalInView)
	let levelSampling = $derived(sampling && (signalInView || meterInView))
	let paperSampling = $derived(sampling && paperInView)
	let detailed = $derived(detail === 'fine' || detail === 'standard')
	let movingSignal = $derived(signalSampling && detailed)
	let movingPaper = $derived(paperSampling && detailed)
	const noSamples: number[] = []
	let paperSeconds = $state(0)
	$effect(() => {
		if (movingPaper) paperSeconds = meter.elapsed
		else if (meter.state === 'permission' || meter.state === 'connecting') paperSeconds = 0
	})
	let quietLevel = $state(-64)
	let quietPeak = $state(0)
	let wholeSeconds = $derived(Math.floor(meter.elapsed))
	$effect(() => {
		void wholeSeconds
		quietLevel = levelSampling && detail === 'static' ? untrack(() => Math.max(-64, decibels ?? -64)) : -64
		quietPeak = paperSampling && detail === 'static' ? untrack(() => diagnostic.peak) : 0
	})
	let priorFrame = 0
	$effect(() => {
		recording = !captionAccessLost && active
		pendingCaption = !captionAccessLost && unconfirmedCount > 0
	})
	$effect(() => {
		if (!movingSignal && !movingPaper) {
			energy = noSamples
			priorFrame = 0
			return
		}
		const frame = diagnostic.captureFrames
		const level = diagnostic.rms
		if (frame > priorFrame) {
			priorFrame = frame
			energy = [...untrack(() => energy.slice(-39)), Math.min(1, Math.sqrt(level) * 2.5)]
		}
	})
	const flat = Array<number>(18).fill(0)
	let bars = $derived(flat.concat(energy).slice(-18))
	let level = $derived(
		levelSampling ? (detail === 'static' ? quietLevel : Math.min(0, Math.max(-64, decibels ?? -64))) : -64,
	)
	let settingsButton: HTMLButtonElement
	let settingsInvoker: HTMLButtonElement | undefined
	function openOptions(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
		if (captionAccessLost) return
		settingsInvoker = event.currentTarget
		options = true
	}
	function selectSource(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
		if (captionAccessLost) return
		if (sourceFailed) {
			void connections.refetch()
			void prefs.refetch()
			return
		}
		if (needsSetup) {
			nav.go(speechSettings)
			return
		}
		openOptions(event)
	}
	async function closeOptions() {
		options = false
		const invoker = settingsInvoker
		settingsInvoker = undefined
		await tick()
		if (life.signal.aborted || options) return
		const target = invoker?.isConnected ? invoker : settingsButton
		target?.focus({ preventScroll: true })
	}
	$effect(() => {
		if (
			active &&
			!local &&
			!device?.extra.restored &&
			!connections.isFetching &&
			!connections.isError &&
			!selection
		)
			rec.revoke()
	})
	$effect(() => {
		if (!captionAccessLost) return
		untrack(() => {
			options = false
			settingsInvoker = undefined
			setCaptions([])
			rec.revoke()
		})
	})
	$effect(() => {
		const list = connections.data
		if (!list || connections.isFetching || connections.isError || !captions.length) return
		const allowed = captions.filter((draft) => list.some((item) => item.id === draft.connectionID))
		if (allowed.length !== captions.length) setCaptions(allowed)
	})
	async function dismissCaption(key: string) {
		setCaptions(captions.filter((draft) => draft.key !== key))
		await tick()
		if (!life.signal.aborted && document.activeElement === document.body)
			settingsButton?.focus({ preventScroll: true })
	}
	async function change(patch: Partial<Preferences>) {
		if (captionAccessLost || saving || active || !prefs.data) return
		pending = { ...pending, ...patch }
		saving = true
		saveError = false
		try {
			await persist(session, pending, life.signal)
			pending = {}
		} catch {
			saveError = true
		} finally {
			saving = false
		}
	}
	function toggle() {
		if (captionAccessLost) return
		if (active) void rec.stop()
		else if (available) {
			if (microphoneInUse()) meter.error = 'already_recording'
			else void rec.start()
		}
	}
	let error = $derived(
		(
			{
				foreground_required: zh
					? '请回到客户端前台，关闭设置后再开始录音。'
					: 'Close app settings and return to the app before recording.',
				native_timeout: zh
					? '客户端未及时确认。请查看系统录音通知。'
					: 'App timed out. Check the recording notification.',
				native_unavailable: zh
					? '客户端桥接不可用，请检查应用版本。'
					: 'App bridge unavailable. Check your app version.',
				authentication: zh
					? '语音授权已失效，已保存的分段保留。请检查登录状态和共享权限。'
					: 'Voice access expired. Saved segments are retained. Check your sign-in and sharing permissions.',
				notification_permission: zh
					? '请在系统设置中为客户端开启通知权限，再重新开始录音。'
					: 'Allow app notifications in system settings, then start recording again.',
				local_storage_full: zh
					? '设备上待同步文字已满，请先复制临时字幕，再联网同步待处理文字。'
					: 'The pending text queue is full. Copy the interim text, then go online to sync pending entries.',
				local_storage: zh
					? '无法保存到本机存储。请先复制临时字幕，检查设备剩余空间后再试。'
					: 'Could not save text on this device. Copy the interim text and check free space before retrying.',
				local_model: zh
					? '无法载入本地模型。请在客户端设置的「离线模型管理」里检查并选择可用模型。'
					: 'Could not load the model. Check and select an available model in App settings → Offline models.',
				local_inference: zh
					? '本地识别失败。请在客户端设置中检查模型，重新开始听写。'
					: 'On-device recognition failed. Check the model in app settings, then start dictation again.',
				local_backpressure: zh
					? '本机处理速度跟不上录音。请关闭其他应用，检查最后一段文字后再开始。'
					: 'The recognizer could not keep up. Close other apps and check the last segment before restarting.',
				offline_full: zh
					? '设备上待同步文字已满，请先同步或清理。'
					: 'The pending text queue is full. Sync or clear it first.',
				unsupported: zh ? '当前浏览器不支持实时采音。' : 'Live capture is unsupported in this browser.',
				permission: zh
					? '麦克风权限被拒绝，请在系统和站点设置中检查。'
					: 'Check microphone permission in your OS and browser.',
				capture_empty: zh
					? '浏览器没有发出音频帧，请检查输入设备。'
					: 'No audio frames. Check the input device.',
				microphone: zh ? '麦克风输入被中断，请检查设备。' : 'Microphone capture was interrupted.',
				permission_changed: zh
					? '原连接失效，已停止发送。请重新选择。'
					: 'Connection no longer available. Choose again.',
				network: zh
					? '网络中断，最后未确认的分段可能不完整。'
					: 'Network interrupted. Check unconfirmed segments.',
				capture_failed: zh
					? '无法启动音频处理器，请检查浏览器版本和网络后重试。'
					: 'Could not start the audio processor. Check browser support and connection.',
				invalid_audio: zh
					? '音频流被拒绝，请检查连接的格式和采样率。'
					: 'Audio stream rejected. Check audio format and sample rate.',
				note_unavailable: localize(
					'notes.speech.stopped',
					zh
						? '这篇笔记的录音权限已失效，采音已停止。'
						: 'Recording access to this note ended. Capture stopped.',
				),
				already_recording: zh
					? '录音已在进行，请先结束其他录音。'
					: 'A recording is in progress. End other recordings first.',
				connection: zh
					? '所选语音连接已不可用。请选择其他连接，或请分享人确认授权。'
					: 'This speech connection is unavailable. Choose another or ask its owner to check access.',
				provider: zh
					? '服务商未能完成识别，请查看连接详情。已保存的分段保留。'
					: 'Provider error. Review connection details. Saved segments are retained.',
				save_failed: zh
					? '分段未能保存，录音已停止。请复制下方临时字幕。'
					: 'Saving failed. Recording stopped. Copy any interim text below.',
				no_input: zh ? '未找到麦克风，请确认设备已连接。' : 'No microphone found. Check the input device.',
				busy: zh
					? '麦克风不可用，请检查设备是否被占用。'
					: 'Cannot read microphone. Check whether another app is using it.',
				buffer_full: zh ? '缓冲已满，采音已暂停。' : 'Capture paused because the buffer filled.',
				retry_exhausted: zh ? '重连未成功，请检查网络。' : 'Reconnection failed. Check your network.',
				finalize_timeout: zh
					? '尾段没有完成确认，请检查原始转录。'
					: 'Final audio was not confirmed. Check the transcript.',
				background: zh ? '页面已隐藏，听写已停止。' : 'Recording stopped when the page was hidden.',
				protocol: zh ? '连接数据不符合录音协议，请检查设置。' : 'Unexpected data. Check connection settings.',
			} as Record<string, string>
		)[meter.error] ??
			(zh
				? '听写中断，请检查连接详情。已确认分段会保留。'
				: 'Transcription stopped. Check connection details. Saved segments remain available.'),
	)
	let phase = $derived(
		{
			idle: meter.finished ? (zh ? '听写已结束' : 'Recording finished') : zh ? '待机' : 'Ready',
			permission: zh ? '等待授权' : 'Permission',
			connecting: zh ? '连接中' : 'Connecting',
			recording:
				device || diagnostic.captureFrames
					? zh
						? '听写中'
						: 'Recording'
					: zh
						? '等待采音'
						: 'Awaiting audio',
			reconnecting: meter.rotating
				? zh
					? '续接录音'
					: 'Changing connection'
				: zh
					? '重连中'
					: 'Reconnecting',
			stopping: zh ? '等待尾段' : 'Finishing',
			paused: zh ? '已暂停' : 'Paused',
		}[meter.state],
	)
	let warning = $derived(
		{
			input_quiet: zh ? '输入电平较低' : 'Low input level',
			upload_waiting: zh ? '等待发送音频' : 'Waiting for upload',
			recognizer_waiting: zh ? '已上传，等待字幕' : 'Uploaded, waiting for speech text',
			capture_waiting: zh ? '等待音频帧' : 'Waiting for audio frames',
			'': '',
		}[diagnostic.warning],
	)
	let bools = $derived([
		['live_notes_auto_append', zh ? '新识别的分段直接追加到笔记正文' : 'Append new segments to the article'],
		[
			'live_notes_allow_background',
			device
				? zh
					? '本次开始时允许后台录音，系统通知可停止'
					: 'Allow background capture on start, with a notification to stop'
				: zh
					? '浏览器支持时，切换标签页后继续录音'
					: 'Keep recording in background tabs when supported',
		],
		[
			'live_notes_keep_awake',
			zh ? '录音时尽量保持屏幕常亮' : 'Keep screen awake while recording if supported',
		],
	] as const)
</script>

<section
	class="recorder"
	aria-label={localize('notes.speech.record', zh ? '录音仪' : 'Recorder')}
	data-detail={detail}
	hidden={captionAccessLost}
>
	<div class="deck">
		<button
			class={['action', { yellow: !active, stop: active }]}
			title={unavailableReason || undefined}
			disabled={active ? meter.state === 'stopping' : !available}
			onclick={toggle}
		>
			{#if active}<Square size={14} fill="currentColor" />{meter.state === 'permission'
					? localize('misc.cancel', zh ? '取消' : 'Cancel')
					: zh
						? '结束'
						: 'Stop'}{:else}<Mic size={16} />{zh ? '开始听写' : 'Dictate'}{/if}
		</button>
		<button
			type="button"
			class="ticks"
			aria-expanded={open}
			aria-label={open ? (zh ? '收起录音仪' : 'Collapse meters') : zh ? '展开录音仪' : 'Expand meters'}
			onclick={() => (open = !open)}
			{@attach observeSignal}
		>
			<span class="signal" aria-hidden="true">
				{#if movingSignal}
					{#each bars as n}<i style:height={3 + Math.round(23 * n) + 'px'}></i>{/each}
				{:else}
					<span
						class="signal-rail"
						style:--signal={signalSampling && detail !== 'static' ? ((level + 64) / 64) * 100 + '%' : '0%'}
					></span>
				{/if}
			</span>
			<ChevronDown size={14} />
		</button>
		<time class="digits clock" aria-label={zh ? '录音时长' : 'Recording duration'}>
			{elapsed(wholeSeconds * 1000)}
		</time>
	</div>
	<div class="voice-controls">
		<button
			type="button"
			class={['voice-source', { setup: needsSetup }]}
			aria-haspopup={sourceFailed || needsSetup ? undefined : 'dialog'}
			onclick={selectSource}
		>
			<span>
				{needsSetup
					? localize('notes.speech.notConfigured', zh ? '暂无可用连接' : 'No connection yet')
					: local
						? localize('notes.speech.device', zh ? '设备识别' : 'On-device speech')
						: localize('notes.speech.current', zh ? '当前语音连接' : 'Current speech connection')}
			</span>
			<strong dir="auto">{sourceName}</strong>
		</button>
		<button
			type="button"
			class="voice-settings"
			bind:this={settingsButton}
			aria-label={zh ? '录音选项与连接详情' : 'Recording settings and diagnostics'}
			aria-haspopup="dialog"
			onclick={openOptions}
		>
			<SlidersHorizontal size={17} />{localize(
				'notes.speech.settings',
				zh ? '录音选项' : 'Settings and diagnostics',
			)}
		</button>
	</div>
	<div class="state">
		<span class="phase" data-phase={meter.state} role="status">
			<i aria-hidden="true"></i>{unavailableReason || phase}
			{#if active || meter.finished || segmentCount}
				· {segmentCount}
				{zh ? '段原始转录' : segmentCount === 1 ? 'segment in note' : 'segments in note'}{/if}
		</span>
		{#if active}
			{#if meter.state === 'recording'}
				{#if local && device}<span>{zh ? '本机推理' : 'On device'} {device.extra.inference} ms</span>
				{:else if meter.bytesPerSecond > 0}<span>{size(meter.bytesPerSecond)}/s</span>{/if}
			{/if}
			{#if meter.bufferedSeconds > 0.3}<span>
					{meter.bufferedSeconds.toFixed(1)} s {zh ? '待传' : 'queued'}
				</span>{/if}
		{/if}
		<meter
			min={-64}
			max={0}
			low={-50}
			high={-3}
			optimum={-18}
			value={level}
			aria-label={zh ? '麦克风输入电平' : 'Microphone input'}
			{@attach observeMeter}
		></meter>
	</div>
	{#if open}
		<Instrument
			{lang}
			samples={movingPaper ? energy : noSamples}
			elapsedSeconds={paperSeconds}
			peak={detail === 'static' ? quietPeak : paperSampling ? diagnostic.peak : 0}
			saved={segmentCount}
			{detail}
			observe={observePaper}
		/>
	{/if}
	{#if showInterim && local && device && device.extra.infoText}<p class="partial">
			<b>{zh ? '设备识别预览' : 'Local preview'}</b>
			{device.extra.infoText}
		</p>{/if}
	{#if device?.extra.status?.pending_count}<button class="link" aria-haspopup="dialog" onclick={openOptions}>
			{zh ? '设备待同步文字' : 'Pending text'} · {device.extra.status.pending_count}
		</button>{/if}
	{#if warning}<small>{warning}</small>{/if}
	{#if meter.error}<small class="issue" role="alert">{error}</small>{/if}
	{#if meter.recoveryWarning}<small>
			{zh ? '网络曾中断，请检查可能缺失的尾句。' : 'Network interrupted. Check for missing final words.'}
		</small>{/if}
	{#if showInterim && meter.partial}<p class="partial">
			<b>{zh ? '临时字幕，未保存' : 'Interim · not saved'}</b>
			{meter.partial}
		</p>{/if}
</section>
{#if !captionAccessLost && (captions.length || discardedCaptions)}
	<div class="caption-tray">
		{#if unconfirmedCount > 1 || discardedCaptions}
			<p class="caption-limit" role="status">
				{#if discardedCaptions}
					{zh
						? `已舍弃较早的 ${discardedCaptions} 条未确认字幕。可逐条复制或舍弃余下草稿。`
						: discardedCaptions === 1
							? 'One earlier unconfirmed caption was discarded. You can copy or discard each remaining draft.'
							: `${discardedCaptions} earlier unconfirmed captions were discarded. You can copy or discard each remaining draft.`}
				{:else if unconfirmedCount === CAPTION_DRAFT_LIMIT}
					{zh
						? `已保留 ${CAPTION_DRAFT_LIMIT} 条未确认字幕。下一条会替换最早一条，可先复制或舍弃。`
						: `${CAPTION_DRAFT_LIMIT} unconfirmed captions kept. The next one will replace the oldest. Copy or discard a draft first.`}
				{:else}
					{zh
						? `最多保留最近 ${CAPTION_DRAFT_LIMIT} 条未确认字幕，可逐条复制或舍弃。`
						: `This tab keeps the latest ${CAPTION_DRAFT_LIMIT} unconfirmed captions. You can copy or discard each draft.`}
				{/if}
			</p>
		{/if}
		{#each captions as draft (draft.key)}
			<CaptionRecovery
				{session}
				{lang}
				{id}
				{draft}
				dismiss={() => dismissCaption(draft.key)}
				revoke={() => rec.revoke()}
				confirmed={() => {
					setCaptions(confirmCaption(captions, draft.key))
					recover()
				}}
			/>
		{/each}
	</div>
{/if}
{#if options && !captionAccessLost}
	<Modal
		{lang}
		title={zh ? '录音选项与连接详情' : 'Recording settings and diagnostics'}
		kicker={'REC / ' + phase}
		close={closeOptions}
	>
		<div class="settings">
			{#if device}<Offline {device} {zh} {local} disabled={active || saving || !prefs.data} {change} />{/if}
			{#if local}
				<p class="notice">
					{zh
						? '设备自动识别语言，声音仅在内存处理。文字加密暂存在本机，联网后会同步给当前账户的笔记。系统可中断录音。'
						: 'Language detection runs locally. Audio stays in memory. Encrypted text on this device syncs to your notes when online. The system can interrupt capture.'}
				</p>
			{:else}
				{#if active && device?.extra.restored}
					<p class="hint" role="status">
						{zh ? '当前录音来源' : 'Current recording source'} ·
						{[restoredSpeech, meter.model].filter(Boolean).join(' · ') ||
							(zh ? '等待连接确认' : 'Waiting for connection confirmation')}
					</p>
				{:else}
					<label class="field">
						{zh ? '实时识别连接' : 'Live speech connection'}
						<select
							value={selection?.id ?? ''}
							disabled={active || connections.isPending}
							onchange={(e) => {
								const row = connections.data?.find((item) => item.id === e.currentTarget.value)
								picked = { id: row?.id ?? '', version: row?.connection_version, saved: savedSource }
								if (row && lostAccess) meter.error = ''
								const ref = row ? speechReference(row.id, row.connection_version) : ''
								if (ref !== undefined) saveCloud(account, sourceKey, ref)
							}}
						>
							<option value="">{zh ? '请选择' : 'Choose'}</option>
							{#each connections.data ?? [] as c (c.id)}<option value={c.id}>
									{c.name} · {c.model}{c.shared_by ? ' / ' + c.shared_by : ''}
								</option>{/each}
						</select>
					</label>
					{#if !selection && !active && savedSource && !connections.isPending}
						<small role="status">
							{localize(
								'preferenceSync.missingVoice',
								localize(
									'notes.speech.expired',
									zh
										? '保存的语音连接已变更或不可用，请重新选择。'
										: 'Your saved speech connection changed or is unavailable. Choose again.',
								),
							)}
						</small>
					{/if}
					{#if !selection && !active}<button class="action frame" onclick={() => nav.go(speechSettings)}>
							{zh ? '配置模型' : 'Configure models'}
						</button>{/if}
					{#if selection}<p class="hint">
							{selection.protocol} · {selection.sample_rate} Hz · {selection.endpoint}
						</p>{/if}
				{/if}
				<p class="notice">
					{zh
						? '开始后，音频会发给所选服务商。本站保存确认后的文字，不保留录音。切换标签页和锁屏能否持续采音取决于设备。'
						: 'Audio goes to your chosen provider. Only confirmed text is saved here. Browsers and devices may pause recording in the background.'}
				</p>
				<label class="field">
					{zh ? '识别语言' : 'Language'}<select
						bind:value={language}
						disabled={active}
						onchange={(e) => saveCloud(account, languageKey, e.currentTarget.value)}
					>
						<option value="zh-CN">中文</option><option value="en">English</option>
					</select>
				</label>
			{/if}
			<label class="field">
				{zh ? '采集时区' : 'Capture time zone'}<select
					disabled={active || saving || !prefs.data}
					value={current.live_notes_timezone}
					onchange={(e) => change({ live_notes_timezone: e.currentTarget.value })}
				>
					{#each zones as zone}<option>{zone}</option>{/each}
				</select>
			</label>
			{#each bools as [key, title]}
				<label class="check">
					<input
						type="checkbox"
						checked={current[key]}
						disabled={active || saving || !prefs.data}
						onchange={(e) => change({ [key]: e.currentTarget.checked })}
					/>{title}
				</label>
			{/each}
			<label class="field">
				{zh ? '仪表效果' : 'Meter display'}
				<select
					bind:value={mode}
					onchange={(e) => saveCloud(account, displayPreference, e.currentTarget.value)}
				>
					<option value="auto">{zh ? '自动' : 'Auto'}</option>
					<option value="fine">{zh ? '精细' : 'Detailed'}</option>
					<option value="eco">{zh ? '节能' : 'Economy'}</option>
					<option value="static">{zh ? '静态' : 'Static'}</option>
				</select>
			</label>
			{#if saveError}<button class="action frame" onclick={() => change({})}>
					{zh ? '偏好保存失败，重试' : 'Save failed. Retry'}
				</button>{:else if saving}<span role="status">
					{zh ? '正在保存偏好…' : 'Saving preferences…'}
				</span>{/if}
			<details>
				<summary>{zh ? '本次诊断' : 'Session diagnostics'}</summary>
				<dl>
					{#if device}
						<dt>{zh ? '模型' : 'Model'}</dt>
						<dd>{meter.model || device.extra.status?.model || '—'}</dd>
						{#if local}<dt>{zh ? '识别耗时' : 'Recognition'}</dt>
							<dd>{device.extra.inference} ms</dd>
						{:else}<dt>{zh ? '已发送' : 'Sent'}</dt>
							<dd>{size(meter.sentBytes)}</dd>
							<dt>{zh ? '服务地址' : 'Endpoint'}</dt>
							<dd>{meter.endpoint || '—'}</dd>{/if}
						<dt>{zh ? '输入电平' : 'Level'}</dt>
						<dd>{decibels === null ? '—' : decibels.toFixed(1) + ' dBFS'}</dd>
					{:else}
						<dt>{zh ? '麦克风' : 'Input'}</dt>
						<dd>{diagnostic.microphoneName || '—'}</dd>
						<dt>{zh ? '输入电平' : 'Level'}</dt>
						<dd>{decibels === null ? '—' : decibels.toFixed(1) + ' dBFS'}</dd>
						<dt>{zh ? '采集' : 'Captured'}</dt>
						<dd>{size(diagnostic.capturedBytes)} · {diagnostic.captureFrames}</dd>
						<dt>{zh ? '已交给浏览器发送' : 'Sent to socket'}</dt>
						<dd>{size(meter.sentBytes)} · {diagnostic.uploadFrames}</dd>
					{/if}
					<dt>{zh ? '待传' : 'Queued'}</dt>
					<dd>{meter.bufferedSeconds.toFixed(1)} s</dd>
					<dt>{zh ? '本次实时回执' : 'Live save receipts'}</dt>
					<dd>{meter.savedSegments}</dd>
					<dt>{zh ? '常亮锁' : 'Wake lock'}</dt>
					<dd>{meter.screenAwake ? (zh ? '已取得' : 'Held') : zh ? '未取得' : 'Not held'}</dd>
					<dt>{zh ? '重试次数' : 'Retry'}</dt>
					<dd>{meter.retryAttempt}</dd>
					{#if diagnostic.server}
						<dt>{zh ? '服务端已收' : 'Server received'}</dt>
						<dd>{size(diagnostic.server.received_bytes)} · {elapsed(diagnostic.server.audio_duration_ms)}</dd>
						<dt>{zh ? '首段文字' : 'First text'}</dt>
						<dd>{diagnostic.server.first_text_ms ? diagnostic.server.first_text_ms + ' ms' : '—'}</dd>
						<dt>{zh ? '临时字幕' : 'Interim events'}</dt>
						<dd>{diagnostic.server.partial_updates}</dd>
					{/if}
					{#if !device}
						<dt>{zh ? '诊断编号' : 'Request ID'}</dt>
						<dd>{diagnostic.requestID || '—'}</dd>
						<dt>{zh ? '服务商状态' : 'Provider status'}</dt>
						<dd>{diagnostic.providerCode || '—'}</dd>
						<dt>{zh ? '服务商编号' : 'Provider ID'}</dt>
						<dd>{diagnostic.providerRequestID || diagnostic.providerTaskID || '—'}</dd>
					{/if}
				</dl>
			</details>
		</div>
		{#snippet footer()}<button class="action solid" onclick={closeOptions}>
				{zh ? '完成' : 'Done'}
			</button>{/snippet}
	</Modal>
{/if}

<style>
	/* Several interrupted phrases may arrive before the first can be
	   checked. Share a bounded scroll area and keep saved rows reachable. */
	.caption-tray {
		flex: 0 1 auto;
		max-height: min(14rem, 30%);
		min-height: min(4rem, 20%);
		overflow: auto;
		overscroll-behavior: contain;
		border-bottom: 1px solid var(--line);
	}
	.caption-limit {
		margin: 0;
		padding: 0.25rem 0.5rem;
		color: var(--muted);
		font-size: 0.8rem;
		overflow-wrap: anywhere;
	}
	.recorder {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		padding: 9px 10px;
		gap: 7px;
		background: linear-gradient(160deg, #30363c, #1d2227 70%);
		color: #f0f3f5;
		border-block: 1px solid #575f65;
		max-height: min(38dvh, 58%);
		min-height: 4rem;
		overflow: auto;
	}
	.recorder[hidden] {
		display: none;
	}
	.deck {
		display: flex;
		align-items: center;
		gap: clamp(4px, 1cqw, 10px);
	}
	.deck .action,
	.ticks,
	.voice-controls button {
		min-height: 44px;
	}
	.recorder button:focus-visible {
		outline-color: #f1d062;
		outline-offset: -2px;
	}
	.deck .action {
		padding: 5px 12px;
		font-weight: 720;
		white-space: nowrap;
	}
	.stop {
		background: #f5eee1;
		color: #9e2514;
	}
	.ticks {
		display: flex;
		align-items: center;
		flex: 1;
		gap: 4px;
		min-width: 38px;
		padding: 0 4px;
		color: inherit;
	}
	.ticks:hover,
	.ticks[aria-expanded='true'] {
		background: #41494e;
	}
	.ticks[aria-expanded='true'] :global(svg) {
		transform: rotate(180deg);
	}
	.signal {
		display: flex;
		align-items: center;
		justify-content: space-evenly;
		flex: 1;
		min-width: 0;
		height: 32px;
		overflow: hidden;
		gap: 2px;
		color: #fff4bc;
	}
	.signal i {
		min-width: 1px;
		flex: 1;
		max-width: 4px;
		background: currentColor;
		transition: height 70ms linear;
	}
	.signal-rail {
		width: 100%;
		height: 4px;
		background:
			linear-gradient(to right, #f8d859 var(--signal), transparent var(--signal)),
			repeating-linear-gradient(90deg, #8b969c 0 1px, transparent 1px 5px);
	}
	@media (prefers-reduced-motion: reduce) {
		.signal i {
			transition: none;
		}
	}
	.clock {
		flex: none;
		padding: 6px;
		background: #13191e;
		color: #f6e8aa;
		border: 1px solid #515959;
		box-shadow: inset 0 1px 3px #0008;
		min-width: 4.2em;
		text-align: center;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.voice-controls {
		display: grid;
		grid-template-columns: minmax(0, 1fr) max-content;
		gap: 6px;
	}
	.voice-controls button {
		padding: 5px 8px;
		color: inherit;
		border: 1px solid #676e70;
		background: #151c21;
		text-align: start;
	}
	.voice-controls button:hover {
		background: #41494e;
	}
	.voice-source {
		display: grid;
		align-content: center;
		gap: 2px;
		min-width: 0;
		font-size: 0.81rem;
	}
	.voice-source.setup strong {
		color: #ffea54;
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	.voice-source span {
		color: #c1c9ca;
		font-size: 0.7rem;
	}
	.voice-source strong {
		min-width: 0;
		text-align: start;
		overflow-wrap: anywhere;
	}
	.voice-settings {
		display: flex;
		align-items: center;
		gap: 5px;
		max-width: min(37vw, 14rem);
		font-size: 0.78rem;
		font-weight: 650;
	}
	.voice-settings :global(svg) {
		flex: none;
		color: #f1d062;
	}
	.state {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 3px 9px;
		color: #e4e6e3;
	}
	.phase {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-weight: 720;
	}
	.phase i {
		flex: none;
		border: 1px solid #b6c1c6;
		inline-size: 7px;
		block-size: 7px;
		border-radius: 50%;
	}
	.phase[data-phase='recording'] i {
		background: #ff916c;
		border-color: #ff916c;
	}
	.phase:is(
			[data-phase='permission'],
			[data-phase='connecting'],
			[data-phase='reconnecting'],
			[data-phase='stopping']
		)
		i {
		background: #f1d062;
		border-color: #f1d062;
	}
	meter {
		width: 3.2em;
		height: 0.6em;
		margin-inline-start: auto;
	}
	.state,
	small,
	.link {
		font-size: 0.77rem;
		line-height: 1.55;
		overflow-wrap: anywhere;
	}
	.link {
		text-align: left;
		text-decoration: underline;
		text-underline-offset: 2px;
	}
	.recorder small.issue {
		color: #ffd1b2;
		border-left: 3px solid currentColor;
		padding-inline-start: 6px;
	}
	.partial {
		margin: 0;
		max-height: 5rem;
		overflow: auto;
		line-height: 1.55;
		overflow-wrap: anywhere;
	}
	.partial b {
		font-size: 0.76rem;
	}
	.settings {
		display: grid;
		gap: 10px;
		grid-template-columns: minmax(0, 1fr);
	}
	dl {
		display: grid;
		grid-template-columns: minmax(85px, 34%) minmax(0, 1fr);
		gap: 8px;
		font-size: 0.81rem;
	}
	dt {
		color: var(--muted);
	}
	dd {
		margin: 0;
	}
	summary {
		cursor: pointer;
		padding: 8px 0;
	}
</style>
