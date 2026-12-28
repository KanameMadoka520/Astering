import { navigationInterpret } from '@sdk/sdk.gen'
import type { VoiceAlias, VoiceChoice } from '@sdk/types.gen'
import { route, type Navigation } from '../core/navigation.svelte'
import type { Session } from '../core/session'
import { calendarDateAt, resolveCalendarWallTime } from '../calendar/calendar'
import { calendarStep, defaultView, position } from '../calendar/position'
import { resources } from './resources'
import { locateNote } from '../notes/directory'
import { returnPath, type VoiceTrail } from './trail'
import { parseCommand, type Command, type Destination, type Target } from './language/parse'
import { answerSelection } from './language/clarification'
import { surfaceCommand, type Surface } from './language/controls'
import { aliasTarget, safeAlias } from './language/aliases'
import { suggestedTargets, isDestination } from './language/destinations'
import { recallTarget, type VoiceLocation } from './language/recall'
import { preferencesInPlace } from './language/scope'
import {
	resolveTarget,
	resolveUnqualified,
	resolveColumn,
	refineProject,
	type Choice,
	type Resolution,
} from './language/resolve'
import type { CommandTrace } from './trace'
import type { RouteLocationRaw } from './language/wire'

const simple: Record<string, string> = {
	home: '/',
	'tasks.range': '/tasks/by/upcoming',
	'projects.index': '/projects',
	notes: '/notes',
	drive: '/drive',
	'tcy-ai': '/ai',
	automations: '/automations',
	'labels.index': '/labels',
	'teams.index': '/teams',
	'user.settings.general': '/user/settings',
	'user.settings.storage': '/user/settings/storage',
	'user.settings.sessions': '/user/settings/sessions',
	'user.settings.push': '/user/settings/push',
	'user.settings.showcase': '/user/settings/showcase',
	'user.settings.avatar': '/user/settings/avatar',
	'user.settings.email-update': '/user/settings/email-update',
	'user.settings.ai': '/user/settings/ai',
	'projects.history': '/projects/history',
	calendar: '/calendar',
	'compass.index': '/compass',
}

export type Outcome =
	| { kind: 'opened'; page: Destination; label?: string }
	| { kind: 'options'; result: Resolution }
	| {
			kind:
				| 'blocked'
				| 'cancel'
				| 'declined'
				| 'unsupported'
				| 'clarify'
				| 'restate'
				| 'settings'
				| 'stayed'
				| 'already'
				| 'returned'
				| 'invalidDate'
				| 'moved'
				| 'noMatch'
	  }

function id(i?: number) {
	if (!i || !Number.isSafeInteger(i) || i < 1) throw new Error('Bad resource')
	return i
}

export function link({ name, params, query, hash }: RouteLocationRaw): URL | undefined {
	let path = Object.hasOwn(simple, name) ? simple[name] : ''
	switch (name) {
		case 'project.view':
			path = '/projects/' + id(params?.projectId) + '/' + id(params?.viewId)
			break
		case 'project.index':
			path = '/projects/' + id(params?.projectId)
			break
		case 'project.versions':
			path = '/projects/' + id(params?.projectId) + '/versions'
			break
		case 'project.settings.share':
		case 'project.settings.background':
			path =
				'/projects/' +
				id(params?.projectId) +
				'/settings/' +
				(name === 'project.settings.share' ? 'share' : 'background')
			break
		case 'task.detail':
			path = '/tasks/' + id(params?.id)
			break
		case 'notes.detail':
			path = '/notes/' + id(params?.noteId)
			break
		case 'compass.space':
			path = '/compass/spaces/' + id(params?.spaceId)
			break
	}
	if (!path) return
	const url = new URL(path, location.origin)
	if (route(url).name === 'missing') return
	for (const [k, v] of Object.entries(query ?? {}))
		if (
			v &&
			[
				'show',
				'kind',
				'view',
				'tab',
				'section',
				'project',
				'page',
				'at',
				'date',
				'year',
				'panel',
				'segment',
				'bucket',
			].includes(k)
		)
			url.searchParams.set(k, v)
	if (hash === '#compass-library') url.hash = hash
	return url
}

export type Options = {
	trail?: VoiceTrail
	aliases: VoiceAlias[]
	assistant?: VoiceChoice
	local: boolean
	trace?: CommandTrace
	onroute?: (href: string) => void
}

type Visit = VoiceLocation & { text: string }
export class Navigator {
	private history: Visit[] = []
	offered?: Resolution
	private pending = ''
	clear() {
		this.history = []
		this.offered = undefined
		this.pending = ''
	}

	async execute(
		session: Session,
		nav: Navigation,
		signal: AbortSignal,
		input: string | Choice,
		options: Options,
	): Promise<Outcome> {
		const { trace } = options
		trace?.mark('matching', performance.now())
		const current = nav.url
		const base = current.href
		const check = () => {
			signal.throwIfAborted()
			session.check()
			if (nav.url.href !== base) throw new Error('Stale request')
		}
		const { library, columns, notes } = resources(session, nav, signal)
		const today = calendarDateAt(new Date(), session.user.settings?.timezone || 'UTC')
		const view = nav.current.view ?? undefined
		const project = nav.current.project ?? undefined
		const mountedBoard = () =>
			project && view ? document.querySelector<HTMLElement>('main .ba-board[data-board]') : null
		const activeLane = (board: HTMLElement | null) =>
			Number(board?.querySelector<HTMLElement>('[data-station][aria-current="true"]')?.dataset.station)
		const note = Number(/^\/notes\/(\d+)/.exec(current.pathname)?.[1]) || undefined
		const switchSection = (section: 'article' | 'preview' | 'transcript'): Outcome => {
			check()
			if (!note) return { kind: 'noMatch' }
			const tab = document.querySelector<HTMLButtonElement>(
				`main .notebook [data-note-sections="${note}"] [data-voice-section="${section}"]`,
			)
			if (!tab || tab.disabled || tab.closest('[inert]')) return { kind: 'unsupported' }
			if (tab.getAttribute('aria-pressed') === 'true') return { kind: 'already' }
			tab.click()
			return { kind: 'moved' }
		}
		const text = typeof input === 'string' ? input.trim() : this.pending
		let confirmed = text
		const prior = this.offered
		this.offered = undefined
		const open = (url: URL, place: Destination, label?: string): Outcome => {
			check()
			if (url.origin !== location.origin || route(url).name === 'missing') return { kind: 'unsupported' }
			const inPlace = place === 'aronaPreferences' && current.pathname === '/ai'
			if (inPlace) {
				const preferences = preferencesInPlace(current)
				if (!preferences) return { kind: 'unsupported' }
				url = preferences
			}
			if (url.pathname === '/calendar' && url.searchParams.has('at')) {
				const clock = url.searchParams.get('date') + 'T' + url.searchParams.get('at')
				if (resolveCalendarWallTime(clock, session.user.settings?.timezone || 'UTC').kind !== 'valid')
					return { kind: 'invalidDate' }
			}
			if (base === url.href) return { kind: 'already' }
			trace?.mark('opening', performance.now())
			nav.go(url.href, inPlace)
			if (nav.url.href !== url.href) return { kind: 'stayed' }
			options.onroute?.(nav.url.href)
			const resource =
				nav.current.task ??
				nav.current.project ??
				Number(/^\/(?:notes|compass\/spaces)\/(\d+)/.exec(url.pathname)?.[1])
			this.history = [
				...this.history.slice(-3),
				{ page: place, text: confirmed, resource: resource || undefined },
			]
			return { kind: 'opened', page: place, label }
		}
		const resolve = async (result: Resolution): Promise<Outcome> => {
			check()
			if (result.choices.length === 1 && !result.prompt) return select(result.choices[0]!)
			if (!result.prompt && !result.choices.length) return { kind: 'noMatch' }
			this.pending = confirmed
			this.offered = result
			return { kind: 'options', result }
		}
		const target = (t?: Target, projectId?: number): Promise<Outcome> =>
			t ? resolveTarget(t, library, projectId).then(resolve) : Promise.resolve({ kind: 'noMatch' })
		const column = async (command: Extract<Command, { kind: 'column' }>, url: URL): Promise<Outcome> => {
			const { project: projectId, view: viewId } = route(url)
			if (!projectId || !viewId) return { kind: 'noMatch' }
			const available = await columns(projectId, viewId)
			const active = projectId === project && viewId === view ? activeLane(mountedBoard()) : undefined
			const result = resolveColumn(
				command,
				available,
				active || Number(url.searchParams.get('bucket')) || undefined,
			)
			result.choices = result.choices.flatMap((c) =>
				'column' in c
					? [
							{
								page: 'board' as const,
								label: c.label,
								detail: c.detail,
								route: {
									name: 'project.view',
									params: { projectId, viewId },
									query: { bucket: String(id(c.column)) },
								},
							},
						]
					: [],
			)
			return resolve(result)
		}
		const select = async (c?: Choice): Promise<Outcome> => {
			if (!c) return { kind: 'clarify' }
			if ('target' in c) return target(c.target, c.projectId)
			if (!('route' in c)) return { kind: 'noMatch' }
			const url = link(c.route)
			if (!url) return { kind: 'unsupported' }
			if (c.focus?.kind === 'column') return column(c.focus, url)
			if (c.focus?.kind === 'noteSection') {
				if (url.pathname === current.pathname && !c.focus.segmentId) return switchSection(c.focus.section)
				url.searchParams.set('section', c.focus.section)
				if (c.focus.segmentId) url.searchParams.set('segment', String(id(c.focus.segmentId)))
			}
			const bucket = Number(url.searchParams.get('bucket'))
			if (
				c.page === 'board' &&
				url.pathname === current.pathname &&
				Number.isSafeInteger(bucket) &&
				bucket > 0
			) {
				const station = mountedBoard()?.querySelector<HTMLButtonElement>(`[data-station="${bucket}"]`)
				if (station) {
					check()
					station.click()
					return { kind: 'opened', page: 'board', label: c.label }
				}
			}
			return open(url, c.page, c.label)
		}
		if (typeof input !== 'string') return prior?.choices.includes(input) ? select(input) : { kind: 'stayed' }
		const table =
			project && view
				? document.querySelector<HTMLElement>('main .ba-board[data-view="table"] [data-voice-scroll="table"]')
				: null
		const surface: Surface =
			nav.current.name === 'calendar'
				? 'calendar'
				: nav.current.name === 'notes'
					? 'notes'
					: table
						? 'table'
						: mountedBoard()
							? 'board'
							: undefined
		const cmd = parseCommand(text, today, surface)
		if (cmd.kind === 'cancel') return { kind: 'cancel' }
		if (cmd.kind === 'decline') return { kind: 'declined' }
		if (cmd.kind === 'restate') return { kind: 'restate' }
		if (cmd.kind === 'blocked' || cmd.kind === 'invalidDate') return { kind: cmd.kind }
		const answer = answerSelection(text, prior, cmd.kind === 'match')
		if (answer) trace?.via('selection')
		if (prior?.choices.length && (answer || cmd.kind === 'confirm' || cmd.kind === 'pick'))
			confirmed = this.pending || text
		// An uncertain answer is local. Never run a model to infer consent or
		// replace a visible choice by the result of a global text search.
		if (
			cmd.kind === 'clarify' ||
			answer?.kind === 'clarify' ||
			(cmd.kind === 'confirm' && prior?.choices.length !== 1) ||
			(cmd.kind === 'pick' && !prior?.choices[cmd.index])
		) {
			if (!prior?.choices.length) return { kind: 'clarify' }
			this.offered = prior
			return {
				kind: 'options',
				result: { ...prior, prompt: prior.choices.length === 1 ? 'confirmChoice' : 'choose' },
			}
		}
		if (answer?.kind === 'pick') return select(prior?.choices[answer.index])
		if (answer?.kind === 'subset') return resolve({ ...prior, choices: answer.choices, prompt: 'choose' })
		const perform = async (command: Command): Promise<Outcome> => {
			switch (command.kind) {
				case 'open':
					return target(command.target)
				case 'recall':
					return target(recallTarget(this.history, command.page))
				case 'column':
					return column(command, current)
				case 'cancel':
					return { kind: 'cancel' }
				case 'decline':
					return { kind: 'declined' }
				case 'pick':
					return select(prior?.choices[command.index])
				case 'confirm':
					return select(prior?.choices.length === 1 ? prior.choices[0] : undefined)
				case 'voiceSettings':
					return { kind: 'settings' }
				case 'back': {
					check()
					const last = options.trail?.previous(current, session.signal)
					if (!last) return { kind: 'noMatch' }
					const next = new URL(last, location.origin)
					if (returnPath(next, location.origin) !== last || route(next).name === 'missing')
						return { kind: 'unsupported' }
					trace?.mark('opening', performance.now())
					nav.go(last)
					if (nav.url.href !== next.href) return { kind: 'stayed' }
					options.onroute?.(nav.url.href)
					return { kind: 'returned' }
				}
				case 'scroll':
				case 'tablePan': {
					check()
					const board = surface === 'board' ? mountedBoard() : null
					let panel: HTMLElement | null | undefined
					if (command.kind === 'tablePan') {
						if (table?.isConnected && table.scrollWidth > table.clientWidth) panel = table
					} else if (board) {
						const station = activeLane(board)
						if (Number.isSafeInteger(station))
							panel = board.querySelector<HTMLElement>(`[data-viewport="${station}"]`)
					} else if (surface === 'notes') {
						const root = document.querySelector('main .notebook')
						const active = note ? root?.querySelector<HTMLElement>(`[data-note-panel="${note}"]`) : root
						const name = note ? active?.getAttribute('data-active') : 'library'
						panel = active?.querySelector<HTMLElement>(`[data-voice-scroll="${name}"]`)
						if (!panel?.clientHeight || panel.scrollHeight <= panel.clientHeight)
							return { kind: 'unsupported' }
					} else {
						const root = document.querySelector('main')
						panel = [...(root?.querySelectorAll<HTMLElement>(':scope > *,[data-voice-scroll]') ?? [])].find(
							(el) => el.scrollHeight > el.clientHeight,
						)
					}
					if (!panel || (board && panel.scrollHeight <= panel.clientHeight)) return { kind: 'unsupported' }
					const d = command.direction
					const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
					if (command.kind === 'tablePan')
						panel.scrollBy({ left: (d === 'left' ? -1 : 1) * panel.clientWidth * 0.8, behavior })
					else if (d === 'top' || d === 'bottom')
						panel.scrollTo({ top: d === 'top' ? 0 : panel.scrollHeight, behavior })
					else panel.scrollBy({ top: (d === 'up' ? -1 : 1) * panel.clientHeight * 0.8, behavior })
					return { kind: 'moved' }
				}
				case 'calendarStep': {
					if (surface !== 'calendar') return { kind: 'noMatch' }
					// Keep the mounted default even if the device has rotated since opening.
					const mounted = document.querySelector<HTMLElement>('main [data-calendar-default]')?.dataset
						.calendarDefault
					const initial = mounted === 'agenda' || mounted === 'week' ? mounted : defaultView()
					const p = position(current.searchParams, today, initial, session.user.settings?.week_start ?? 0)
					const next = calendarStep(current, p, command)
					return next ? open(next, 'calendar') : { kind: 'invalidDate' }
				}
				case 'noteSection':
					return switchSection(command.section)
				case 'noteStep':
				case 'noteIndex':
				case 'notePage': {
					const selection = await locateNote(command, session, surface === 'notes', notes, check)
					return selection
						? open(new URL(selection.path, base), selection.page, selection.label)
						: { kind: 'noMatch' }
				}
				default:
					return { kind: 'clarify' }
			}
		}
		const filter = prior?.narrowDocument?.lookup
		if (filter) {
			const name =
				cmd.kind === 'match'
					? cmd.name
					: cmd.kind === 'open' && cmd.target.page === 'note' && !cmd.target.focus
						? cmd.target.subject
						: undefined
			if (name) {
				// Keep the account date, source and recording window on a follow-up.
				// Do not send a private title to a model or expand to a site search.
				return target({
					page: 'notes',
					lookup: { ...filter, topic: name },
					focus: prior?.narrowDocument?.focus,
				})
			}
		}
		const alias = aliasTarget(options.aliases.filter(safeAlias), text)
		if (alias) {
			trace?.via('shortcut')
			return target(alias)
		}
		if (cmd.kind === 'match') {
			if (prior?.narrowProject) return target(refineProject(prior.narrowProject, cmd.name))
			if (prior?.narrowDocument && !prior.narrowDocument.lookup) {
				const { page, projectId, focus } = prior.narrowDocument
				return target(
					{ page, focus, subject: cmd.name, ...(projectId ? { inProject: '#' + projectId } : {}) },
					projectId,
				)
			}
		}
		if (cmd.kind !== 'match') return perform(cmd)
		if (options.assistant || options.local) {
			const recent = this.history.map(({ page, text }) => ({ page, text }))
			const profile = options.assistant
			trace?.mark(profile ? 'assistant' : 'local', performance.now())
			const { data } = await navigationInterpret({
				client: session.client,
				signal,
				body: profile
					? {
							method: 'assistant',
							profile_id: profile.id,
							connection_id: profile.connection_id,
							text,
							surface,
							recent,
						}
					: { method: 'local', text },
			})
			check()
			trace?.mark('matching', performance.now())
			trace?.diagnose(data.reason, !!data.suggest_only)
			const { intent } = data
			if (intent && !data.suggest_only) {
				const local = surfaceCommand(intent, surface, text)
				if (local) return perform(local)
				if (intent.reference && isDestination(intent.page))
					return target(recallTarget(this.history, intent.page, intent.reference))
			}
			const targets = suggestedTargets(
				data,
				text,
				today,
				recent.map((t) => t.text),
			)
			if (targets.length === 1 && !data.suggest_only) return target(targets[0])
			if (targets.length)
				return resolve({
					choices: targets.map((t) => ({ page: t.page, target: t, label: t.subject })),
					prompt: 'choose',
				})
			if (data.reason === 'scope') return { kind: 'blocked' }
		}
		if (cmd.kind === 'match') return resolve(await resolveUnqualified(cmd.name, library))
		return { kind: 'clarify' }
	}
}
