import type { Session } from '../core/session'
import type { Fault, RecorderOptions } from './record'
import { Captions } from './captions'
import { isEmptyTranscript } from './language/utterance'

function failure(code: unknown): Fault {
	switch (code) {
		case 'rate_limited':
		case 'navigation_busy':
		case 'busy':
			return 'busy'
		case 'authentication':
		case 'connection':
		case 'provider':
			return code
		default:
			return 'offline'
	}
}

// A stream starts only after the detector has heard speech. Both
// the site and supported control channels can acknowledge independent turns.
// Never change provider or replay uncertain audio after a network failure.
export class LiveTurn {
	private socket?: WebSocket
	private ready = false
	private pending: ArrayBuffer[] = []
	private captions = new Captions()
	private stopping = false
	private resolve!: (text: string) => void
	private reject!: (err: Error) => void
	private readonly perTurn: boolean
	private started = 0
	private firstPCM?: number
	private nextSend = 0
	private sentMilliseconds = 0
	private readonly rate: number
	private speaking = false
	private committed = false
	private retired = new Set<string>()
	private current?: string
	private promise() {
		const result = new Promise<string>((resolve, reject) => {
			this.resolve = resolve
			this.reject = reject
		})
		void result.catch(() => {})
		return result
	}
	private result = this.promise()
	private closed = false
	get open() {
		return !this.closed
	}
	private timer?: ReturnType<typeof setTimeout>
	private pump?: ReturnType<typeof setTimeout>
	constructor(
		session: Session,
		signal: AbortSignal,
		opts: RecorderOptions,
		partial: (text: string) => void,
		private readonly fault: (fault: Fault) => void,
		cancel: () => void,
	) {
		const { speech, dictate } = opts
		this.rate = speech.rate
		this.perTurn = opts.mode === 'continuous' && (!!speech.engine || (!dictate && !!speech.commands))
		const multiple = dictate && speech.multiple && opts.mode === 'continuous' && opts.onconfirmed
		const deliver = (ending = false) => {
			if (!multiple) return true
			for (const text of this.captions.confirmed(ending)) {
				if (signal.aborted || this.closed) return false
				if (!isEmptyTranscript(text) && !multiple(text)) {
					this.close()
					cancel()
					return false
				}
			}
			return true
		}
		const fail = (code: Fault = 'offline') => {
			if (this.closed) return
			this.close()
			if (!signal.aborted) this.fault(code)
		}

		this.timer = setTimeout(() => fail(), 12000)
		void session
			.openLiveSpeech(
				speech.engine
					? { action: 'control', site_engine: speech.engine, turns: this.perTurn }
					: {
							action: multiple ? 'dictate' : this.perTurn ? 'commands' : 'start',
							connection_id: speech.id,
							connection_version: speech.version,
							follow_default: speech.followsDefault || undefined,
							navigation: !dictate,
						},
				signal,
			)
			.then((ws) => {
				if (this.closed || signal.aborted) {
					ws.close()
					return
				}
				this.socket = ws
				ws.onclose = () => fail()
				ws.onerror = () => fail()
				ws.onmessage = (e) => {
					if (this.closed || signal.aborted) return
					try {
						const msg = JSON.parse(e.data)
						if (msg.type === 'ready' && !this.ready && msg.sample_rate === speech.rate) {
							if (!speech.engine && speech.model && msg.model !== speech.model) return fail()
							if (this.perTurn && speech.engine && msg.turns !== true) return fail()
							this.ready = true
							this.started = performance.now()
							clearTimeout(this.timer)
							this.timer = setTimeout(() => fail(), this.perTurn ? 50000 : multiple ? 175000 : 65000)
							this.send()
						} else if (msg.type === 'transcript' && this.ready && typeof msg.text === 'string') {
							if (this.perTurn) {
								const id = typeof msg.id === 'string' || typeof msg.id === 'number' ? String(msg.id) : ''
								if (!id) return fail()
								if (this.retired.has(id)) return
								if (speech.engine && id !== String(this.retired.size + 1)) return fail()
								if (!this.speaking || (this.current && this.current !== id)) return fail()
								this.current = id
								if (msg.final !== true) {
									partial(msg.text)
									return
								}
								// One pending commit only. A draft, an old echo or an early
								// provider final must not become a navigation request.
								if (!this.committed) return fail()
								this.retired.add(id)
								this.current = undefined
								this.committed = this.stopping = this.speaking = false
								clearTimeout(this.timer)
								this.resolve(msg.text)
								this.result = this.promise()
								// Leave margin before the server's 180 s / 60 turn ceilings.
								if (performance.now() - this.started > 115000 || this.retired.size >= 48) this.close()
								else this.timer = setTimeout(() => this.close(), 15000)
								return
							}
							this.captions.update(String(msg.id), msg.text, msg.final === true)
							partial(this.captions.preview())
							deliver()
						} else if (
							msg.type === 'done' &&
							!this.perTurn &&
							this.stopping &&
							typeof msg.text === 'string'
						) {
							if (!deliver(true)) return
							this.resolve(multiple ? '' : msg.text)
							this.close()
						} else if (msg.type === 'error') {
							fail(failure(msg.code))
						} else fail()
					} catch {
						fail()
					}
				}
			})
			.catch(() => fail())
	}
	add(pcm: ArrayBuffer) {
		if (this.closed || this.stopping) throw new Error('Stream closed')
		if (!this.speaking) {
			if (this.perTurn && this.ready) {
				clearTimeout(this.timer)
				this.timer = setTimeout(() => {
					if (!this.closed) this.fault('offline')
				}, 50000)
			}
			this.speaking = true
		}
		if (this.pending.length >= 70) throw new Error('Voice queue full')
		this.pending.push(pcm)
		this.send()
	}
	private send() {
		const ws = this.socket
		if (!this.ready || this.closed || !ws || this.pump) return
		// Drain late audio at most twice as fast as real time, accounting
		// for the server's 6 s lead limit and its bounded 16-frame queue.
		const now = performance.now()
		let wait = 0
		if (this.pending.length) {
			const ms = (this.pending[0].byteLength * 500) / this.rate
			const limit = this.firstPCM === undefined ? 0 : this.firstPCM + this.sentMilliseconds + ms - 4800
			wait = Math.max(this.nextSend - now, limit - now, ws.bufferedAmount >= 64000 ? 75 : 0)
			if (wait <= 0) {
				this.firstPCM ??= now
				this.sentMilliseconds += ms
				this.nextSend = now + ms / 2
				ws.send(this.pending.shift()!)
				wait = ms / 2
			}
		}
		if (this.pending.length) {
			this.pump = setTimeout(
				() => {
					this.pump = undefined
					try {
						this.send()
					} catch {
						this.close()
						this.fault('offline')
					}
				},
				Math.max(1, Math.ceil(wait)),
			)
		} else if (this.stopping && !this.committed) {
			this.committed = true
			ws.send(JSON.stringify({ action: this.perTurn ? 'commit' : 'stop' }))
		}
	}
	finish() {
		const result = this.result
		this.stopping = true
		this.send()
		return result
	}
	close() {
		if (this.closed) return
		this.closed = true
		if (this.perTurn && !this.speaking && this.socket?.readyState === 1)
			this.socket.send(JSON.stringify({ action: 'stop' }))
		this.socket?.close()
		this.pending.length = 0
		clearTimeout(this.timer)
		clearTimeout(this.pump)
		this.reject(new Error('Closed'))
	}
}
