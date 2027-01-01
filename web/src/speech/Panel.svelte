<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onDestroy, onMount, tick, untrack } from 'svelte'
	import { ChevronDown, ChevronUp, CornerDownLeft, Mic, Settings2, Square, X } from '@lucide/svelte'
	import * as api from '@sdk/sdk.gen'
	import type { NavigationCapabilities, VoiceAliasBook, VoiceChoice } from '@sdk/types.gen'
	import { joinTaskLayer } from '../core/taskLayer'
	import type { Navigation } from '../core/navigation.svelte'
	import { Failure, type Session } from '../core/session'
	import {
		preferences,
		syncVoice,
		persist,
		key,
		profileKey,
		restoreChoice,
		pinnedProvider,
		dictationSource,
		type Pause,
	} from './preferences'
	import {
		profileReference,
		sourceReference,
		saveVoice,
		readVoice,
		watchVoice,
		type VoiceSettings,
	} from './portable'
	import { parseCommand, unclearOpening } from './language/parse'
	import { readAloud, stopReading, holdMicrophone, microphoneInUse, replyReading } from '../native/playback'
	import { getNativeAndroidClientInfo } from '../native/bridge'
	import { Navigator } from './commands'
	import type { PreviewHint } from './preview'
	import { returnPath, type VoiceTrail } from './trail'
	import { activityLog, traceFor, resultFor } from './diagnostics'
	import { outcome as traceOutcome, type CommandTrace, type TraceResult } from './trace'
	import TracePane from './TracePane.svelte'
	import { offerVoiceDraft, sensitiveSpeech, visibleReference, type DraftLink } from './language/draft'
	import { declinesAction } from './language/negation'
	import { appendVoiceDraft } from '../conversations/composition.svelte'
	import { previousLanding } from '../conversations/refreshDraft'
	import { stageDraft } from '../notes/handoff'
	import { siteRecognizers, voiceDirectory } from './sources'
	import { VoiceCapture, type Recognizer, type Stage, type Mode } from './record'
	import type { Resolution, Choice } from './language/resolve'
	import { unfinishedPart, completePart } from './language/continuation'
	import { calendarDateAt } from '../calendar/calendar'
	import { pages, messages, faults } from './labels'
	import AliasBook from './AliasBook.svelte'
	import ExampleMenu from './ExampleMenu.svelte'
	import './voice.css'
	import { AudioIssue, upload } from './file'
	let {
		session,
		lang,
		nav,
		trail,
		ondictate,
		tidy,
		held,
		promptOnly = false,
		settingsRequest = 0,
		check,
		onclose,
	}: {
		session: Session
		lang: 'zh-CN' | 'en'
		nav?: Navigation
		trail: VoiceTrail
		ondictate?: (text: string) => boolean
		tidy?: import('./tidy.svelte').Tidier
		held?: import('./hold.svelte').Hold
		promptOnly?: boolean
		settingsRequest?: number
		check?: Promise<NavigationCapabilities | undefined>
		onclose: () => void
	} = $props()
	const pref = untrack(() => {
		syncVoice(session, !!ondictate)
		return preferences(session, !!ondictate)
	})
	let suggested = $state(pref.synced?.profile)
	const life = new AbortController()
	const signal = untrack(() => AbortSignal.any([session.signal, life.signal]))
	const commands = new Navigator()
	const log = untrack(() => activityLog(session))
	let spoken: CommandTrace | undefined
	let pause = 0
	function finishSpeech(value: TraceResult) {
		log.finish(spoken, value)
		spoken = undefined
	}
	let zh = $derived(lang === 'zh-CN')
	let locale = $derived(zh ? 0 : 1)
	let heading = $derived(ondictate ? (zh ? '语音输入' : 'Dictation') : zh ? '语音控制' : 'Voice control')
	let show = $state(untrack(() => settingsRequest > 0)),
		small = $state(false)
	let book = $state.raw<VoiceAliasBook>()
	let recognizers = $state.raw<Recognizer[]>([]),
		profiles = $state.raw<VoiceChoice[]>([])
	let suggestion = $derived(suggested && profiles.find((row) => profileReference(row) === suggested))
	let mode = $state<Mode>(pref.mode),
		narrate = $state(pref.narrate)
	let rememberSpeech = $state(pref.rememberSpeech)
	let source = $state(''),
		profile = $state(''),
		local = $state(false)
	let current = $derived(recognizers.find((row) => key(row) === source))
	let accountDefault = $state('')
	let sourceChanged = $state(false)
	let sourceExpired = $state(false)
	let armed = $derived(!!current && !sourceChanged && !sourceExpired)
	let selected = $derived(profiles.find((row) => profileKey(row) === profile))
	const profileNotice = $props.id()
	let missingProfile = $derived(!!profile && !selected)
	let capture = $state.raw<VoiceCapture>()
	// Automatic compact mode keeps its navigation receipt. Explicitly
	// folding live captions should leave the waveform and stop key accessible.
	let foldedByUser = $state(false)
	let captionsHidden = $derived(!!capture && !ondictate && small && foldedByUser)
	let capturePage = $state<string>()
	let stage = $state<Stage>('connecting')
	let bars = $state<number[]>(Array(34).fill(0))
	let elapsed = $state(0)
	let text = $state(''),
		heard = $state(''),
		output = $state(''),
		problem = $state('')
	let result = $state.raw<Resolution>()
	let arrival = $state.raw<{ from: string; to: string }>()
	$effect(() => {
		if (arrival && arrival.to !== nav?.url.href) arrival = undefined
	})
	function returnToPage(event: MouseEvent) {
		if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
		event.preventDefault()
		if (!nav || !arrival || signal.aborted || working || nav.url.href !== arrival.to) return
		const { from, to } = arrival
		if (from !== trail.previous(nav.url, session.signal)) return
		const moved = trail.move(nav.url, session.signal, 'back', (path) => {
			nav?.go(path)
			return nav?.url.href !== to
		})
		if (moved !== 'moved') return
		arrival = undefined
		heard = ''
		output = messages.returned[locale]
		stopReading(speech)
	}
	let commandBox = $state<HTMLInputElement | HTMLTextAreaElement>(),
		choiceList = $state<HTMLOListElement>()
	let draft = $state('')
	let draftPage = $state<URL>()
	let reference = $state.raw<DraftLink>()
	$effect(() => {
		if (!draft || draftPage === nav?.url) return
		draft = heard = output = ''
		reference = undefined
	})
	async function append(link?: DraftLink) {
		if (busy || !nav || !draft || nav.url !== draftPage || signal.aborted || !offerVoiceDraft(draft)) return
		if (link && visibleReference(draft, nav.url, zh)?.path !== link.path) {
			reference = undefined
			problem = zh
				? '此页已不可引用。可以只加入文字。'
				: 'The page is no longer available. You can add just the text.'
			return
		}
		const here = nav.current.name === 'ai'
		const ids = nav.url.searchParams.getAll('chat')
		const id = here ? (ids[0] ?? '') : ''
		const editor = document.querySelector<HTMLElement>('#main-content [data-voice-chat]')
		if (
			here &&
			(ids.length > 1 || !editor || editor.dataset.voiceChat !== id || !editor.getClientRects().length)
		) {
			problem = zh
				? '请等当前对话就绪后重试。'
				: 'Wait for this conversation to become available, then try again.'
			return
		}
		const original = draft
		const page = nav.url
		const owner = session
		const previous = here ? undefined : await previousLanding(owner)
		if (
			owner.signal.aborted ||
			owner !== session ||
			signal.aborted ||
			page !== nav?.url ||
			nav.preparingPage ||
			page !== draftPage ||
			busy ||
			draft !== original ||
			(link && visibleReference(draft, page, zh)?.path !== link.path)
		)
			return
		const value = link ? draft + '\n\n[' + link.label + '](' + link.path + ')' : draft
		const status = appendVoiceDraft(
			session,
			id,
			value,
			() => {
				if (here) return true
				nav.go('/ai')
				return nav.url.href === new URL('/ai', location.origin).href
			},
			previous?.text,
		)
		if (status === 'inserted') {
			previous?.consume()
			onclose()
			return
		}
		problem =
			status === 'stayed'
				? messages.stayed[locale]
				: status === 'full'
					? zh
						? '草稿没有足够空间，请缩短内容或另开对话。'
						: 'The draft is full. Shorten it or start a separate chat.'
					: zh
						? '现有草稿暂时无法编辑。请稍后再试或另开对话。'
						: 'The current draft is busy. Try again later or start a separate chat.'
	}
	function transfer() {
		if (busy || !nav || !draft || nav.url !== draftPage || signal.aborted || !offerVoiceDraft(draft)) return
		const dispose = stageDraft(session, draft)
		const target = '/ai?source=voice'
		nav.go(target)
		if (nav.url.href === new URL(target, location.href).href) onclose()
		else {
			dispose()
			problem = messages.stayed[locale]
		}
	}
	let working = $state(false),
		loading = $state(true),
		failed = $state(false)
	let busy = $derived(working || !!capture)
	let continuation = '',
		until = 0
	let live = $state(false)
	const speech = Symbol('command')
	const readReplies = untrack(() => replyReading(session))
	let availableVoice = $state(untrack(() => !session.deviceSid && 'speechSynthesis' in globalThis))
	let release: (() => void) | undefined
	let announcement = ''

	let review = $state(pref.review)
	let hint = $state.raw<PreviewHint>()
	let previewProfile = $state(pref.previewProfile)
	let canAnticipate = $derived(!ondictate && !!current?.stream && !!selected && !review && mode !== 'manual')
	function resetPreview() {
		commands.preview.reset()
		hint = undefined
	}
	let delay = $state<Pause>(pref.delay)
	let auto = $state(pref.auto)
	let reviewing = $state(false)
	let composing = false
	let typingAgain = $state(false)
	let compact = $derived(
		typingAgain &&
			mode === 'continuous' &&
			!show &&
			!capture &&
			!reviewing &&
			!small &&
			!result &&
			!problem &&
			!draft &&
			!missingProfile &&
			!failed,
	)
	let resumeRevision = $state<number>()
	let stoppedByUser = false
	let sourceSelect = $state<HTMLSelectElement>()
	$effect(() => {
		if (!settingsRequest) return
		untrack(() => {
			if (busy || reviewing) return
			show = true
			small = typingAgain = false
			void tick().then(() => sourceSelect?.focus())
		})
	})
	function stop() {
		stoppedByUser = true
		capture?.stop()
	}
	function save(field?: keyof VoiceSettings) {
		typingAgain = false
		if (profile !== pref.profile) previewProfile = undefined
		pref.previewProfile = previewProfile
		hint = undefined
		commands.clear()
		continuation = ''
		draft = ''
		result = undefined
		pref.profile = profile
		pref.source = source
		pref.rememberSpeech = rememberSpeech
		pref.mode = mode
		pref.narrate = narrate
		pref.delay = delay
		pref.review = review
		pref.auto = auto
		if (!ondictate) persist(session, pref, current, selected)
		if (!field) return
		let patch: VoiceSettings
		if (field === 'profile') {
			suggested = selected ? profileReference(selected) : ''
			if (suggested === undefined) return
			patch = { profile: suggested }
		} else if (field === 'source') {
			pref.confirmedSource = source
			const follow = ondictate ? !pref.dictationOverride : !current?.engine && !rememberSpeech
			const ref = follow ? 'default' : current && sourceReference(current)
			if (!ref) return
			patch = { source: ref }
		} else patch = { [field]: pref[field] }
		saveVoice(session, !!ondictate, patch)
		pref.synced = readVoice(session, !!ondictate)
	}

	let pendingSync = $state(false)
	$effect(() => watchVoice(session, !!ondictate, () => (pendingSync = true)))
	$effect(() => {
		if (!pendingSync || busy || reviewing || loading || refreshing || signal.aborted) return
		pendingSync = false
		untrack(() => {
			const changes = syncVoice(session, !!ondictate)
			mode = pref.mode
			auto = pref.auto
			delay = pref.delay
			review = pref.review
			if (!changes.sourceChanged && !changes.profileChanged) return
			if (changes.profileChanged) {
				suggested = pref.synced?.profile
				previewProfile = undefined
				profile = ''
				commands.clear()
			}
			if (changes.sourceChanged) {
				source = ''
				sourceChanged = false
				rememberSpeech = pref.rememberSpeech
			}
			show = true
			small = false
			void load()
		})
	})
	let received = $state(untrack(() => session.connectionChanges))
	let beforeFirstLink = $state(untrack(() => !session.realtime))
	let refreshing = $state(false)
	let deferred = $state(false)
	let activation = untrack(() => check)
	let capabilities: NavigationCapabilities | undefined
	$effect(() => {
		const expiry = profiles.reduce((earliest, row) => {
			const time = row.expires_at ? Date.parse(row.expires_at) : Infinity
			return Math.min(earliest, Number.isNaN(time) ? 0 : time)
		}, Infinity)
		if (!Number.isFinite(expiry)) return
		let timer: ReturnType<typeof setTimeout>
		function removeExpired() {
			const remaining = expiry - Date.now()
			if (remaining > 0) {
				timer = setTimeout(removeExpired, Math.min(remaining, 2147483647))
				return
			}
			const active = selected
			profiles = profiles.filter((row) => !row.expires_at || Date.parse(row.expires_at) > Date.now())
			if (active && !selected) {
				show = true
				small = false
				operation?.abort()
				resetPreview()
			}
		}
		untrack(removeExpired)
		return () => clearTimeout(timer)
	})
	$effect(() => {
		const expiresAt = current?.expiresAt ?? 0
		sourceExpired = false
		if (!expiresAt || !Number.isFinite(expiresAt)) return
		let timer: ReturnType<typeof setTimeout>
		function checkExpiry() {
			const remaining = expiresAt - Date.now()
			if (remaining > 0) {
				timer = setTimeout(checkExpiry, Math.min(remaining, 2147483647))
				return
			}
			sourceExpired = true
			sourceChanged = true
			show = true
			small = false
			untrack(() => {
				capture?.close()
				operation?.abort()
				if (!loading && !refreshing && !signal.aborted) void load('refresh')
			})
		}
		checkExpiry()
		return () => clearTimeout(timer)
	})
	$effect(() => {
		const revision = session.connectionChanges
		if (loading || refreshing || signal.aborted) return
		if (revision !== received) {
			// A bound stream stays with its original destination. Recheck the
			// selected connection without stopping for an unrelated account change.
			if (busy && (!capture || !current?.version || profile || working)) return
			received = revision
			beforeFirstLink = false
			untrack(() => void load('refresh'))
		} else if (!busy && beforeFirstLink && session.realtime && !failed) {
			// This panel reads its own directory, outside the settings cache.
			// Reconcile after registration, never during recording. Keep basic
			// local capture lazy if a directory wasn't needed in the first place.
			beforeFirstLink = false
			if (show || ondictate || !current?.engine || profile) untrack(() => void load('refresh'))
			else deferred = true
		} else if (!busy && show && !failed && deferred) {
			untrack(() => void load('settings'))
		}
	})
	async function load(reason: 'open' | 'refresh' | 'settings' = 'open') {
		const refresh = reason !== 'open'
		if (refresh) refreshing = true
		else loading = true
		failed = false
		try {
			const base = { client: session.client, signal }
			if (!refresh || !capabilities) {
				const first = activation
				activation = undefined
				capabilities = first ? await first : (await api.navigationCapabilities(base)).data
			}
			signal.throwIfAborted()
			const caps = capabilities
			if (!caps) throw new Error('Voice availability check failed')
			const offered = !!(caps.options || caps.personal || caps.assistant)
			const directory =
				reason === 'refresh' ||
				(reason === 'settings'
					? deferred
					: offered && (!!ondictate || !caps.local || show || pinnedProvider(session)))
			const [choices, aliases] = await Promise.all([
				directory ? voiceDirectory(session, signal, !!caps.personal) : undefined,
				!ondictate && !book && caps.has_aliases ? api.voiceAliases(base) : undefined,
			])
			signal.throwIfAborted()
			if (aliases) book = aliases.data
			if (refresh && !choices) return
			local = !!caps.local
			deferred = !directory && offered
			profiles = choices?.profiles ?? []
			const list = [...siteRecognizers(caps, zh), ...(choices?.list ?? [])].filter(
				(row) => !row.expiresAt || row.expiresAt > Date.now(),
			)
			recognizers = list
			// A dictation default must never opt voice control into a remote
			// service, even on a site that has no local recognition worker.
			const preferred = local ? 'site/balanced' : ''
			// A grant appearing, expiring, or being renamed must never
			// redirect audio, change the assistant or discard an alias draft.
			const saved = ondictate || refresh ? undefined : restoreChoice(session, list, profiles)
			if (ondictate) {
				const nextDefault = list.find((row) => row.id && row.id === choices?.defaultSpeech)
				const previousDefault = accountDefault
				accountDefault = nextDefault ? key(nextDefault) : ''
				if (!refresh) source = dictationSource(pref, list, choices?.defaultSpeech)
				else if ((!pref.dictationOverride && previousDefault !== accountDefault) || (source && !current)) {
					sourceChanged = true
					show = true
					small = false
				}
			} else source ||= pref.source ?? saved?.source ?? preferred
			profile = profile || (pref.profile ?? saved?.profile ?? '')
			pref.source = source
			pref.profile = profile
			if ((!current && (ondictate || source || list.length)) || missingProfile) {
				show = true
				small = false
			}
		} catch {
			if (!signal.aborted) failed = true
		} finally {
			loading = refreshing = false
		}
	}
	function useAccountDefault() {
		if (refreshing) return
		pref.dictationOverride = false
		const choice = recognizers.find(
			(row) => key(row) === accountDefault && (!row.expiresAt || row.expiresAt > Date.now()),
		)
		source = choice ? key(choice) : ''
		sourceChanged = false
		problem = ''
		save('source')
	}
	function destination(row: Recognizer): Recognizer {
		return ondictate && !pref.dictationOverride && row.version && key(row) === accountDefault
			? { ...row, followsDefault: true }
			: row
	}
	function speak(label: string) {
		if (!narrate || !label || signal.aborted || !availableVoice || (capture && mode === 'continuous')) return
		if (capture) {
			announcement = label
			return
		}
		void readAloud(session, label, speech).then((outcome) => {
			if (!signal.aborted && outcome === 'unavailable') {
				problem = zh
					? '未找到可用的离线语音，请检查系统朗读设置。'
					: 'No local voice. Check device speech settings.'
				small = false
			}
		})
	}
	let operation: AbortController | undefined
	function clearCommand() {
		composing = false
		typingAgain = false
		hint = undefined
		if (reviewing) text = ''
		reviewing = false
		resumeRevision = undefined
		announcement = ''
		stopReading(speech)
		tidy?.abortBatch()
		operation?.abort()
		continuation = ''
		draft = ''
		result = undefined
		arrival = undefined
		commands.clear()
		heard = output = problem = ''
	}
	function cancel() {
		clearCommand()
		capture?.close()
	}
	$effect(() => {
		const page = nav?.url.href
		const switching = !!nav?.preparingPage
		const active = capture
		const changedConnection =
			missingProfile ||
			(!armed && (!!source || sourceChanged)) ||
			(received !== session.connectionChanges && ((!current?.engine && !current?.version) || !!profile))
		if (!active) {
			// A typed model request started on the previous page must not
			// outrun the user's navigation while its module is loading.
			if (switching)
				untrack(() => {
					if (working) clearCommand()
				})
			return
		}
		active.pausedForNavigation = switching
		if (!switching && !changedConnection && page === capturePage) return
		untrack(() => {
			small = false
			finishSpeech('cancelled')
			if (!changedConnection && !ondictate && mode === 'continuous' && active.discardTurn()) {
				clearCommand()
				bars = Array(34).fill(0)
				elapsed = 0
				capturePage = page
				output = zh
					? '上一句已取消。请停顿后再说。'
					: 'Previous phrase discarded. Pause before speaking again.'
			} else {
				cancel()
				problem = changedConnection
					? zh
						? '语音或模型连接已变更，已停止收音。请核对连接后重试。'
						: 'The speech or model connection changed. Recording stopped. Check the connection and try again.'
					: switching
						? zh
							? '切换页面时已停止本次收音。'
							: 'Recording stopped for the page change.'
						: zh
							? '页面已切换，已停止本次收音。'
							: 'Recording stopped because the page changed.'
			}
		})
	})
	async function run(
		input: string | Choice,
		source: 'live' | 'typed' | 'example' = 'live',
		unreviewedSpeech = false,
	): Promise<boolean> {
		if (working || signal.aborted) return false
		const typing = source !== 'live'
		const example = source === 'example'
		const trace = ondictate ? undefined : (spoken ?? traceFor(mode))
		spoken = undefined
		trace?.submit(performance.now())
		if (typeof input !== 'string') trace?.via('selection')
		let classification: TraceResult = 'network'
		let choices: number | undefined
		const request = (operation = new AbortController())
		const active = AbortSignal.any([request.signal, signal])
		working = true
		arrival = undefined
		problem = output = ''
		draft = ''
		result = undefined
		try {
			if (typeof input === 'string') {
				heard = input.trim()
				if (ondictate) {
					if (!ondictate(heard)) {
						problem = zh
							? '输入框暂时无法接收，请复制识别结果。'
							: 'The draft cannot accept more text. Copy your transcript.'
						return false
					}
					output = zh ? '已加入草稿，尚未发送。' : 'Added to your draft, not sent.'
					return true
				}
				if (capture && mode === 'continuous') {
					const today = calendarDateAt(new Date(), session.user.settings?.timezone || 'UTC')
					if (continuation && performance.now() < until) {
						input = completePart(continuation, input, today)
						heard = input
					}
					continuation = unfinishedPart(input) ?? ''
					if (continuation) {
						classification = 'incomplete'
						until = performance.now() + 8000
						output = zh ? '请继续说…' : 'Keep speaking…'
						return true
					}
				}
			}
			if (!nav) return false
			if (profile && !selected) {
				classification = 'profile'
				problem = zh ? '模板已变更，请重新选择。' : 'Select an available profile.'
				return false
			}
			const from = returnPath(nav.url, location.origin)
			const previous = nav.url.href
			const outcome = await commands.execute(session, nav, active, input, {
				trail,
				// Built-in shortcuts have a fixed meaning, independent of custom
				// aliases and model selection. Resolve resources with current access.
				aliases: example ? [] : (book?.aliases ?? []),
				assistant: example ? undefined : selected,
				local: !example && local,
				unreviewedSpeech,
				trace,
				onroute: (href) => (capturePage = href),
			})
			active.throwIfAborted()
			classification = resultFor[outcome.kind]
			// A repeated keyboard command needs the field, not the setup form.
			// Keep the same input mounted to avoid losing the phone keyboard.
			typingAgain =
				typing &&
				mode === 'continuous' &&
				['opened', 'returned', 'forwarded', 'moved', 'already'].includes(outcome.kind)
			if ((outcome.kind === 'opened' || outcome.kind === 'returned') && from && nav.url.href !== previous)
				arrival = { from, to: nav.url.href }
			switch (outcome.kind) {
				case 'opened': {
					const page = localize('voiceNav.pages.' + outcome.page, pages[outcome.page][locale])
					output = (zh ? '已打开 ' : 'Opened ') + page + (outcome.label ? ' · ' + outcome.label : '')
					speak((zh ? '已打开' : 'Opened') + ' ' + page)
					small = !(typing && mode === 'continuous')
					break
				}
				case 'options': {
					result = outcome.result
					choices = result.choices.length
					output = messages[result.prompt ?? 'choose'][locale]
					small = false
					break
				}
				case 'cancel':
					cancel()
					onclose()
					return false
				case 'blocked':
					if (typeof input === 'string' && sensitiveSpeech(input)) {
						heard = ''
						problem = zh
							? '指令可能含有敏感信息或链接，请去掉后再试。'
							: 'This command may contain sensitive details or a link. Remove them and try again.'
						return false
					}
					if (typeof input === 'string' && declinesAction(input)) {
						output = messages.stayed[locale]
						break
					}
					if (
						typeof input === 'string' &&
						!session.guest &&
						nav.url.href === previous &&
						offerVoiceDraft(input)
					) {
						small = false
						output = zh ? '可加入阿罗娜草稿，确认后再发送。' : 'Review your draft in Arona before sending.'
						draftPage = nav.url
						reference = visibleReference(input, nav.url, zh)
						draft = input
						return false
					}
					output = messages.blocked[locale]
					break
				case 'noHistory':
					output =
						outcome.direction === 'back'
							? localize(
									'voiceNav.errors.noPrevious',
									zh ? '本次登录还没有可以返回的站内页面。' : 'There’s no previous page in this session.',
								)
							: localize(
									'voiceNav.errors.noNext',
									zh ? '本次登录没有可以前进的站内页面。' : 'There’s no next page in this session.',
								)
					break
				case 'forwarded':
					output = localize('voiceNav.forwarded', messages.forwarded[locale])
					break
				case 'settings':
					show = true
					small = false
					return false
				default:
					output = messages[outcome.kind][locale]
			}
			return true
		} catch (error) {
			if (
				!active.aborted &&
				selected &&
				error instanceof Failure &&
				error.status === 503 &&
				error.detail === 'navigation_unavailable'
			) {
				// Another device may have rebound the profile while the model
				// was answering. Re-read choices, never send the same words again.
				classification = 'profile'
				commands.clear()
				continuation = heard = ''
				if (typeof input === 'string' && !text && !sensitiveSpeech(input)) text = input
				small = false
				show = true
				profiles = []
				received = session.connectionChanges
				await load('refresh')
				if (!active.aborted && !failed && !missingProfile)
					problem = zh
						? '模板暂时无法使用。请检查语音设置后再试。'
						: 'This profile is temporarily unavailable. Check your voice settings and try again.'
				return false
			}
			if (error instanceof Failure && (error.status === 401 || error.status === 403))
				classification = 'forbidden'
			if (!active.aborted)
				problem = zh
					? '无法完成这条指令。请检查连接和访问权限。'
					: 'Could not complete the command. Check your connection and access.'
			return false
		} finally {
			log.finish(trace, active.aborted ? 'cancelled' : classification, choices)
			working = false
		}
	}

	let phase = $state<'convert' | 'upload' | ''>('')
	let files = $state<HTMLInputElement>()
	let selection: { key: string; revision: number } | undefined
	function pickAudio() {
		if (!current || !armed || !ondictate || busy || refreshing) return
		selection = { key: key(current), revision: session.connectionChanges }
		files?.click()
	}
	async function fileSelected(input: HTMLInputElement) {
		const file = input.files?.[0]
		input.value = ''
		const selectionAtOpen = selection
		selection = undefined
		if (!file || !selectionAtOpen || !current || !armed || !ondictate || busy || signal.aborted) return
		const target = destination(current)
		if (
			selectionAtOpen.key !== key(target) ||
			selectionAtOpen.revision !== session.connectionChanges ||
			refreshing
		) {
			problem = zh
				? '连接已变更，请确认后重新选择文件。'
				: 'Your connection changed. Check it and pick the file again.'
			return
		}
		show = false
		problem = output = heard = ''
		const started = performance.now()
		const request = (operation = new AbortController())
		const active = AbortSignal.any([request.signal, signal])
		working = true
		phase = 'convert'
		tidy?.begin()
		try {
			const words = await upload(session, active, target, tidy?.protocol(target.id), file, () => {
				phase = 'upload'
			})
			if (active.aborted) return
			if (!ondictate(words)) {
				heard = words
				problem = zh ? '未能加入草稿，请复制识别结果。' : 'Could not add to the draft. Copy the transcript.'
				return
			}
			heard = words.slice(-240)
			output =
				(zh ? '已加入草稿，尚未发送。' : 'Draft ready, not sent.') +
				' · ' +
				((performance.now() - started) / 1000).toFixed(2) +
				' s'
			void tidy?.finish()
		} catch (e) {
			if (active.aborted) return
			const issue =
				e instanceof AudioIssue ? e.kind : e instanceof Failure && e.status === 409 ? 'connection' : 'failed'
			if (issue === 'connection') {
				sourceChanged = true
				show = true
				void load('refresh')
			}
			problem = {
				empty: ['没有识别到声音。', 'No speech detected.'],
				size: ['文件或转换后的录音太大，请截短再试。', 'The recording is too large. Try a shorter clip.'],
				length: ['录音过长，请截短再试。', 'The recording is too long. Trim it and retry.'],
				unsupported: ['浏览器无法读取该录音，请尝试 WAV 或 MP3。', 'Cannot read the audio. Try WAV or MP3.'],
				connection: ['连接已变更，请重新选择录音。', 'Your connection changed. Pick the file again.'],
				failed: [
					'识别失败，请检查语音连接或更换音频格式。',
					'Could not transcribe. Check the connection or try a different audio format.',
				],
			}[issue][locale]
		} finally {
			tidy?.abortBatch()
			phase = ''
			working = false
		}
	}
	function commandKey(event: KeyboardEvent) {
		if (!reviewing) focusChoice(event)
		if (event.defaultPrevented) return
		if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || composing) return
		event.preventDefault()
		if (!event.repeat) type()
	}
	function type() {
		if (busy || composing || loading || refreshing || !text.trim() || text.length > 240 || missingProfile)
			return
		const input = text
		text = ''
		show = false
		const resume = reviewing && resumeRevision !== undefined && resumeRevision === session.connectionChanges
		reviewing = false
		resumeRevision = undefined
		void run(input, resume ? 'live' : 'typed').then((ok) => {
			if (ok && resume && !show && !draft && !document.hidden && received === session.connectionChanges)
				start(undefined, true)
		})
	}
	function focusChoice(event: KeyboardEvent) {
		if (
			event.defaultPrevented ||
			event.isComposing ||
			event.keyCode === 229 ||
			event.altKey ||
			event.ctrlKey ||
			event.metaKey ||
			event.shiftKey ||
			(event.key !== 'ArrowUp' && event.key !== 'ArrowDown')
		)
			return
		const buttons = Array.from(choiceList?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
		if (!buttons.length) return
		const index = buttons.findIndex((button) => button === event.currentTarget)
		const next =
			event.key === 'ArrowDown'
				? buttons[(index + 1) % buttons.length]
				: index === 0 && commandBox
					? commandBox
					: (buttons[index - 1] ?? buttons.at(-1))
		event.preventDefault()
		next?.focus()
	}
	function choose(c: Choice) {
		if (working) return
		// A tap answers the question. Release a single-turn microphone
		// before navigating so a late answer cannot cause a second jump.
		if (capture && mode !== 'continuous') {
			stoppedByUser = true
			capture.close()
		}
		void run(c)
	}
	function start(press?: import('./hold.svelte').Hold, resume = false) {
		typingAgain = false
		if (
			!current ||
			!armed ||
			(current.expiresAt !== undefined && current.expiresAt <= Date.now()) ||
			busy ||
			reviewing ||
			loading ||
			refreshing ||
			failed ||
			signal.aborted ||
			(profile && !selected)
		)
			return
		pref.confirmedSource = source
		show = false
		small = false
		foldedByUser = false
		problem = draft = ''
		if (!resume) output = heard = ''
		elapsed = 0
		live = false
		bars = Array(34).fill(0)
		announcement = ''
		if (microphoneInUse()) {
			if (!ondictate) log.finish(traceFor(mode, current), 'busy')
			problem = zh
				? '麦克风正在使用，请先结束其他录音。'
				: 'Stop the other recording before using the microphone.'
			return
		}
		tidy?.begin()
		release = holdMicrophone()
		pause = 0
		stoppedByUser = false
		if (!ondictate) spoken = traceFor(mode, current)
		// Only the explicitly enabled hands-free site mode may listen once
		// for a choice. A follow-up never arms another follow-up.
		const allowAnswer =
			!press &&
			!resume &&
			!result &&
			!ondictate &&
			!review &&
			auto &&
			mode === 'once' &&
			!!current.engine &&
			!profile
		const engine = current.engine
		let accepted = false
		const recorder = new VoiceCapture(session, {
			speech: destination(current),
			mode: press ? 'manual' : mode,
			delay,
			dictate: !!ondictate,
			onstage: (s) => {
				stage = s
				if (s === 'listening') {
					resetPreview()
					if (live) finishSpeech('silent')
					live = false
					pause = 0
				}
				if (s === 'finishing') {
					commands.preview.flush()
					spoken?.commit(performance.now(), pause)
				}
			},
			onframe: (f) => {
				elapsed = f.elapsed
				pause = f.pause
				if (f.voiced && !live) {
					if (!ondictate) {
						spoken ??= traceFor(mode, current)
						spoken.speaking(performance.now())
					}
					heard = ''
					live = true
				}
				bars = [...bars.slice(1), f.level]
			},
			onpartial: (partial) => {
				if (partial.trim()) spoken?.caption(performance.now())
				const joining = continuation && performance.now() < until
				heard = joining ? (continuation + ' … ' + partial).slice(-240) : partial.slice(-240)
				if (
					!nav ||
					ondictate ||
					review ||
					press ||
					mode === 'manual' ||
					!live ||
					stage !== 'listening' ||
					signal.aborted ||
					capture !== recorder ||
					nav.preparingPage ||
					capturePage !== nav.url.href ||
					joining
				)
					return
				const model = canAnticipate && previewProfile === profile ? selected : undefined
				commands.caption(session, nav, partial, book?.aliases ?? [], model, (value) => {
					if (capture === recorder && !signal.aborted && !working) hint = value
				})
			},
			onconfirmed: ondictate
				? (confirmed) => {
						if (signal.aborted || !ondictate) return false
						if (!ondictate(confirmed)) {
							problem = zh
								? '输入框暂时无法接收，请复制识别结果。'
								: 'The draft cannot accept more text. Copy your transcript.'
							heard = confirmed
							small = false
							return false
						}
						output = zh ? '已逐句加入草稿，尚未发送。' : 'Confirmed sentences added to your unsent draft.'
						return true
					}
				: undefined,
			ontext: async (words) => {
				commands.preview.finalize(words)
				hint = undefined
				if (press && (!(await press.released) || signal.aborted)) return false
				if (!ondictate) {
					const today = calendarDateAt(new Date(), session.user.settings?.timezone || 'UTC')
					const parsed = parseCommand(words, today)
					if (parsed.kind === 'cancel') {
						cancel()
						onclose()
						return false
					}
					if (review || unclearOpening(words)) {
						spoken?.submit(performance.now())
						finishSpeech('review')
						reviewing = true
						composing = false
						text = words
						continuation = ''
						heard = output = problem = ''
						resumeRevision = mode === 'continuous' && !stoppedByUser ? received : undefined
						small = show = false
						// No command resolution or model call until the user confirms.
						// Returning false releases the mic and discards queued samples.
						return false
					}
				}
				try {
					accepted = await run(words, 'live', true)
					return accepted
				} finally {
					resetPreview()
				}
			},
			onerror: (f) => {
				finishSpeech(traceOutcome(f))
				tidy?.abortBatch()
				operation?.abort()
				if (f === 'authentication' || f === 'connection') {
					heard = ''
					// Never arm the old grant (or transparently pick another
					// account's default) while waiting for the account event.
					source = pref.source = ''
					if (ondictate) pref.dictationOverride = true
					show = true
					if (!refreshing && !signal.aborted) {
						received = session.connectionChanges
						void load('refresh')
					}
				}
				problem = faults[f][locale]
				small = false
			},
			onend: () => {
				resetPreview()
				if (!signal.aborted) void tidy?.finish()
				finishSpeech('cancelled')
				release?.()
				release = undefined
				capture = undefined
				const pending = announcement
				announcement = ''
				if (pending) speak(pending)
				live = false
				if (
					allowAnswer &&
					accepted &&
					result?.choices.length &&
					!stoppedByUser &&
					!signal.aborted &&
					!document.hidden &&
					!problem &&
					!draft &&
					!text &&
					!show &&
					!reviewing &&
					!nav?.preparingPage &&
					nav?.url.href === capturePage &&
					current?.engine === engine &&
					!profile &&
					auto
				)
					start(undefined, true)
				if (press && accepted && !signal.aborted) onclose()
			},
		})
		capturePage = nav?.url.href
		capture = recorder
		if (press)
			press.stop = () => {
				if (capture !== recorder) return
				if (stage === 'connecting') {
					cancel()
					onclose()
				} else if (stage === 'listening') recorder.stop()
			}
		void recorder.start()
	}
	let mounted = $state<HTMLDialogElement>()
	// A receipt stays open while the destination is usable. Reserve the area
	// actually covered, including the safe inset when the mobile header hides.
	$effect(() => {
		const node = mounted
		if (!node || !(small || compact) || ondictate || !nav || nav.current.task) return
		const main = document.getElementById('main-content')
		if (!main) return
		let frame = 0
		const position = () => {
			frame = 0
			const overlap = Math.ceil(node.offsetTop + node.offsetHeight - main.getBoundingClientRect().top + 8)
			const value = Math.max(0, overlap) + 'px'
			if (main.style.getPropertyValue('--voice-space') !== value)
				main.style.setProperty('--voice-space', value)
		}
		// Changing padding can resize both the observed page and its children.
		// Measure the first layout now, then coalesce observer updates outside
		// the current notification cycle so that WebKit finishes every delivery.
		const schedule = () => {
			if (!frame) frame = requestAnimationFrame(position)
		}
		const size = new ResizeObserver(schedule)
		size.observe(node, { box: 'border-box' })
		size.observe(main, { box: 'border-box' })
		window.addEventListener('resize', schedule)
		position()
		return () => {
			size.disconnect()
			window.removeEventListener('resize', schedule)
			cancelAnimationFrame(frame)
			main.style.removeProperty('--voice-space')
		}
	})
	$effect(() => {
		const node = mounted
		const home = document.getElementById('app')
		if (!node || !home || !nav?.current.task) return
		return joinTaskLayer(node, home)
	})
	function mount(dialog: HTMLDialogElement) {
		// Keep the panel visible when the mobile shell hides its title bar.
		const root = document.getElementById('app')
		root?.dispatchEvent(new Event('voice-replace'))
		if (ondictate && dialog.closest('.ar-dock')) dialog.dataset.fromDock = ''
		root?.append(dialog)
		root?.addEventListener('voice-replace', onclose, { signal })
		dialog.show()
		mounted = dialog
		const escape = (e: KeyboardEvent) => {
			if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing) {
				const owner = e.target instanceof Element ? e.target.closest('dialog[open]') : null
				if (owner && owner !== dialog && owner !== dialog.parentElement) return
				e.preventDefault()
				e.stopPropagation()
				onclose()
			}
		}
		window.addEventListener('keydown', escape, true)
		return () => {
			window.removeEventListener('keydown', escape, true)
			dialog.close()
			dialog.remove()
		}
	}
	onMount(() => {
		if (session.deviceSid)
			void getNativeAndroidClientInfo().then((info) => {
				availableVoice = !!info?.capabilities.speechPlayback
			})
		void load().then(async () => {
			if (signal.aborted) return
			if (settingsRequest) {
				await tick()
				if (!signal.aborted && !document.hidden) sourceSelect?.focus()
			} else if (promptOnly) {
				await tick()
				if (!signal.aborted && !document.hidden) commandBox?.focus({ preventScroll: true })
			} else if (held?.active && ondictate) {
				if (pendingSync || (pref.dictationOverride && !current?.engine && pref.confirmedSource !== source))
					show = true
				else start(held)
			} else if (
				!ondictate &&
				!pendingSync &&
				auto &&
				current?.engine &&
				!profile &&
				!document.hidden &&
				!show &&
				!text
			)
				start()
		})
	})
	onDestroy(() => {
		life.abort()
		cancel()
		release?.()
	})
</script>

<dialog
	data-follows-navigation
	class={['voice-unit', { minimal: small || compact, 'v-compact': compact }]}
	aria-label={heading}
	{@attach mount}
>
	<header>
		<small>VO / {ondictate ? '02' : '01'}</small>
		<strong>{heading}</strong>
		{#if capture}
			<div class={['v-signal', { live }]} aria-hidden="true">
				{#each bars as amplitude, i (i)}<i style:transform={'scaleY(' + Math.max(0.09, amplitude) + ')'}
					></i>{/each}
			</div>
			<button
				class="icon-key v-stop"
				disabled={stage === 'finishing' && mode !== 'continuous'}
				title={zh ? '停止并识别' : 'Stop and transcribe'}
				aria-label={zh ? '停止并识别' : 'Stop and transcribe'}
				onclick={stop}
			>
				<Square size={15} fill="currentColor" />
			</button>
		{:else if (small || compact) && current}
			<button
				class="icon-key"
				disabled={!armed || busy || loading || refreshing || failed || missingProfile}
				title={zh ? '开始录音' : 'Start recording'}
				aria-label={zh ? '开始录音' : 'Start recording'}
				onclick={() => start()}
			>
				<Mic size={17} />
			</button>
		{/if}
		{#if !capture && !reviewing}
			<button
				class="icon-key"
				aria-label={zh ? '语音设置' : 'Voice settings'}
				aria-expanded={show}
				disabled={loading || failed || working}
				onclick={() => {
					show = !show
					typingAgain = false
					small = false
				}}
			>
				<Settings2 size={17} />
			</button>
		{/if}
		<button
			class="icon-key"
			aria-label={small || compact ? (zh ? '展开' : 'Expand') : zh ? '收起' : 'Collapse'}
			onclick={() => {
				small = !(small || compact)
				foldedByUser = small && !!capture
				typingAgain = false
				show = false
			}}
		>
			{#if small || compact}<ChevronDown size={18} />{:else}<ChevronUp size={18} />{/if}
		</button>
		<button class="icon-key" aria-label={zh ? '关闭语音面板' : 'Close voice panel'} onclick={onclose}>
			<X size={18} />
		</button>
	</header>
	<div class="v-body">
		{#if loading}<small class={{ 'v-connection-check': !ondictate }}>
				{zh ? '正在读取可用连接…' : 'Loading connections…'}
			</small>
		{:else if refreshing}<small role="status">
				{zh ? '正在核对可用连接…' : 'Checking available connections…'}
			</small>
		{:else if failed}
			<div class="v-line">
				<p role="alert">
					{zh ? '未能读取可用连接。' : 'Could not load connections.'}
				</p>
				<button class="action" onclick={() => void load()}>
					{localize('sharing.retry', zh ? '重试' : 'Retry')}
				</button>
			</div>
		{/if}
		{#if capture || working}
			<div class="v-line">
				<small role="status">
					{#if capture && nav?.preparingPage}
						{zh ? '正在切换页面，暂停识别…' : 'Switching pages. Recognition paused…'}
					{:else if held?.active && stage !== 'connecting'}
						{held.discard
							? zh
								? '松开取消'
								: 'Release to cancel'
							: zh
								? '松开输入 · 上滑取消'
								: 'Release to insert · Slide up to cancel'}
					{:else}
						{phase === 'convert'
							? zh
								? '正在转换音频…'
								: 'Converting audio…'
							: phase === 'upload'
								? zh
									? '正在上传并转写…'
									: 'Sending and transcribing…'
								: working
									? zh
										? '正在定位…'
										: 'Finding…'
									: stage === 'connecting'
										? zh
											? '正在连接麦克风…'
											: 'Connecting microphone…'
										: stage === 'listening'
											? live
												? zh
													? '正在收音'
													: 'Listening'
												: zh
													? '等待说话'
													: 'Ready'
											: zh
												? '正在识别…'
												: 'Transcribing…'}
					{/if}
					{#if elapsed > 0}
						· {elapsed.toFixed(1)} s{/if}
				</small>
				<button class="action" onclick={cancel}>{localize('misc.cancel', zh ? '取消' : 'Cancel')}</button>
			</div>
		{/if}
		{#if !captionsHidden && heard && (ondictate || !sensitiveSpeech(heard))}<p class="v-heard" title={heard}>
				{heard}
			</p>{/if}
		{#if !captionsHidden && hint && capture && !working && !nav?.preparingPage}
			<p class="v-prediction" data-command-prediction>
				{#if hint.status === 'matching'}
					{zh ? '正在理解 · 等待说完' : 'Interpreting · waiting for your final words'}
				{:else if hint.status === 'failed'}
					{zh ? '暂时无法预判 · 等待说完' : 'Preview unavailable · still listening'}
				{:else if hint.page}
					{zh ? '可能前往' : 'Likely destination'} · {localize('voiceNav.pages.' + hint.page, pages[hint.page][locale])}
				{:else}
					{zh ? '已预判 · 等待说完' : 'Preview ready · waiting for your final words'}
				{/if}
			</p>
		{:else if output && !nav?.preparingPage}
			<div class="v-receipt">
				<p class="v-output" role="status">
					{#if capture && stage === 'listening' && result?.choices.length && (result.prompt === 'project' || result.prompt === 'choose')}
						{messages[result.choices.length === 1 ? 'confirmChoice' : 'choose'][locale]}
					{:else}
						{output}
					{/if}
				</p>
				{#if arrival && arrival.to === nav?.url.href}
					<a href={arrival.from} data-navigation-return onclick={returnToPage}>
						{zh ? '返回上一页' : 'Go back'}
					</a>
				{/if}
			</div>
		{/if}
		{#if problem}<p role="alert">{problem}</p>{/if}
		{#if !small}
			{#if draft && !busy}
				<div class="v-drafts">
					<button class="action solid" data-navigation-draft onclick={() => append()}>
						<span>{zh ? '追加到草稿 · 只加文字' : 'Append text to draft'}</span>
					</button>
					{#if reference}
						<button class="action frame" data-navigation-draft-link onclick={() => append(reference)}>
							<span>{zh ? '追加文字和链接 · ' : 'Append text and link · '}{reference.label}</span>
						</button>
					{/if}
					<button class="action frame" data-voice-draft onclick={transfer}>
						<span>{zh ? '另开对话 · 只加文字' : 'New conversation · Text only'}</span>
					</button>
				</div>
			{/if}
			{#if result?.choices.length}
				<ol bind:this={choiceList}>
					{#each result.choices as c, i (i)}
						<li>
							<button disabled={working} onkeydown={focusChoice} onclick={() => choose(c)}>
								<b>{i + 1}</b><span>
									{c.label || localize('voiceNav.pages.' + c.page, pages[c.page][locale])}<small>
										{[c.label ? localize('voiceNav.pages.' + c.page, pages[c.page][locale]) : '', c.detail].filter(Boolean).join(' · ')}
									</small>
								</span>
							</button>
						</li>
					{/each}
				</ol>
			{/if}
			{#if !ondictate && !capture}
				{#if missingProfile}
					<div class="v-profile-issue">
						<p role="alert" id={profileNotice}>
							{zh
								? '原模板已更改或不可用。请重新选择模板，或切换到基础识别。'
								: 'Your profile changed or is unavailable. Select a profile again or use basic mode.'}
						</p>
						<button
							type="button"
							class="action"
							data-basic-voice
							onclick={() => {
								profile = ''
								save('profile')
								commandBox?.focus()
							}}
						>
							{zh ? '使用基础识别' : 'Use basic mode'}
						</button>
					</div>
				{/if}
				{#if reviewing}
					<p role="status">{zh ? '麦克风已关闭，请核对这条指令。' : 'Mic off. Review this command.'}</p>
				{/if}
				<form
					class="v-line"
					onsubmit={(e) => {
						e.preventDefault()
						if (mode === 'continuous' && !document.hidden)
							commandBox?.focus({ preventScroll: true })
						type()
					}}
				>
					{#if reviewing}
						<textarea
							class="v-review"
							bind:this={commandBox}
							aria-label={zh ? '输入指令' : 'Type a command'}
							aria-describedby={missingProfile ? profileNotice : undefined}
							rows={3}
							maxlength={240}
							enterkeyhint="go"
							autocomplete="off"
							disabled={loading}
							readonly={working || refreshing}
							oncompositionstart={() => (composing = true)}
							oncompositionend={() => (composing = false)}
							onkeydown={commandKey}
							bind:value={text}></textarea>
					{:else}
						<input
							type="text"
							bind:this={commandBox}
							aria-label={zh ? '输入指令' : 'Type a command'}
							aria-describedby={missingProfile ? profileNotice : undefined}
							maxlength={240}
							autocomplete="off"
							disabled={loading}
							readonly={working || refreshing}
							oncompositionstart={() => (composing = true)}
							oncompositionend={() => (composing = false)}
							onkeydown={commandKey}
							oninput={() => {
								if (draft) draft = heard = output = problem = ''
							}}
							bind:value={text}
							placeholder={typingAgain && mode === 'continuous'
								? zh
									? '输入下一条指令'
									: 'Type the next command'
								: zh
									? '试试“打开明天的日历”'
									: 'Try “Open my notes”'}
						/>
						<button
							class="icon-key"
							disabled={!text.trim() || working || loading || refreshing || missingProfile}
							aria-label={zh ? '执行指令' : 'Run command'}
						>
							<CornerDownLeft size={17} />
						</button>
					{/if}
				</form>
				{#if reviewing}
					<div class="v-line">
						<button
							class="action primary"
							data-approve-command
							disabled={!text.trim() || refreshing || loading || text.length > 240 || missingProfile}
							onclick={type}
						>
							{resumeRevision !== undefined && resumeRevision === received
								? zh
									? '执行并继续收音'
									: 'Run and resume listening'
								: zh
									? '执行指令'
									: 'Run command'}
						</button>
						<button class="action" onclick={cancel}>{localize('misc.cancel', zh ? '取消' : 'Cancel')}</button>
					</div>
				{/if}
			{/if}
			{#if !busy && !loading && !failed && !reviewing && !compact}
				{#if show}
					<label>
						{zh ? '语音识别' : 'Speech recognition'}
						<select
							bind:this={sourceSelect}
							value={sourceChanged ? '' : source}
							disabled={refreshing}
							onchange={(e) => {
								source = e.currentTarget.value
								sourceChanged = false
								if (ondictate) pref.dictationOverride = true
								rememberSpeech = false
								problem = ''
								save('source')
							}}
						>
							{#if !current || sourceChanged}<option value={sourceChanged ? '' : source}>
									{zh ? '请选择可用连接' : 'Select a connection'}
								</option>{/if}
							{#each recognizers as row}<option value={key(row)}>
									{row.name} · {row.stream ? (zh ? '流式' : 'Live') : zh ? '整段' : 'File'}
								</option>{/each}
						</select>
					</label>
					{#if sourceChanged}
						<small role="status" data-dictation-source-changed>
							{zh
								? '语音识别连接已变更，请确认接收录音的连接后重试。'
								: 'Speech recognition changed. Confirm which connection should receive your recording.'}
						</small>
					{/if}
					{#if ondictate && (pref.dictationOverride || sourceChanged || (source && source !== accountDefault))}
						<button class="action" data-dictation-default disabled={refreshing} onclick={useAccountDefault}>
							{zh ? '使用账号默认连接' : 'Use account default'}
						</button>
					{/if}
					{#if !ondictate && armed && current && !current.engine}
						<label class="v-check">
							<input
								type="checkbox"
								data-remember-speech
								checked={rememberSpeech}
								disabled={refreshing}
								onchange={(e) => {
									rememberSpeech = e.currentTarget.checked
									save('source')
								}}
							/>
							{localize('preferenceSync.rememberSpeech', zh ? '为此账号记住这个连接' : 'Remember this connection for this account')}
						</label>
						<small>
							{localize('preferenceSync.rememberHelp', zh
								? '在网页和手机上同步。每次仍需手动录音。更换连接后需重新勾选。'
								: 'Syncs across web and mobile. Recording still starts manually. Switching connections clears this choice.')}
						</small>
					{:else if !ondictate && !current && recognizers.length}
						<small role="status">
							{source
								? zh
									? '上次选择的识别服务不可用，请重新选择。'
									: 'Your previous speech service is unavailable. Choose another one.'
								: zh
									? '本站识别暂不可用。请选择一个连接，或直接输入指令。'
									: 'Site recognition is unavailable. Choose a connection or type a command.'}
						</small>
					{/if}
					{#if ondictate && armed && current}
						<small>
							{localize('preferenceSync.recognition', zh
								? '识别方式按账号同步。切换连接后，请先确认收音目标。'
								: 'Recognition syncs across devices. Check the destination before recording.')}
						</small>
						<small class="v-hold-hint">
							{zh
								? '也可以在输入框长按麦克风说话。松开输入，上滑取消。'
								: 'You can also hold the mic in the chat. Release to insert, slide up to cancel.'}
						</small>
						<input
							type="file"
							hidden
							bind:this={files}
							accept="audio/*"
							aria-label={zh ? '选择录音文件' : 'Choose an audio file'}
							onchange={(e) => void fileSelected(e.currentTarget)}
							oncancel={() => (selection = undefined)}
						/>
						<button class="action" disabled={refreshing} data-audio-file onclick={pickAudio}>
							{zh ? '转写录音文件' : 'Transcribe an audio file'}
						</button>
						<small>
							{current.name} · {current.engine
								? zh
									? '最长 15 秒'
									: 'Up to 15 seconds'
								: zh
									? '原文件与转换后均不超过 16 MiB'
									: '16 MiB max before and after conversion'}
						</small>
					{/if}
					{#if tidy?.model}
						<label class="v-check">
							<input
								type="checkbox"
								checked={tidy.auto}
								onchange={(e) => {
									if (tidy) tidy.auto = e.currentTarget.checked
								}}
								data-auto-cleanup
							/>
							{zh ? '停止后只整理本次听写' : 'Tidy this dictation when I stop'}
						</label>
						<small>
							{zh ? '仅这次对话，使用' : 'Only for this chat, using'}
							{tidy.model.name} · {zh ? '编辑过文字则跳过自动整理。' : 'Editing skips automatic cleanup.'}
						</small>
						<button
							class="action"
							disabled={!tidy.canTidy}
							data-cleanup
							onclick={() => {
								void tidy?.run()
								show = false
								small = true
							}}
						>
							{zh ? '整理整个草稿' : 'Tidy the entire draft'}
						</button>
					{/if}
					{#if !ondictate}
						<label class="v-check">
							<input
								type="checkbox"
								checked={review}
								onchange={(e) => {
									review = e.currentTarget.checked
									save('review')
								}}
								data-review-first
							/>
							{zh ? '执行前先核对识别文字' : 'Review transcripts before acting'}
						</label>
						<small>
							{zh
								? '核对时会关闭麦克风。确认后才会定位页面或交给阿罗娜。'
								: 'The microphone stops during review. Confirm before navigating or asking Arona.'}
						</small>
						{#if mode !== 'manual'}
							<label>
								{zh ? '什么时候算说完' : 'End of a phrase'}
								<select
									value={delay}
									onchange={(e) => {
										const v = Number(e.currentTarget.value)
										delay = v === 0.5 || v === 0.8 || v === 1.2 ? v : 'adaptive'
										save('delay')
									}}
									data-delay
								>
									<option value="adaptive">{zh ? '自动判断 · 推荐' : 'Adaptive · recommended'}</option>
									{#each [0.5, 0.8, 1.2] as seconds}
										<option value={seconds}>{zh ? '停顿 ' + seconds + ' 秒' : seconds + ' s pause'}</option>
									{/each}
								</select>
							</label>
						{/if}
						{#if current?.engine && !profile}
							<label class="v-check">
								<input
									type="checkbox"
									checked={auto}
									onchange={(e) => {
										auto = e.currentTarget.checked
										save()
									}}
									data-auto-site
								/>
								{zh ? '打开语音控制时开始收音' : 'Listen when I open voice control'}
							</label>
							<small>
								{zh
									? '仅用于本站识别，需关闭阿罗娜理解。选「说完识别」时，如需选择，会再听一次回答。'
									: 'Site recognition only, with Arona interpretation off. In Automatic mode, the mic listens once more if you need to choose.'}
							</small>
						{/if}
						<label>
							{zh ? '复杂指令理解' : 'Interpret complex requests'}
							<select
								data-command-profile
								value={profile}
								onchange={(e) => {
									profile = e.currentTarget.value
									save('profile')
								}}
							>
								<option value="">{zh ? '基础识别 · 不调用大模型' : 'Basic · no language model'}</option>
								{#if missingProfile}<option value={profile} disabled>
										{zh ? '原模板已不可用' : 'Previous profile unavailable'}
									</option>{/if}
								{#each profiles as p}
									<option value={profileKey(p)}>
										{[p.name || (zh ? '默认阿罗娜' : 'Default Arona'), p.model, p.shared_by]
											.filter(Boolean)
											.join(' · ')}
									</option>
								{/each}
							</select>
						</label>
						<small>
							{zh
								? '优先识别明确口令。选择模板后，复杂指令及本次面板最近 4 条成功指令可发给该模型。只查找和翻页。'
								: 'Exact commands run first. A selected model may receive a complex command and up to four previous successful instructions from this panel. Navigation only.'}
						</small>
						{#if !profile && suggested}
							{#if suggestion}
								<button
									class="action"
									onclick={() => {
										if (!suggestion) return
										profile = profileKey(suggestion)
										save('profile')
									}}
								>
									{localize('preferenceSync.enableProfile', zh ? '在此设备启用账号所选模板' : 'Enable your account profile on this device')}
									· {suggestion.name || suggestion.model}
								</button>
							{:else if !refreshing && !deferred}
								<small role="status">
									{localize(
										'preferenceSync.missingProfile',
										zh ? '账号所选模板已变更或不可用。' : 'Your saved profile changed or is unavailable.',
									)}
								</small>
							{/if}
						{/if}
						{#if canAnticipate}
							<label class="v-check">
								<input
									type="checkbox"
									data-command-anticipate
									checked={previewProfile === profile}
									onchange={(e) => {
										previewProfile = e.currentTarget.checked ? profile : undefined
										save()
									}}
								/>
								{zh ? '提前理解复杂指令' : 'Interpret complex speech early'}
							</label>
							<small>
								{zh
									? '仅本次登录和所选模板。说完前可将一段临时字幕交给模型，改口也可能计费。只按最终识别结果操作。'
									: 'For this login and template only. One partial caption per turn may be sent to the model and billed even if corrected. Only final words can trigger navigation.'}
							</small>
						{/if}
						{#if availableVoice}
							<label class="v-check">
								<input
									type="checkbox"
									checked={narrate}
									onchange={(e) => {
										narrate = e.currentTarget.checked
										save()
									}}
								/>{zh ? '简短播报结果，连续收音时静音' : 'Announce results, except during continuous input'}
							</label>
						{/if}
						{#if nav}<AliasBook {session} {book} {nav} {zh} {signal} update={(b) => (book = b)} />{/if}
						<TracePane {session} {zh} />
					{/if}
					{#if availableVoice}
						<label class="v-check">
							<input type="checkbox" bind:checked={$readReplies} />{zh
								? '用本机语音朗读当前对话的新回复'
								: 'Read new replies in the open chat using a device voice'}
						</label>
					{/if}
				{/if}
				<div class="v-mode">
					{#each ['once', 'manual', 'continuous'] as choice, i (choice)}
						<button
							aria-pressed={mode === choice}
							onclick={() => {
								mode = choice as Mode
								save('mode')
							}}
						>
							{(zh ? ['说完识别', '手动停止', '连续收音'] : ['Automatic', 'Manual stop', 'Continuous'])[i]}
						</button>
					{/each}
				</div>
				{#if armed && current}
					<button
						class="action primary v-start"
						disabled={refreshing || missingProfile}
						onclick={() => start()}
					>
						<Mic size={18} />{zh ? '开始录音' : 'Start recording'}
					</button>
					<small>
						{#if ondictate && mode === 'continuous' && current.multiple}
							{zh
								? '连续听写 · 逐句加入草稿，停止前可随时编辑。'
								: 'Continuous dictation · Edit the draft as confirmed sentences arrive.'}
						{/if}
						{current.name} · {current.engine
							? zh
								? '本站识别'
								: 'Site ASR'
							: zh
								? '录音将发至此连接'
								: 'Audio goes to this connection'}
					</small>
				{:else if recognizers.length}
					<small>
						{zh ? '请先选择要使用的语音识别连接。' : 'Choose a speech connection before recording.'}
					</small>
				{:else}
					<small>
						{zh
							? '没有选定的语音服务。请先在模型与共享中配置语音识别。'
							: 'No speech service selected. Configure speech in Models & sharing.'}
					</small>
				{/if}
				{#if nav && !ondictate && !show && !refreshing && !missingProfile && !result && !text && !heard && !problem && !draft}
					<ExampleMenu {nav} {zh} choose={(words) => void run(words, 'example')} />
				{/if}
			{/if}
		{/if}
	</div>
</dialog>
