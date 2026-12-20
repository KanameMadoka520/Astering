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
import {parseCommand, searchKey, type Direction} from '@/helpers/navigation/parse'
import {suggestedTargets} from '@/helpers/navigation/destinations'
import {refineProject, resolveColumn, resolveTarget, type Choice, type Resolution} from '@/helpers/navigation/resolve'
import {useAuthStore} from '@/stores/auth'
import {navigationLibrary} from './library'
import {arrival, navigated, panelOpen} from './launcher'
import {useCommandInput} from './useCommandInput'
import {useNavigationPage} from './page'

type Problem = 'blocked' | 'invalidDate' | 'noPrevious' | 'pick' | 'unrecognized' | 'noMatch' |
	'connection' | 'provider' | 'busy' | 'cancelled' | 'timedOut' | 'already' | 'column' | 'edge'
type Phase = 'matching' | 'local' | 'assistant' | 'opening'
type Active = {
	check: () => void
	signal: AbortSignal
}

function scrollContent(direction: Direction, column?: HTMLElement) {
	const target = column ?? document.querySelector<HTMLElement>(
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
	const originalPath = route.fullPath
	const text = ref('')
	const allowAssistant = ref(false)
	const phase = ref<Phase>()
	const problem = ref<Problem>()
	const selection = shallowRef<Resolution>()
	const choices = computed(() => selection.value?.choices ?? [])
	let job: AbortController | undefined

	const speech = useCommandInput((value, review, engine) => {
		text.value = value
		if (!review) submit(false, engine === 'local' && speech.autoStart.value && !selection.value)
	})

	function close() {
		cancel()
		panelOpen.value = false
	}

	function cancel() {
		job?.abort()
		job = undefined
		speech.interrupt()
		phase.value = undefined
		problem.value = undefined
	}

	function edit(value: string) {
		cancel()
		text.value = value
	}

	function clear() {
		edit('')
		selection.value = undefined
	}

	function record() {
		if (speech.stage.value === 'listening') return speech.stop()
		if (speech.stage.value || phase.value) return cancel()
		cancel()
		speech.start()
	}

	function valid() {
		return panelOpen.value && route.fullPath === originalPath &&
			!document.hidden && isClientRequestContextCurrent(owner)
	}

	async function execute(run: (active: Active) => Promise<void>) {
		if (!valid()) return close()
		cancel()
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

	async function go(active: Active, address: RouteLocationRaw, name?: string) {
		active.check()
		phase.value = 'opening'
		const href = router.resolve(address).fullPath
		// Lazy imports and leave guards can outlive a cancel or an account switch.
		const remove = router.beforeResolve(to => {
			if (to.fullPath === href || to.redirectedFrom?.fullPath === href) {
				return !active.signal.aborted && valid()
			}
		})
		try {
			const failure = await router.push(address)
			if (!failure) {
				if (isClientRequestContextCurrent(owner)) {
					navigated.value++
					if (name) arrival.value = {message: t('voiceNav.opened', {page: name}), canReturn: true}
				}
				return
			}
			active.check()
			if (isNavigationFailure(failure, NavigationFailureType.duplicated)) {
				close()
				arrival.value = {message: t('voiceNav.errors.already'), canReturn: false}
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
			close()
			arrival.value = {message: t('voiceNav.atColumn', {position: index + 1}), canReturn: false}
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
			})
		}
		if ('route' in item) return go(active, item.route, t('voiceNav.pages.' + item.page))
		const result = await resolveTarget(item.target, library(active), item.projectId)
		await display(active, result)
	}

	async function display(active: Active, result: Resolution) {
		active.check()
		if (!result.prompt && result.choices.length === 1) return accept(active, result.choices[0])
		selection.value = result
	}

	async function classify(active: Active, method: CommandMethod, input: string, today: string) {
		active.check()
		phase.value = method
		const result = await interpretCommand(method, input, active.signal)
		active.check()
		const targets = suggestedTargets(result, input, today)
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
		// Once a new command replaces the pending question (even if it
		// fails), “yes” must never approve an older suggestion.
		const pending = selection.value?.narrowProject
		const named = choices.value.filter(item => item.label && searchKey(input) === searchKey(item.label))
		if (command.kind !== 'pick' && command.kind !== 'confirm') selection.value = undefined
		if (command.kind === 'open' && command.target.at &&
			resolveCalendarWallTime(command.target.date + 'T' + command.target.at, timezone).kind !== 'valid') {
			problem.value = 'invalidDate'
			return
		}
		if (command.kind === 'cancel') return close()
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
			if (next) return go(active, next, t('voiceNav.pages.calendar'))
			problem.value = 'invalidDate'
			return
		}
		if (command.kind === 'column' && surface?.kind === 'board') {
			const result = resolveColumn(command, surface.columns(), surface.currentId())
			if (result.choices.length) return display(active, result)
			problem.value = 'move' in command ? 'edge' : 'column'
			return
		}
		if (command.kind === 'scroll') {
			close()
			await nextTick()
			if (route.fullPath === originalPath && isClientRequestContextCurrent(owner) && page.value === surface) {
				scrollContent(command.direction, surface?.kind === 'board' ? surface.scroller() : undefined)
			}
			return
		}

		if (named.length === 1) return accept(active, named[0])
		if (!requestAssistant) {
			if (pending && command.kind === 'match' && command.name) {
				return display(active, await resolveTarget(refineProject(pending, command.name), library(active)))
			}
			if (command.kind === 'open') return display(active, await resolveTarget(command.target, library(active)))
			if (command.kind === 'match' && command.name) {
				const result = await resolveTarget({page: 'project', subject: command.name}, library(active))
				active.check()
				if (result.choices.length) return display(active, result)
			}
			if (speech.loading.value) await speech.reload()
			active.check()
			if (speech.local.value && await classify(active, 'local', input, today)) return
		}
		if ((requestAssistant || allowAssistant.value) && speech.assistant.value &&
			await classify(active, 'assistant', input, today)) return
		problem.value = 'unrecognized'
	}

	function submit(requestAssistant = false, followUp = false) {
		const input = text.value.trim()
		if (!input || speech.stage.value || phase.value) return
		void execute(async active => {
			await interpret(active, input, requestAssistant)
			if (!followUp || !choices.value.length || problem.value) return
			await nextTick()
			active.check()
			if (speech.local.value && speech.source.value === 'local' && speech.autoStart.value) speech.start()
		})
	}

	function choose(choice: Choice) {
		if (phase.value || !choices.value.includes(choice)) return
		void execute(active => accept(active, choice))
	}

	watch(panelOpen, open => {
		if (!open) cancel()
	}, {flush: 'sync'})
	onScopeDispose(cancel)

	return {
		page,
		speech,
		phase,
		problem,
		choices,
		selection,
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
