import type { CalendarTask, CalendarTasksResponse } from '@sdk/types.gen'

// Ordinary .81 responses stay valid. A 3.0 server can return a shorter run of
// adjacent pages when the next one would exceed its row or text budget.
export const calendarPageHint = 16
type Response = CalendarTasksResponse & { following_pages?: CalendarTask[][] }
type Read = (page: number, hint: boolean) => Promise<Response>

class Changed extends Error {
	constructor() {
		super('Calendar changed while paging')
	}
}
function valid(value: unknown): asserts value {
	if (!value) throw new Changed()
}

async function collect(read: Read, check: () => void) {
	const first = await read(1, true)
	check()
	const { from, to, timezone, total, per_page: size, total_pages: last } = first
	valid(typeof total === 'number' && Number.isSafeInteger(total) && total >= 0)
	valid(typeof size === 'number' && Number.isSafeInteger(size) && size > 0)
	valid(typeof last === 'number' && Number.isSafeInteger(last) && last >= 0)
	const pages = Math.max(last, 1)
	valid(Math.max(1, Math.ceil(total / size)) === pages)
	const items: CalendarTask[] = []
	const ids = new Set<number>()
	let page = 1
	const append = (batch: Response, max: number) => {
		valid(batch.from === from && batch.to === to && batch.timezone === timezone)
		valid(
			batch.total === total && batch.per_page === size && batch.total_pages === last && batch.page === page,
		)
		const tail = batch.following_pages ?? []
		valid(Array.isArray(tail) && tail.length < max && page + tail.length <= pages)
		for (const rows of [batch.items ?? [], ...tail]) {
			valid(Array.isArray(rows) && rows.length === Math.min(size, total - items.length))
			for (const task of rows) {
				const id = task?.id
				valid(typeof id === 'number' && Number.isSafeInteger(id) && id > 0 && !ids.has(id))
				ids.add(id)
				items.push(task)
			}
			page++
		}
	}
	append(first, calendarPageHint)
	if (first.following_pages?.length) {
		while (page <= pages) {
			check()
			const batch = await read(page, true)
			check()
			append(batch, calendarPageHint)
		}
	} else {
		// With the previous server, retain two in-flight reads at most.
		while (page <= pages) {
			check()
			const a = read(page, false)
			const pair = page < pages ? await Promise.all([a, read(page + 1, false)]) : [await a]
			check()
			for (const batch of pair) append(batch, 1)
		}
	}
	return { first, items }
}

export async function calendarPages(read: Read, check: () => void) {
	try {
		return await collect(read, check)
	} catch (e) {
		// A user can move or finish a task during a multi-request read.
		// Discard the mixed window and re-read once. Authorization errors,
		// cancellation and other HTTP failures are never retried here.
		if (!(e instanceof Changed)) throw e
		check()
		return collect(read, check)
	}
}
