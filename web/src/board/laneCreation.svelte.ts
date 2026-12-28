import { SvelteMap } from 'svelte/reactivity'
import type { BoardProps, Bucket } from './types'

type Check = { kind: 'checked'; matches: number[] } | { kind: 'denied' | 'unavailable' }
type Intent = { before: Set<number>; check?: Check }
type Result =
	| { kind: 'saved'; bucket: Bucket }
	| { kind: 'blocked' | 'denied' | 'notWritten' | 'unavailable' | 'unknown' }

const scopes = new WeakMap<NonNullable<BoardProps['session']>, Map<string, LaneCreation>>()

export function laneCreation({ session, project, view }: BoardProps) {
	if (!session) return new LaneCreation()
	let boards = scopes.get(session)
	if (!boards) {
		boards = new Map()
		scopes.set(session, boards)
	}
	const key = project.id + ':' + view.id
	let value = boards.get(key)
	if (!value) {
		value = new LaneCreation()
		boards.set(key, value)
	}
	return value
}

function status(error: unknown) {
	return (error as { status?: number } | null)?.status ?? 0
}

export class LaneCreation {
	readonly intents = new SvelteMap<string, Intent>()
	busy = $state<'create' | 'check'>()
	title = $state('')

	async create(title: string, active: () => BoardProps | undefined, repeat = false): Promise<Result> {
		const props = active()
		const previous = this.intents.get(title)
		if (
			!props?.oncreatebucket ||
			!props.onfindbuckets ||
			this.busy ||
			(previous && (!repeat || previous.check?.kind !== 'checked'))
		)
			return { kind: 'blocked' }
		this.busy = 'create'
		this.title = title
		try {
			let before: number[]
			try {
				before = await props.onfindbuckets(title)
			} catch (error) {
				const denied = [401, 403, 404].includes(status(error))
				if (previous)
					this.intents.set(title, { before: previous.before, check: { kind: denied ? 'denied' : 'unavailable' } })
				return { kind: denied ? 'denied' : 'unavailable' }
			}
			const current = active()
			if (
				!current ||
				current.session !== props.session ||
				current.project.id !== props.project.id ||
				current.view.id !== props.view.id ||
				props.session?.signal.aborted
			)
				return { kind: 'blocked' }
			try {
				const bucket = await props.oncreatebucket(title)
				if (!Number.isSafeInteger(bucket?.id) || !bucket.id || before.includes(bucket.id))
					throw new TypeError('Missing column receipt')
				this.intents.delete(title)
				this.title = ''
				return { kind: 'saved', bucket }
			} catch (error) {
				const code = status(error)
				if ([401, 403, 404].includes(code)) {
					if (previous) this.intents.set(title, { before: previous.before, check: { kind: 'denied' } })
					return { kind: 'denied' }
				}
				if (code >= 400 && code < 500 && code !== 408 && code !== 499)
					return { kind: 'notWritten' }
				if (!props.session?.signal.aborted) this.intents.set(title, { before: new Set(before) })
				return { kind: 'unknown' }
			}
		} finally {
			this.busy = undefined
		}
	}

	async check(title: string, props: BoardProps) {
		const intent = this.intents.get(title)
		const read = props.onfindbuckets
		if (!intent || !read || this.busy) return
		this.busy = 'check'
		try {
			const found = await read(title)
			if (!props.session?.signal.aborted)
				this.intents.set(title, {
					...intent,
					check: { kind: 'checked', matches: found.filter((id) => !intent.before.has(id)) },
				})
		} catch (error) {
			if (!props.session?.signal.aborted)
				this.intents.set(title, {
					...intent,
					check: { kind: [401, 403, 404].includes(status(error)) ? 'denied' : 'unavailable' },
				})
		} finally {
			this.busy = undefined
		}
	}
}
