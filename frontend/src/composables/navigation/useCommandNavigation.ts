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
import {interpretCommand, type CommandMethod} from '@/client/queries/navigation'
import {calendarDateAt, resolveCalendarWallTime} from '@/helpers/calendar'
import {resolveUserTimezone} from '@/helpers/time/userTimezone'
import {correctedCommand, parseCommand, searchKey, type Direction, type Destination} from '@/helpers/navigation/parse'
import {isDestination, suggestedTargets} from '@/helpers/navigation/destinations'
import {refineProject, resolveColumn, resolveTarget, type Choice, type Resolution} from '@/helpers/navigation/resolve'
import {useAuthStore} from '@/stores/auth'
import {navigationLibrary} from './library'
import {condensed, expandRequested, navigated, panelOpen, voiceDestination} from './launcher'
import {resolveNotePosition} from './noteLibrary'
import {conversational, useVoiceIntent} from './useVoiceIntent'
import {useVoiceSession} from './useVoiceSession'
import {useCommandInput} from './useCommandInput'
import {useNavigationPage} from './page'

type Problem = 'blocked' | 'invalidDate' | 'noPrevious' | 'pick' | 'clarify' | 'unrecognized' | 'noMatch' |
	'noteRequired' | 'tableEdge' |
	'connection' | 'provider' | 'busy' | 'cancelled' | 'timedOut' | 'already' | 'column' | 'edge' | 'noteEdge' | 'profile' | 'noReference'
type Phase = 'matching' | 'local' | 'assistant' | 'opening'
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
	const phase = ref<Phase>()
	const problem = ref<Problem>()
	const selection = shallowRef<Resolution>()
	const choices = computed(() => selection.value?.choices ?? [])
	let job: AbortController | undefined
	let confirmed = ''
	let candidate = ''
	let pending: {message: string, canReturn: boolean, page?: Destination} | undefined

	const speech = useCommandInput((value, review, engine, resumeAfterReview) => {
		text.value = value
		if (review) {
			reviewing.value = true
			return
		}
		// In noisy places users can choose to check the final words before
		// sending them to any intent model or opening a page. A stop request
		// must always release the microphone without another interaction.
		if (speech.reviewFirst.value && parseCommand(value, today(), page.value?.kind).kind !== 'cancel') {
			// While the user edits a transcript the physical mic is closed.
			// Only confirming it may continue a previously continuous session.
			session.running.value = resumeAfterReview
			reviewing.value = true
			return
		}
		submit(false, engine === 'local' && speech.autoStart.value && !selection.value)
	})
	const {allowAssistant} = speech
	const session = useVoiceSession(speech, valid)
	const today = () => calendarDateAt(new Date(), resolveUserTimezone(auth.settings?.timezone))
	const intent = useVoiceIntent(speech, page, today, () => !speech.reviewFirst.value && valid() && !selection.value && !phase.value)

	function close() {
		cancel()
		panelOpen.value = false
	}

	function interrupt() {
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

	async function execute(run: (active: Active) => Promise<void>) {
		if (!valid()) return close()
		abort(session.running.value && !speech.stage.value)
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
				const retry = problem.value && ['unrecognized', 'pick', 'clarify', 'noMatch', 'invalidDate', 'noReference', 'noteEdge', 'edge'].includes(problem.value)
				if (session.running.value && (retry || (!problem.value && selection.value && !choices.value.length))) {
					const message = problem.value ? t('voiceNav.errors.' + problem.value) : t('voiceNav.prompt.' + selection.value?.prompt)
					session.last.value = {raw: text.value, message, canReturn: false}
					text.value = ''
					problem.value = undefined
					if (!choices.value.length) selection.value = undefined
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
		return navigationLibrary(active.check, project, Number(route.params.spaceId) || undefined)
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
		if ('route' in item) return go(active, item.route, item.page, item.label)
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

	async function classify(active: Active, method: CommandMethod, input: string, today: string) {
		active.check()
		phase.value = method
		const result = method === 'assistant' ? await intent.classify(input, active.signal)
			: await interpretCommand(method, input, active.signal)
		active.check()
		if (!result) {
			problem.value = 'profile'
			return true
		}
		const item = result.intent
		if (item?.reference !== undefined) {
			if (method !== 'assistant' || !allowAssistant.value || result.suggest_only ||
				item.subject || item.view || item.period || !isDestination(item.page)) return false
			await recall(active, item.page, item.reference)
			return true
		}
		const targets = suggestedTargets(result, input, today, method === 'assistant' ? intent.previous.value : [])
		if (!targets.length || (result.suggest_only && method === 'local' && allowAssistant.value && speech.assistant.value)) {
			return false
		}
		phase.value = 'matching'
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
		const command = parseCommand(input, today, surface?.kind)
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
		if (command.kind === 'blocked' || command.kind === 'invalidDate') {
			problem.value = command.kind
			return
		}
		if (command.kind === 'pick' || command.kind === 'confirm') {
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
		if (command.kind === 'calendarStep' && surface?.kind === 'calendar') {
			const next = surface.step(command)
			if (next) return go(active, next, 'calendar')
			problem.value = 'invalidDate'
			return
		}
		if (command.kind === 'noteSection' && surface?.kind === 'notes') {
			const shown = await surface.section(command.section)
			active.check()
			if (shown && page.value === surface) arrived(t('voiceNav.noteSection.' + command.section))
			else problem.value = 'noteRequired'
			return
		}
		if (command.kind === 'noteIndex' || command.kind === 'notePage' || command.kind === 'noteStep') {
			const target = await resolveNotePosition(command, surface?.kind === 'notes' ? surface : undefined, active.check)
			active.check()
			if (target) return accept(active, target)
			problem.value = 'noteEdge'
			return
		}
		if (command.kind === 'column' && surface?.kind === 'board') {
			const result = resolveColumn(command, surface.columns(), surface.currentId())
			if (result.choices.length) return display(active, result)
			problem.value = 'move' in command ? 'edge' : 'column'
			return
		}
		if (command.kind === 'tablePan' && surface?.kind === 'table') {
			if (surface.pan(command.direction)) arrived(t('voiceNav.scrolled.' + command.direction))
			else problem.value = 'tableEdge'
			return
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
			return
		}

		if (named.length === 1) return accept(active, named[0])
		if (!requestAssistant) {
			if (narrow && command.kind === 'match' && command.name) {
				return display(active, await resolveTarget(refineProject(narrow, command.name), library(active)))
			}
			if (allowAssistant.value && conversational(input, command)) {
				if (!await classify(active, 'assistant', input, today)) problem.value = 'unrecognized'
				return
			}
			if (command.kind === 'open') {
				const result = await resolveTarget(command.target, library(active))
				active.check()
				if (result.choices.length || !allowAssistant.value || !command.target.subject) return display(active, result)
				if (await classify(active, 'assistant', input, today)) return
				return display(active, result)
			}
			if (command.kind === 'match' && command.name) {
				const result = await resolveTarget({page: 'project', subject: command.name}, library(active))
				active.check()
				if (result.choices.length) return display(active, result)
			}
			if (speech.loading.value) await speech.reload()
			active.check()
			if (!allowAssistant.value && speech.local.value && await classify(active, 'local', input, today)) return
		}
		if ((requestAssistant || allowAssistant.value) &&
			await classify(active, 'assistant', input, today)) return
		problem.value = 'unrecognized'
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
		void execute(active => accept(active, choice))
	}

	watch([speech.mode, speech.source, speech.siteEngine, speech.pause, speech.reviewFirst, speech.speechID,
		speech.profileID, speech.allowAssistant], () => {
		if (job || session.running.value || speech.stage.value) cancel()
	}, {flush: 'sync'})
	watch(expandRequested, cancel, {flush: 'sync'})
	watch(panelOpen, open => {
		if (!open) cancel()
	}, {flush: 'sync'})
	onScopeDispose(cancel)

	return {
		page,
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
		allowAssistant,
		submit,
		choose,
		cancel,
		edit,
		clear,
		record,
	}
}
