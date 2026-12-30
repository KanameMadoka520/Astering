import { rasterPreview } from '../core/animatedImage'
import { groupedPreviews, guard, preview, previewSet, type PreviewSize } from './service'
import type { Session } from '../core/session'

type Subscriber = (src: string) => void
type Work = {
	id: number
	size: PreviewSize
	key: string
	controller: AbortController
	subscribers: Set<Subscriber>
	source?: string
}
const sizes: PreviewSize[] = ['lg', 'md', 'sm']
const queues = new WeakMap<Session, Previews>()
const limit = 8 * 1024 * 1024
const batchSize = 4
// Backend permits two parallel decodes. Keep the queue scoped to one identity.
// Each mounted item owns its object URL only while close to the viewport.
class Previews {
	private inFlight = 0
	private scheduled = false
	private work = new Map<string, Work>()
	private pending = new Set<Work>()
	private bytes = 0
	private cache = new Map<string, Blob>()
	private views = 0
	constructor(private session: Session) {
		session.signal.addEventListener(
			'abort',
			() => {
				for (const job of this.work.values()) {
					job.controller.abort()
					if (job.source) URL.revokeObjectURL(job.source)
					for (const fn of job.subscribers) fn('')
				}
				this.work.clear()
				this.pending.clear()
				this.cache.clear()
				this.bytes = 0
			},
			{ once: true },
		)
	}
	mount() {
		this.views++
		return () => {
			if (--this.views === 0) {
				this.cache.clear()
				this.bytes = 0
			}
		}
	}
	subscribe(id: number, size: PreviewSize, fn: Subscriber) {
		this.session.check()
		// A larger image already in memory can serve a smaller cell. Never
		// enlarge the list thumbnail as the final image in the inspector.
		const reused = sizes.find((s) => s === size || this.cache.has(id + ':' + s))!
		const key = id + ':' + reused
		const job: Work = this.work.get(key) ?? {
			id,
			size: reused,
			key,
			controller: new AbortController(),
			subscribers: new Set(),
		}
		job.subscribers.add(fn)
		if (job.source !== undefined) fn(job.source)
		else if (!this.work.has(key)) {
			this.work.set(key, job)
			this.pending.add(job)
			this.schedule()
		}
		return () => {
			job.subscribers.delete(fn)
			if (!job.subscribers.size && this.work.get(key) === job) {
				job.controller.abort()
				this.work.delete(key)
				this.pending.delete(job)
				if (job.source) URL.revokeObjectURL(job.source)
			}
		}
	}
	evict(id: number) {
		for (const size of sizes) {
			const key = id + ':' + size
			this.remove(key)
			const job = this.work.get(key)
			if (!job) continue
			job.controller.abort()
			this.work.delete(key)
			this.pending.delete(job)
			if (job.source) URL.revokeObjectURL(job.source)
			for (const fn of job.subscribers) fn('')
		}
	}
	decodeFailed(url: string) {
		if (!url) return
		for (const job of this.work.values()) {
			if (job.source !== url) continue
			URL.revokeObjectURL(url)
			this.remove(job.key)
			job.source = ''
			for (const fn of job.subscribers) fn('')
			break
		}
	}
	retryFailed() {
		for (const job of this.work.values()) {
			if (job.source !== '') continue
			job.source = undefined
			this.pending.add(job)
		}
		this.start()
	}
	private remove(key: string) {
		const blob = this.cache.get(key)
		if (blob) {
			this.cache.delete(key)
			this.bytes -= blob.size
		}
	}
	private schedule() {
		if (!groupedPreviews(this.session)) return this.start()
		if (this.scheduled) return
		this.scheduled = true
		// All cells revealed by a single IntersectionObserver callback can
		// join the same request. Never wait for a timer or another viewport.
		queueMicrotask(() => {
			this.scheduled = false
			this.start()
		})
	}
	// On a fresh pane of 4n+1 photos the spare request can carry the first
	// photo instead of the last. Do not split full batches or reorder mixed
	// sizes, cached previews, or a queue that is already scrolling.
	private firstAlone(size: PreviewSize) {
		if (this.inFlight || this.cache.size || !this.pending.size || this.pending.size % batchSize) return false
		for (const item of this.pending) if (item.size !== size) return false
		return true
	}
	private start() {
		while (this.pending.size && this.inFlight < 2 && !this.session.signal.aborted) {
			const job = this.pending.values().next().value!
			this.pending.delete(job)
			const group = [job]
			if (groupedPreviews(this.session) && !this.cache.has(job.key) && !this.firstAlone(job.size)) {
				for (const item of this.pending) {
					if (item.size !== job.size || this.cache.has(item.key)) continue
					this.pending.delete(item)
					group.push(item)
					if (group.length === batchSize) break
				}
			}
			this.inFlight++
			const request = group.length === 1 ? this.load(job) : this.loadGroup(group)
			request.finally(() => {
				this.inFlight--
				this.start()
			})
		}
	}
	private async loadGroup(group: Work[]) {
		const batch = new AbortController()
		const cancel = () => {
			if (group.every((job) => job.controller.signal.aborted)) batch.abort()
		}
		for (const job of group) job.controller.signal.addEventListener('abort', cancel)
		let data: FormData | undefined
		try {
			data = await previewSet(
				this.session,
				group.map(({ id }) => id),
				batch.signal,
				group[0].size,
			)
		} catch {
			// A failed group uses the same explicit retry as a failed single.
		} finally {
			for (const job of group) job.controller.signal.removeEventListener('abort', cancel)
		}
		for (const job of group) this.publish(job, data?.get(String(job.id)))
	}
	private async load(job: Work) {
		const {
			id,
			size,
			key,
			controller: { signal },
		} = job
		let blob: unknown
		try {
			blob = this.cache.get(key) ?? (await preview(this.session, id, signal, size))
		} catch {
			// Keep the failed cell mounted for retryFailed().
		}
		this.publish(job, blob)
	}
	private publish(job: Work, blob: unknown) {
		const {
			key,
			controller: { signal },
		} = job
		if (this.work.get(key) !== job || !job.subscribers.size || signal.aborted) return
		try {
			guard(this.session, signal)
			if (!rasterPreview(blob)) throw new Error('Unsupported preview')
			this.remove(key)
			if (blob.size <= limit) {
				while (this.cache.size && (this.bytes + blob.size > limit || this.cache.size >= 120))
					this.remove(this.cache.keys().next().value!)
				this.cache.set(key, blob)
				this.bytes += blob.size
			}
			job.source = URL.createObjectURL(blob)
		} catch {
			if (signal.aborted || this.session.signal.aborted) return
			job.source = ''
		}
		for (const fn of job.subscribers) fn(job.source)
	}
}
export function previews(session: Session) {
	if (!queues.has(session)) queues.set(session, new Previews(session))
	return queues.get(session)!
}
