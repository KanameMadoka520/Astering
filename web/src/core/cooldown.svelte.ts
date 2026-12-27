import { remaining } from './retry'
import { Failure } from './session'

/** One browser tab and server bucket. Never stores an operation or retries it. */
export class Cooldown {
	private until = $state(0)
	private now = $state(0)
	private unknown = $state(false)
	seconds = $derived(remaining(this.until, this.now))
	get visible() {
		return this.unknown || this.seconds > 0
	}

	capture(e: unknown) {
		if (!(e instanceof Failure && e.status === 429)) return false
		this.now = Date.now()
		this.unknown = !e.retryAt
		this.until = Math.max(this.until, e.retryAt ?? 0)
		return true
	}

	ready() {
		this.now = Date.now()
		if (this.seconds) return false
		this.unknown = false
		return true
	}
	constructor() {
		$effect(() => {
			const deadline = this.until
			if (!deadline) return
			let timer: ReturnType<typeof setTimeout>
			const tick = () => {
				clearTimeout(timer)
				const now = Date.now()
				this.now = now
				const delay = deadline - now
				if (delay <= 0) document.removeEventListener('visibilitychange', tick)
				else if (!document.hidden) timer = setTimeout(tick, Math.min(1000, delay))
			}
			document.addEventListener('visibilitychange', tick)
			tick()
			return () => {
				clearTimeout(timer)
				document.removeEventListener('visibilitychange', tick)
			}
		})
	}
}
