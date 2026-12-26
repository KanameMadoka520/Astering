import { navigationTranscribe, tcyAiTranscribe } from '@sdk/sdk.gen'
import type { Session } from '../core/session'
import pcmURL from '../notes/livePcmCapture.js?url&no-inline'
import { Captions } from './captions'
import { Utterance, asBase64, isEmptyTranscript, type CaptureFrame } from './language/utterance'

export type Recognizer = {
	id: string
	name: string
	model?: string
	stream: boolean
	multiple?: boolean
	rate: number
	engine?: 'balanced' | 'clear'
}
export type Mode = 'manual' | 'once' | 'continuous'
export type Stage = 'connecting' | 'listening' | 'finishing'
export type Fault = 'denied' | 'quiet' | 'offline' | 'interrupted' | 'busy' | 'unavailable' | 'overloaded'
type RecorderOptions = {
	speech: Recognizer
	mode: Mode
	dictate: boolean
	onstage: (stage: Stage) => void
	onframe: (frame: CaptureFrame) => void
	onpartial: (text: string) => void
	onconfirmed?: (text: string) => boolean
	ontext: (text: string) => Promise<boolean>
	onerror: (reason: Fault) => void
	onend: () => void
}

// One turn per stream. Never retry a failed turn through another recognizer.
// Start the socket only when local voice detection confirms actual speech.
class LiveTurn {
	private socket?: WebSocket
	private ready = false
	private pending: ArrayBuffer[] = []
	private captions = new Captions()
	private stopping = false
	private resolve!: (text: string) => void
	private reject!: (err: Error) => void
	private result = new Promise<string>((resolve, reject) => {
		this.resolve = resolve
		this.reject = reject
	})
	private closed = false
	private timer?: ReturnType<typeof setTimeout>
	private pump?: ReturnType<typeof setTimeout>
	constructor(
		session: Session,
		signal: AbortSignal,
		opts: RecorderOptions,
		partial: (text: string) => void,
		error: (fault: Fault) => void,
		cancel: () => void,
	) {
		const { speech, dictate } = opts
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
			if (!signal.aborted) error(code)
		}
		void this.result.catch(() => {})
		this.timer = setTimeout(() => fail(), 12000)
		void session
			.openLiveSpeech(
				speech.engine
					? { action: 'control', site_engine: speech.engine }
					: { action: multiple ? 'dictate' : 'start', connection_id: speech.id, navigation: !dictate },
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
							this.ready = true
							clearTimeout(this.timer)
							this.timer = setTimeout(() => fail(), multiple ? 175000 : 65000)
							this.send()
						} else if (msg.type === 'transcript' && this.ready && typeof msg.text === 'string') {
							this.captions.update(String(msg.id), msg.text, msg.final === true)
							partial(this.captions.preview())
							deliver()
						} else if (msg.type === 'done' && this.stopping && typeof msg.text === 'string') {
							if (!deliver(true)) return
							this.resolve(multiple ? '' : msg.text)
							this.close()
						} else if (msg.type === 'error') {
							fail(['rate_limited', 'navigation_busy', 'busy'].includes(msg.code) ? 'busy' : 'offline')
						} else fail()
					} catch {
						fail()
					}
				}
			})
			.catch(() => fail())
	}
	add(pcm: ArrayBuffer) {
		if (this.closed) return
		if (this.pending.length >= 70) throw new Error('Voice queue full')
		this.pending.push(pcm)
		this.send()
	}
	private send() {
		const ws = this.socket
		if (!this.ready || this.closed || !ws || this.pump) return
		// Respect the service's 16-frame queue while draining pre-roll.
		for (let i = 0; i < 5 && this.pending.length && ws.bufferedAmount < 64000; i++)
			ws.send(this.pending.shift()!)
		if (this.pending.length)
			this.pump = setTimeout(() => {
				this.pump = undefined
				this.send()
			}, 65)
		else if (this.stopping) ws.send(JSON.stringify({ action: 'stop' }))
	}
	finish() {
		this.stopping = true
		this.send()
		return this.result
	}
	close() {
		this.closed = true
		this.socket?.close()
		this.pending.length = 0
		clearTimeout(this.timer)
		clearTimeout(this.pump)
		this.reject(new Error('Closed'))
	}
}

export class VoiceCapture {
	private readonly controller = new AbortController()
	private readonly turn: Utterance
	private readonly signal: AbortSignal
	private live?: LiveTurn
	private mic?: MediaStream
	private context?: AudioContext
	private node?: AudioWorkletNode
	private closing = false
	private waiting = false
	private ended = false
	private queue: ArrayBuffer[] = []
	private watchdog?: ReturnType<typeof setTimeout>
	private flushing?: ReturnType<typeof setTimeout>
	constructor(
		private session: Session,
		private opts: RecorderOptions,
	) {
		this.signal = AbortSignal.any([session.signal, this.controller.signal])
		this.turn = new Utterance(opts.mode === 'manual' ? null : 'adaptive', opts.speech.rate, {
			continuous: opts.mode === 'continuous',
			multiple: opts.mode === 'continuous' && opts.dictate && !!opts.onconfirmed && !!opts.speech.multiple,
			site: !!opts.speech.engine,
			purpose: opts.dictate ? 'dictation' : 'control',
			stream: opts.speech.stream
				? (pcm) => {
						this.live ??= new LiveTurn(
							session,
							this.signal,
							opts,
							(text) => {
								this.turn.revise(text)
								opts.onpartial(text)
							},
							this.fail,
							this.close,
						)
						this.live.add(pcm)
					}
				: undefined,
		})
	}
	private fail = (fault: Fault) => {
		if (this.ended) return
		this.opts.onerror(fault)
		this.close()
	}
	async start() {
		const { signal } = this
		this.opts.onstage('connecting')
		if (
			signal.aborted ||
			!navigator.mediaDevices?.getUserMedia ||
			!globalThis.AudioContext ||
			!globalThis.AudioWorkletNode
		)
			return this.fail('unavailable')
		document.addEventListener(
			'visibilitychange',
			() => {
				if (document.hidden) this.fail('interrupted')
			},
			{ signal },
		)
		window.addEventListener('pagehide', this.close, { once: true, signal })
		this.session.signal.addEventListener('abort', this.close, { once: true, signal })
		try {
			const context = (this.context = new AudioContext())
			const resume = context.resume()
			void resume.catch(() => {})
			const stream = await navigator.mediaDevices.getUserMedia({
				audio: { channelCount: 1, noiseSuppression: true, echoCancellation: true },
				video: false,
			})
			if (signal.aborted) {
				stream.getTracks().forEach((t) => t.stop())
				return
			}
			this.mic = stream
			if (document.hidden) return this.fail('interrupted')
			for (const t of stream.getTracks())
				t.addEventListener('ended', () => this.fail('interrupted'), { signal })
			this.watchdog = setTimeout(() => this.fail('unavailable'), 8000)
			await Promise.all([resume, context.audioWorklet.addModule(pcmURL)])
			if (signal.aborted) return
			const node = (this.node = new AudioWorkletNode(context, 'astering-live-pcm', {
				processorOptions: { rate: this.opts.speech.rate },
			}))
			const mute = context.createGain()
			mute.gain.value = 0
			node.port.onmessage = (e) => {
				if (this.ended) return
				if (e.data === 'flushed') {
					clearTimeout(this.flushing)
					this.release()
					if (!this.waiting) void this.finish()
				} else if (e.data instanceof ArrayBuffer) {
					node.port.postMessage('ack')
					clearTimeout(this.watchdog)
					this.watchdog = setTimeout(() => this.fail('interrupted'), 4000)
					this.append(e.data)
				} else this.fail('overloaded')
			}
			context.createMediaStreamSource(stream).connect(node).connect(mute).connect(context.destination)
			this.opts.onstage('listening')
		} catch (e) {
			if (!signal.aborted)
				this.fail(e instanceof DOMException && e.name === 'NotAllowedError' ? 'denied' : 'unavailable')
		}
	}
	private append(data: ArrayBuffer) {
		if (this.ended) return
		if (this.waiting) {
			if (this.queue.length >= 50) return this.fail('overloaded')
			this.queue.push(data)
			return
		}
		try {
			const frame = this.turn.append(data)
			this.opts.onframe(frame)
			if (frame.end && !this.closing) void this.finish()
		} catch {
			this.fail('overloaded')
		}
	}
	private async file(data: Blob) {
		const { speech, dictate } = this.opts
		const audio = await asBase64(data)
		this.signal.throwIfAborted()
		const common = {
			client: this.session.client,
			signal: AbortSignal.any([this.signal, AbortSignal.timeout(45000)]),
		}
		const { data: result } =
			dictate && !speech.engine
				? await tcyAiTranscribe({
						...common,
						body: { filename: 'command.wav', audio, connection_id: speech.id, cleanup: false },
					})
				: await navigationTranscribe({
						...common,
						body: speech.engine
							? { audio, site_engine: speech.engine, source: 'local' }
							: { audio, connection_id: speech.id, source: 'personal' },
					})
		return result.text ?? ''
	}
	private async finish() {
		if (this.ended || this.waiting) return
		this.waiting = true
		const continuous = this.opts.mode === 'continuous' && !this.closing
		if (!continuous) this.release()
		this.opts.onstage('finishing')
		try {
			if (!this.turn.hasSpeech) {
				if (this.closing && this.opts.mode === 'continuous') this.close()
				else this.fail('quiet')
				return
			}
			const text = (await (this.live ? this.live.finish() : this.file(this.turn.finish()!))).trim()
			this.signal.throwIfAborted()
			this.live = undefined
			if (isEmptyTranscript(text)) {
				if (!continuous && this.opts.mode !== 'continuous') return this.fail('quiet')
			} else if (!(await this.opts.ontext(text))) {
				this.close()
				return
			}
			if (!continuous || this.ended) return this.close()
			this.turn.clear()
			this.waiting = false
			this.opts.onstage('listening')
			const next = this.queue
			this.queue = []
			for (const data of next) this.append(data)
			if (this.closing && !this.waiting && !this.node) void this.finish()
		} catch {
			if (!this.signal.aborted) this.fail('offline')
		}
	}
	stop() {
		if (this.closing || this.ended) return
		this.closing = true
		if (!this.node) {
			if (!this.waiting) this.close()
			return
		}
		this.flushing = setTimeout(() => this.fail('interrupted'), 2000)
		this.node.port.postMessage('flush')
	}
	private release() {
		clearTimeout(this.watchdog)
		this.node?.port.close()
		this.node?.disconnect()
		this.node = undefined
		this.mic?.getTracks().forEach((t) => t.stop())
		void this.context?.close().catch(() => {})
		this.context = undefined
		this.mic = undefined
	}
	close = () => {
		if (this.ended) return
		this.ended = true
		this.controller.abort()
		this.release()
		this.live?.close()
		this.queue = []
		this.turn.clear()
		clearTimeout(this.flushing)
		this.opts.onend()
	}
}
