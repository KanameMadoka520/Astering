import { preview } from './service'
import type { Session } from '../core/session'
import { guard } from './service'

type Subscriber = (src: string) => void
type Work = { id: number; controller: AbortController; subscribers: Set<Subscriber>; source?: string }
const queues = new WeakMap<Session, Previews>()
const limit = 8 * 1024 * 1024
// Backend permits two parallel decodes. Keep the queue scoped to one identity.
// Each mounted item owns its object URL only while close to the viewport.
class Previews {
	private inFlight = 0
	private work = new Map<number, Work>()
	private pending = new Set<Work>()
	private bytes = 0
	private cache = new Map<number, Blob>()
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
	subscribe(id: number, fn: Subscriber) {
		this.session.check()
		const job: Work = this.work.get(id) ?? { id, controller: new AbortController(), subscribers: new Set() }
		job.subscribers.add(fn)
		if (job.source !== undefined) fn(job.source)
		else if (!this.work.has(id)) {
			this.work.set(id, job)
			this.pending.add(job)
			this.start()
		}
		return () => {
			job.subscribers.delete(fn)
			if (!job.subscribers.size && this.work.get(job.id) === job) {
				job.controller.abort()
				this.work.delete(job.id)
				this.pending.delete(job)
				if (job.source) URL.revokeObjectURL(job.source)
			}
		}
	}
	evict(id: number) {
		const blob = this.cache.get(id)
		if (blob) {
			this.cache.delete(id)
			this.bytes -= blob.size
		}
	}
	private start() {
		while (this.pending.size && this.inFlight < 2 && !this.session.signal.aborted) {
			const job = this.pending.values().next().value!
			this.pending.delete(job)
			this.inFlight++
			this.load(job).finally(() => {
				this.inFlight--
				this.start()
			})
		}
	}
	private async load(job: Work) {
		const {
			id,
			controller: { signal },
		} = job
		try {
			const blob = this.cache.get(id) ?? (await preview(this.session, id, signal))
			guard(this.session, signal)
			if (!(blob instanceof Blob) || !/^image\/(png|jpeg)$/i.test(blob.type))
				throw new Error('Unsupported preview')
			this.evict(id)
			if (blob.size <= limit) {
				while (this.cache.size && (this.bytes + blob.size > limit || this.cache.size >= 120))
					this.evict(this.cache.keys().next().value!)
				this.cache.set(id, blob)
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
