import { tasksCalendar, tasksCreate } from '@sdk/sdk.gen'
import type { TasksCalendarData, CalendarTask, TaskWritable } from '@sdk/types.gen'
import type { Session } from '../core/session'
import type { CalendarDay } from './calendar'
import type { Options } from './model'
import { dateShift, tick } from '../views/schedule'

type Search = TasksCalendarData['query']
function check(session: Session, signal: AbortSignal) {
	session.check()
	signal.throwIfAborted()
}
export function windowQuery(session: Session, opts: Options, timezone: string) {
	const query: Search = {
		from: opts.range.from,
		to: opts.range.to,
		timezone,
		project_id: opts.project,
		done: opts.hideDone ? 'open' : 'all',
	}
	return {
		queryKey: ['calendar-tasks', query],
		queryFn: ({ signal }: { signal: AbortSignal }) => readWindow(session, query, signal),
		retry: false,
		staleTime: 30000,
		gcTime: 120000,
	}
}
export async function readWindow(session: Session, query: Search, signal: AbortSignal) {
	const read = async (page: number) => {
		check(session, signal)
		const send = async () => {
			const result = await tasksCalendar({ client: session.client, query: { ...query, page }, signal })
			check(session, signal)
			return result.data
		}
		try {
			return await send()
		} catch (error) {
			check(session, signal)
			const status = (error as { status: number })?.status
			if (status !== 502 && status !== 503 && status !== 504 && !(error instanceof TypeError)) throw error
			await new Promise((resolve) => setTimeout(resolve, 300))
			check(session, signal)
			return send()
		}
	}
	const first = await read(1)
	if (
		first.from !== query.from ||
		first.to !== query.to ||
		first.days?.length !== tick(query.to) - tick(query.from)
	)
		throw new Error('Incomplete calendar window')
	const days = first.days.map<CalendarDay>((day, i) => {
		if (
			!day.start_at ||
			!day.end_at ||
			day.date !== dateShift(query.from, i) ||
			!(Date.parse(day.end_at) > Date.parse(day.start_at))
		)
			throw new Error('Invalid day boundary')
		return { date: day.date, start_at: day.start_at, end_at: day.end_at }
	})
	const items = new Map<number, CalendarTask>()
	const collect = (page: CalendarTask[]) => {
		for (const t of page) if (t.id && t.id > 0) items.set(t.id, t)
	}
	collect(first.items ?? [])
	const pages = first.total_pages ?? 1
	for (let n = 2; n <= pages; n += 2) {
		check(session, signal)
		for (const page of await Promise.all(n < pages ? [read(n), read(n + 1)] : [read(n)])) {
			if (page.from !== first.from || page.to !== first.to || page.timezone !== first.timezone)
				throw new Error('Window changed')
			collect(page.items ?? [])
		}
	}
	check(session, signal)
	return { items: [...items.values()], days }
}
export async function invalidateCalendar(session: Session) {
	const queryKey = ['calendar-tasks']
	const loading = session.cache
		.getQueryCache()
		.findAll({ queryKey, type: 'active' })
		.filter((q) => q.state.data === undefined && q.state.fetchStatus === 'fetching')
		.map((q) => q.promise?.catch(() => {}))
	await session.cache.invalidateQueries({ queryKey })
	if (loading.length) {
		await Promise.all(loading)
		if (!session.signal.aborted) await session.cache.invalidateQueries({ queryKey })
	}
}
export async function create(session: Session, project: number, body: TaskWritable, signal: AbortSignal) {
	check(session, signal)
	const { data } = await tasksCreate({ client: session.client, path: { project }, body, signal })
	check(session, signal)
	if (!data.id || data.project_id !== project) throw new Error('Invalid receipt')
	session.cache.setQueryData(['task', data.id], data)
	await Promise.all([
		invalidateCalendar(session),
		...[['history'], ['board', project], ['views', project], ['upcoming']].map((queryKey) =>
			session.cache.invalidateQueries({ queryKey }),
		),
	])
	check(session, signal)
	return data.id
}
