import {computed, nextTick, onScopeDispose, ref, shallowRef, watch} from 'vue'
import {useI18n} from 'vue-i18n'
import {
	isNavigationFailure,
	NavigationFailureType,
	useRoute,
	useRouter,
	type RouteLocationRaw,
} from 'vue-router'

import {captureClientRequestContext, isClientRequestContextCurrent} from '@/client/requestContext'
import {stageAronaDraftHandoff, takeAronaDraftHandoff} from '@/helpers/aronaDraftHandoff'
import {interpretCommand, type CommandMethod} from '@/client/queries/navigation'
import {calendarDateAt, resolveCalendarWallTime} from '@/helpers/calendar'
import {resolveUserTimezone} from '@/helpers/time/userTimezone'
import {correctedCommand, parseCommand, searchKey, unclearOpening, type Command, type Direction, type Destination, type Target} from '@/helpers/navigation/parse'
import {surfaceCommand} from '@/helpers/navigation/controls'
import {draftReference, offerVoiceDraft} from '@/helpers/navigation/draft'
import {answerSelection, fitsRequest} from '@/helpers/navigation/clarification'
import {completePart, unfinishedPart} from '@/helpers/navigation/continuation'
import {outcome, type TraceStage} from '@/helpers/navigation/trace'
import {isDestination, suggestedTargets} from '@/helpers/navigation/destinations'
import {refineProject, resolveColumn, resolveTarget, resolveUnqualified, type Choice, type Resolution} from '@/helpers/navigation/resolve'
import {useAuthStore} from '@/stores/auth'
import {navigationLibrary} from './library'
import {awaitDestination} from './destinationFocus'
import {condensed, expandRequested, navigated, panelOpen, voiceDestination} from './launcher'
import {resolveNotePosition} from './noteLibrary'
import {conversational, useVoiceIntent} from './useVoiceIntent'
import {useVoiceAliases} from './useVoiceAliases'
import {useVoiceTraces} from './useVoiceTraces'
import {useVoiceSession} from './useVoiceSession'
import {useCommandInput} from './useCommandInput'
import {useNavigationPage} from './page'

type Problem = 'blocked' | 'invalidDate' | 'noPrevious' | 'pick' | 'clarify' | 'restate' | 'unrecognized' | 'noMatch' |
	'noteRequired' | 'segmentUnavailable' | 'tableEdge' |
	'connection' | 'provider' | 'busy' | 'cancelled' | 'timedOut' | 'already' | 'column' | 'edge' | 'noteEdge' | 'profile' | 'noReference'
type Active = {
	check: () => void
	signal: AbortSignal
}

function scrollContent(direction: Direction, surface?: HTMLElement) {
	const target = surface ?? document.querySelector<HTMLElement>(
		'#main-content .calendar-time-scroll, #main-content .conversation[role="log"]',
	) ?? document.scrollingElement
	if (!target) return
	const delta = target.clientHeight * 0.78
	const top = direction === 'bottom' ? target.scrollHeight
		: direction === 'top' ? 0
			: target.scrollTop + (direction === 'up' ? -delta : delta)
	target.scrollTo({
		top,
		behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
	})
}

export function useCommandNavigation(previous: () => string | undefined) {
	const {t} = useI18n({useScope: 'global'})
	const auth = useAuthStore()
	const route = useRoute()
	const router = useRouter()
	const page = useNavigationPage()
	const owner = captureClientRequestContext()
	const text = ref('')
	const reviewing = ref(false)
	const phase = ref<TraceStage>()
	const problem = ref<Problem>()
	const selection = shallowRef<Resolution>()
	const choices = computed(() => selection.value?.choices ?? [])
	const draftAvailable = computed(() => problem.value === 'blocked' && speech.assistant.value &&
		!phase.value && !speech.stage.value && offerVoiceDraft(text.value))
	const draftLink = computed(() => {
		const reference = draftAvailable.value && draftReference(text.value, route)
		if (!reference) return
		return {
			label: t('voiceNav.pages.' + reference.page) + ' #' + reference.id,
			path: router.resolve(reference.route).path,
		}
	})
	let job: AbortController | undefined
	let confirmed = ''
	let candidate = ''
	let fragment = ''
	let fragmentTimer: ReturnType<typeof setTimeout> | undefined
	let pending: {message: string, canReturn: boolean, page?: Destination, draft?: boolean} | undefined

	function dropFragment() {
		clearTimeout(fragmentTimer)
		fragment = ''
	}

	const speech = useCommandInput((value, review, engine, resumeAfterReview) => {
		text.value = value
		if (review) {
			traces.finish('review')
			reviewing.value = true
			return
		}
		// In noisy places users can choose to check the final words before
		// sending them to any intent model or opening a page. A stop request
		// must always release the microphone without another interaction.
		if ((speech.reviewFirst.value || unclearOpening(value)) &&
			parseCommand(value, today(), page.value?.kind).kind !== 'cancel') {
			dropFragment()
			intent.clearPreview()
			if (!speech.reviewFirst.value) speech.interrupt()
			// While the user edits a transcript the physical mic is closed.
			// Only confirming it may continue a previously continuous session.
			session.running.value = resumeAfterReview
			traces.submit()
			traces.finish('review')
			reviewing.value = true
			return
		}
		if (resumeAfterReview && session.running.value && !selection.value) {
			// A long thinking pause may have closed a provider segment.
			// Resume with the same microphone and no interpretation request.
			const previous = fragment
			dropFragment()
			const prefix = unfinishedPart(value)
			if (prefix && !previous) {
				fragment = prefix
				intent.clearPreview()
				traces.submit()
				traces.finish('incomplete')
				text.value = ''
				const hint = {raw: value, message: t('voiceNav.continueSpeaking'), canReturn: false}
				session.last.value = hint
				fragmentTimer = setTimeout(() => {
					dropFragment()
					if (session.last.value === hint) session.last.value = undefined
				}, 12000)
				session.listenAgain()
				return
			}
			if (previous) text.value = completePart(previous, value, today())
		}
		submit(false, engine === 'local' && speech.autoStart.value && !selection.value)
	})
	const {allowAssistant} = speech
	const traces = useVoiceTraces(speech)
	watch(phase, value => traces.current?.mark(value, performance.now()), {flush: 'sync'})
	const session = useVoiceSession(speech, valid)
	const today = () => calendarDateAt(new Date(), resolveUserTimezone(auth.settings?.timezone))
	const aliases = useVoiceAliases(speech)
	const intent = useVoiceIntent(speech, page, today, () =>
		!speech.reviewFirst.value && valid() && !selection.value && !phase.value && !fragment &&
		aliases.canPredict(speech.partial.value),
	)

	function close() {
		cancel()
		panelOpen.value = false
	}

	function interrupt() {
		traces.finish('cancelled')
		dropFragment()
		session.pause()
		intent.clearPreview()
		abort()
	}

	function cancel() {
		interrupt()
		condensed.value = false
	}

	function abort(keepCapture = false) {
		pending = undefined
		reviewing.value = false
		job?.abort()
		job = undefined
		if (!keepCapture) speech.interrupt()
		phase.value = undefined
		problem.value = undefined
	}

	function edit(value: string) {
		// Editing takes over from the microphone. Keep the dock in place:
		// switching a native dialog to modal here steals IME focus and
		// makes the whole page inert while entering the next command.
		interrupt()
		text.value = value
	}

	function clear() {
		edit('')
		selection.value = undefined
	}

	function record() {
		if (speech.stage.value === 'listening') return speech.stop()
		if (speech.stage.value || phase.value) return cancel()
		interrupt()
		speech.start()
	}

	function valid() {
		return panelOpen.value && !document.hidden && isClientRequestContextCurrent(owner)
	}

	async function execute(run: (active: Active) => Promise<void>, selectionAction = false) {
		if (!valid()) return close()
		abort(session.running.value && !speech.stage.value)
		traces.submit(selectionAction)
		const controller = new AbortController()
		job = controller
		const active = {
			signal: controller.signal,
			check() {
				controller.signal.throwIfAborted()
				if (!valid()) throw new DOMException('Context changed', 'AbortError')
			},
		}
		const timeout = setTimeout(() => {
			if (job !== controller) return
			traces.finish('expired')
			cancel()
			problem.value = 'timedOut'
		}, 32000)
		controller.signal.addEventListener('abort', () => clearTimeout(timeout), {once: true})
		try {
			phase.value = 'matching'
			await run(active)
			active.check()
			const receipt = pending
			intent.clearPreview()
			if (problem.value) traces.finish(outcome(problem.value))
			else if (receipt) traces.finish('done')
			else if (selection.value) traces.finish(choices.value.length ? 'choose' : 'miss', choices.value.length)
			else traces.finish('done')
			if (receipt?.draft) return close()
			if (receipt) {
				intent.remember(confirmed, receipt.page)
				selection.value = undefined
				candidate = ''
				const raw = text.value
				text.value = ''
				void session.success({
					raw,
					message: receipt.message,
					canReturn: receipt.canReturn,
				})
			} else if (selection.value) {
				candidate = confirmed
				if (!choices.value.length && !session.running.value) session.expand()
			}
		} catch (error) {
			if (job !== controller || !valid()) return
			const status = (error as {status?: number})?.status
			traces.finish(status === 429 ? 'busy' : status === 401 || status === 403 ? 'forbidden' :
				status === 404 ? 'miss' : 'network')
			problem.value = status === 429 ? 'busy'
				: status === 403 || status === 404 ? 'noMatch'
					: phase.value === 'assistant' || phase.value === 'local' ? 'provider'
						: 'connection'
		} finally {
			clearTimeout(timeout)
			if (job === controller) {
				phase.value = undefined
				job = undefined
				// A missed destination shouldn't require a new mic gesture.
				// Stop on transport, auth, review, timeout and provider failures.
				const retry = problem.value && ['unrecognized', 'pick', 'clarify', 'restate', 'noMatch', 'invalidDate', 'noReference', 'noteEdge', 'edge'].includes(problem.value)
				if (session.running.value && (retry || (!problem.value && selection.value && !choices.value.length))) {
					const message = problem.value ? t('voiceNav.errors.' + problem.value) : t('voiceNav.prompt.' + selection.value?.prompt)
					session.last.value = {raw: text.value, message, canReturn: false}
					text.value = ''
					problem.value = undefined
					if (!choices.value.length && !selection.value?.narrowProject && !selection.value?.narrowDocument) {
						selection.value = undefined
					}
					session.listenAgain()
				} else if (problem.value) session.expand()
			}
		}
	}

	function library(active: Active) {
		// Calendar, history and Arona store their project scope in a query.
		// Resolution still requires a readable project in the account's list.
		const scoped = route.name === 'calendar' || route.name === 'tcy-ai' || route.name === 'projects.history'
		const id = scoped ? route.query.project : route.params.projectId
		const project = typeof id === 'string' && /^[1-9]\d*$/u.test(id) ? Number(id) : undefined
		return navigationLibrary(active.check, active.signal, project, Number(route.params.spaceId) || undefined)
	}

	function arrived(message: string, canReturn = false, page?: Destination) {
		pending = {message, canReturn, page}
	}

	async function go(active: Active, address: RouteLocationRaw, destination?: Destination, label?: string) {
		active.check()
		phase.value = 'opening'
		const href = router.resolve(address).fullPath
		// Lazy imports and leave guards can outlive a cancel or an account switch.
		const expected = {path: href}
		const remove = router.beforeResolve(to => {
			if (to.fullPath === href || to.redirectedFrom?.fullPath === href) {
				if (active.signal.aborted || !valid()) return false
				expected.path = to.fullPath
				voiceDestination.value = expected
			}
		})
		try {
			const failure = await router.push(address)
			active.check()
			if (!failure) {
				if (route.fullPath !== expected.path) return close()
				navigated.value++
				const name = destination ? t('voiceNav.pages.' + destination) : ''
				const visible = label ? Array.from(label).slice(0, 40).join('') : ''
				const title = visible && visible !== name ? name + ' · ' + visible : name
				arrived(title ? t('voiceNav.opened', {page: title}) : t('voiceNav.returned'), true, destination)
				return
			}
			if (isNavigationFailure(failure, NavigationFailureType.duplicated)) {
				arrived(t('voiceNav.errors.already'), false, destination)
				if (address && typeof address !== 'string' && 'hash' in address && address.hash === '#compass-library') {
					document.getElementById('compass-library')?.scrollIntoView()
				}
				if (route.name === 'calendar' && route.query.at) {
					document.querySelector('.calendar-focus-time')?.scrollIntoView({block: 'center', inline: 'nearest'})
				}
			} else {
				problem.value = 'cancelled'
			}
		} finally {
			remove()
			if (voiceDestination.value === expected) voiceDestination.value = undefined
		}
	}

	function takeReceipt() {
		const receipt = pending
		pending = undefined
		return receipt
	}

	async function accept(active: Active, item: Choice) {
		active.check()
		if ('column' in item) {
			const board = page.value
			if (board?.kind !== 'board') {
				problem.value = 'column'
				return
			}
			const index = board.columns().findIndex(col => col.id === item.column && col.title === item.label)
			if (index < 0 || !await board.select(item.column)) {
				active.check()
				problem.value = 'column'
				return
			}
			active.check()
			if (page.value !== board) return
			arrived(t('voiceNav.atColumn', {position: index + 1}), false, 'board')
			return
		}
		if (item.page === 'aronaPreferences' && route.name === 'tcy-ai') {
			return go(active, {
				name: 'tcy-ai',
				query: {
					chat: route.query.chat,
					project: route.query.project,
					panel: 'preferences',
				},
			}, item.page)
		}
		if ('route' in item) {
			await go(active, item.route, item.page, item.label)
			if (!item.focus) return
			const opened = takeReceipt()
			if (!opened) return
			const ready = await awaitDestination(item.focus, page, route, active.signal)
			active.check()
			if (!ready || !await controlPage(active, item.focus)) {
				problem.value = item.focus.kind === 'column' ? 'column' : 'noteRequired'
				return
			}
			// A column name can still need clarification after the board
			// opens. Only announce success when the child is in view.
			if (pending) pending = {...opened, message: pending.message}
			return
		}
		const result = await resolveTarget(item.target, library(active), item.projectId)
		await display(active, result)
	}

	async function display(active: Active, result: Resolution) {
		active.check()
		if (!result.prompt && result.choices.length === 1) return accept(active, result.choices[0])
		selection.value = result
	}

	async function recall(active: Active, page: Destination, position?: number) {
		const target = intent.recall(page, position)
		if (!target) {
			problem.value = 'noReference'
			return
		}
		phase.value = 'matching'
		await display(active, await resolveTarget(target, library(active)))
	}

	async function controlPage(active: Active, command: Command) {
		const surface = page.value
		if (command.kind === 'calendarStep' && surface?.kind === 'calendar') {
			const next = surface.step(command)
			if (next) await go(active, next, 'calendar')
			else problem.value = 'invalidDate'
			return true
		}
		if (command.kind === 'noteSection' && surface?.kind === 'notes') {
			const shown = await surface.section(command.section, active.signal, command.segmentId)
			active.check()
			if (shown && page.value === surface) arrived(t('voiceNav.noteSection.' + command.section))
			else problem.value = command.segmentId ? 'segmentUnavailable' : 'noteRequired'
			return true
		}
		if (command.kind === 'noteIndex' || command.kind === 'notePage' || command.kind === 'noteStep') {
			const target = await resolveNotePosition(command, surface?.kind === 'notes' ? surface : undefined, active.check)
			active.check()
			if (target) await accept(active, target)
			else problem.value = 'noteEdge'
			return true
		}
		if (command.kind === 'column' && surface?.kind === 'board') {
			const result = resolveColumn(command, surface.columns(), surface.currentId())
			if (result.choices.length) await display(active, result)
			else problem.value = 'move' in command ? 'edge' : 'column'
			return true
		}
		if (command.kind === 'tablePan' && surface?.kind === 'table') {
			if (surface.pan(command.direction)) arrived(t('voiceNav.scrolled.' + command.direction))
			else problem.value = 'tableEdge'
			return true
		}
		if (command.kind === 'scroll') {
			await nextTick()
			active.check()
			if (page.value === surface) {
				arrived(t('voiceNav.scrolled.' + command.direction))
				const scroller = surface && 'scroller' in surface ? surface.scroller() : undefined
				const scrollInside = surface?.kind === 'board' || (scroller && scroller.clientHeight > 0 && scroller.scrollHeight > scroller.clientHeight)
				scrollContent(command.direction, scrollInside ? scroller : undefined)
			}
			return true
		}
		return false
	}

	async function classify(active: Active, method: CommandMethod, input: string, today: string, scoped?: Target) {
		const surface = page.value
		active.check()
		phase.value = method
		const preview = method === 'assistant' && intent.reusesPreview(input)
		const result = method === 'assistant' ? await intent.classify(input, active.signal)
			: await interpretCommand(method, input, active.signal)
		active.check()
		if (!result) {
			problem.value = 'profile'
			return true
		}
		const item = result.intent
		traces.current?.diagnose(result.reason, preview)
		phase.value = 'matching'
		if (scoped && (item?.control !== undefined || item?.reference !== undefined)) return false
		if (item?.control !== undefined) {
			if (method !== 'assistant' || !surface || surface !== page.value || result.suggest_only) return false
			const motion = surfaceCommand(item, surface.kind, input)
			return motion ? controlPage(active, motion) : false
		}
		if (item?.reference !== undefined) {
			if (method !== 'assistant' || !allowAssistant.value || result.suggest_only ||
				item.subject || item.view || item.period || item.note_filter || item.in_project ||
				item.current_project || item.section || item.column || !isDestination(item.page)) return false
			await recall(active, item.page, item.reference)
			return true
		}
		const targets = suggestedTargets(result, input, today, method === 'assistant' ? intent.previous.value : [])
		if (scoped && targets.some(target => !fitsRequest(target, scoped))) return false
		if (!targets.length || (result.suggest_only && method === 'local' && allowAssistant.value && speech.assistant.value)) {
			return false
		}
		if (result.suggest_only) {
			selection.value = {
				prompt: 'choose',
				choices: targets.map(target => ({page: target.page, target})),
			}
		} else {
			await display(active, await resolveTarget(targets[0], library(active)))
		}
		return true
	}

	async function interpret(active: Active, input: string, requestAssistant: boolean) {
		const timezone = resolveUserTimezone(auth.settings?.timezone)
		const today = calendarDateAt(new Date(), timezone)
		const surface = page.value
		const answer = answerSelection(input, selection.value)
		if (answer?.kind === 'subset' && selection.value) {
			traces.current?.via('selection')
			selection.value = {...selection.value, choices: answer.choices}
			return
		}
		const command = answer && answer.kind !== 'subset' ? answer : parseCommand(input, today, surface?.kind)
		if (surface?.kind === 'calendar' && command.kind === 'open' && command.target.page === 'calendar' &&
			!command.target.subject && command.target.date && typeof route.query.project === 'string' &&
			/^[1-9]\d*$/u.test(route.query.project) && !/(?:全部|所有|\ball projects\b)/iu.test(input)) {
			command.target.current = true
		}
		if (command.kind === 'clarify') {
			// A running mic already displays the choice and a spoken reply
			// hint. Re-arm it, without turning a typed exchange into recording.
			if (session.running.value && choices.value.length) return
			problem.value = choices.value.length === 1 ? 'clarify' : 'pick'
			return
		}
		// Once a new command replaces the pending question (even if it
		// fails), “yes” must never approve an older suggestion.
		const narrow = selection.value?.narrowProject
		const document = selection.value?.narrowDocument
		const named = choices.value.filter(item => item.label && searchKey(input) === searchKey(item.label))
		confirmed = (command.kind === 'pick' || command.kind === 'confirm') && candidate ? candidate : input
		if (command.kind !== 'pick' && command.kind !== 'confirm') selection.value = undefined
		if (command.kind === 'open' && command.target.at &&
			resolveCalendarWallTime(command.target.date + 'T' + command.target.at, timezone).kind !== 'valid') {
			problem.value = 'invalidDate'
			return
		}
		if (command.kind === 'cancel') return close()
		if (command.kind === 'decline') return arrived(t('voiceNav.declined'))
		if (command.kind === 'voiceSettings') {
			session.expand()
			text.value = ''
			speech.showSettings.value = true
			return
		}
		if (command.kind === 'recall') return recall(active, command.page)
		if (command.kind === 'blocked' || command.kind === 'invalidDate' || command.kind === 'restate') {
			problem.value = command.kind
			return
		}
		if (command.kind === 'pick' || command.kind === 'confirm') {
			traces.current?.via('selection')
			const picked = command.kind === 'pick'
				? choices.value[command.index]
				: choices.value.length === 1 ? choices.value[0] : undefined
			if (picked) return accept(active, picked)
			problem.value = 'pick'
			return
		}
		if (command.kind === 'back') {
			const back = previous()
			if (back) return go(active, back)
			problem.value = 'noPrevious'
			return
		}
		if (await controlPage(active, command)) return
		active.check()
		if (named.length === 1) {
			traces.current?.via('selection')
			confirmed = candidate || input
			return accept(active, named[0])
		}
		const target = command.kind === 'open' ? command.target : undefined
		const taskScope = target?.page === 'task' && (target.inProject || target.current) ? target : undefined
		if (!requestAssistant || document?.projectId || document?.lookup || document?.focus || narrow?.focus ||
			narrow?.page === 'task') {
			if (document && (command.kind === 'match' && command.name ||
				target?.page === document.page && target.subject && !taskScope && !target.focus)) {
				const name = command.kind === 'match' ? command.name : target?.subject
				if (name && document.lookup) return display(active, await resolveTarget({
					page: 'notes',
					lookup: {...document.lookup, topic: name},
					focus: document.focus,
				}, library(active)))
				if (name) return display(active, await resolveTarget({
					page: document.page,
					subject: name,
					focus: document.focus,
					...(document.projectId ? {inProject: '#' + document.projectId} : {}),
				}, library(active)))
			}
			if (narrow && command.kind === 'match' && command.name) {
				return display(active, await resolveTarget(refineProject(narrow, command.name), library(active)))
			}
		}
		if (command.kind === 'match' || command.kind === 'open') {
			const shortcut = await aliases.lookup(input)
			active.check()
			if (shortcut) {
				traces.current?.via('shortcut')
				// Remember only the public page category in remote context.
				confirmed = shortcut.page
				return display(active, await resolveTarget(shortcut, library(active)))
			}
		}
		if (!requestAssistant) {
			if (allowAssistant.value && !taskScope && !target?.lookup && conversational(input, command)) {
				if (!await classify(active, 'assistant', input, today)) problem.value = 'unrecognized'
				return
			}
			if (command.kind === 'open') {
				const result = await resolveTarget(command.target, library(active))
				active.check()
				if (result.choices.length || !allowAssistant.value || !command.target.subject ||
					taskScope || target?.focus || result.prompt === 'noAccess') return display(active, result)
				if (await classify(active, 'assistant', input, today, command.target)) return
				return display(active, result)
			}
			if (command.kind === 'match' && command.name) {
				const result = await resolveUnqualified(command.name, library(active))
				active.check()
				if (result.choices.length) return display(active, result)
			}
			if (speech.loading.value) await speech.reload()
			active.check()
			if (!allowAssistant.value && speech.local.value && await classify(active, 'local', input, today)) return
		}
		if ((requestAssistant || allowAssistant.value) &&
			await classify(active, 'assistant', input, today, target)) return
		problem.value = 'unrecognized'
	}

	// Explicit click only. Use the same one-use, in-memory transfer as
	// transcripts. Do not send anything to a model or change the chat profile.
	function openDraft(withLink = false) {
		if (!valid() || !draftAvailable.value || withLink && !draftLink.value) return
		const link = withLink ? draftLink.value : undefined
		const words = text.value.trim() + (link ? '\n\n[' + link.label + '](' + link.path + ')' : '')
		interrupt()
		void execute(async active => {
			const id = stageAronaDraftHandoff(words)
			const query = route.name === 'tcy-ai'
				? {chat: route.query.chat, project: route.query.project}
				: {}
			try {
				await go(active, {name: 'tcy-ai', query: {...query, notesDraft: id}}, 'arona')
				active.check()
				if (pending) pending.draft = true
			} finally {
				if (!pending?.draft) takeAronaDraftHandoff(id)
			}
		})
	}

	function submit(requestAssistant = false, followUp = false) {
		const input = correctedCommand(text.value.trim())
		if (!input || speech.stage.value || phase.value) return
		void execute(async active => {
			await interpret(active, input, requestAssistant)
			if ((!followUp && !session.running.value) || !choices.value.length || problem.value) return
			await nextTick()
			active.check()
			if (session.running.value) session.listenAgain()
			else if (speech.local.value && speech.source.value === 'local' && speech.autoStart.value) speech.start()
		})
	}

	function choose(choice: Choice) {
		if (phase.value || !choices.value.includes(choice)) return
		confirmed = candidate || text.value
		void execute(active => accept(active, choice), true)
	}

	watch([speech.mode, speech.source, speech.siteEngine, speech.pause, speech.reviewFirst, speech.speechID,
		speech.profileID, speech.allowAssistant], () => {
		if (job || session.running.value || speech.stage.value) cancel()
	}, {flush: 'sync'})
	watch(expandRequested, cancel, {flush: 'sync'})
	watch(session.running, active => { if (!active) dropFragment() }, {flush: 'sync'})
	watch(panelOpen, open => {
		if (!open) cancel()
	}, {flush: 'sync'})
	onScopeDispose(cancel)

	return {
		page,
		traceBuffer: traces.buffer,
		aliases,
		session,
		anticipating: intent.anticipating,
		tentativePage: intent.tentativePage,
		condensed,
		speech,
		phase,
		problem,
		choices,
		selection,
		reviewing,
		text,
		draftAvailable,
		draftLink,
		openDraft,
		allowAssistant,
		submit,
		choose,
		cancel,
		edit,
		clear,
		record,
	}
}
