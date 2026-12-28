// Ported from Astering .81 frontend/src/helpers/navigation/utterance.ts.
import { encodeWav } from './wav'
import { TurnTiming, type TurnPause, type TurnUse } from './turnTiming'

export const COMMAND_RATE = 16000

// Some recognizers return isolated fillers for short bursts of room noise.
// Don't look these up as names or send them on to the optional assistant.
export function isEmptyTranscript(text: string) {
	const phrase = text.replace(/[\s\p{P}]/gu, '')
	return !phrase || /^(?:(?:然后)?[啊嗯呃唔哦]+|u+h+|u+m+|youknow)$/iu.test(phrase)
}

export type CaptureFrame = {
	level: number
	elapsed: number
	pause: number
	voiced: boolean
	end?: 'done' | 'silent' | 'limit'
}

type TurnOptions = {
	continuous?: boolean
	purpose?: TurnUse
	site?: boolean
	multiple?: boolean
	stream?: (pcm: ArrayBuffer) => void
}

// Retain half a second while waiting, including the two frames used to
// confirm speech. Streamed audio leaves the detector immediately. File-only
// recognizers get a bounded WAV built once at the end of the turn.
export class Utterance {
	private readonly windowSamples: number
	private readonly timing: TurnTiming
	private readonly limit: number
	private frames: ArrayBuffer[] = []
	private from = 0
	private quietBeforeNext: number | undefined

	constructor(
		private readonly silenceSeconds: TurnPause = 0.8,
		private readonly rate = COMMAND_RATE,
		private readonly options: TurnOptions = {},
	) {
		this.windowSamples = rate / 50
		this.timing = new TurnTiming(options.purpose ?? 'control')
		const cloud = options.purpose === 'dictation' && options.stream && !options.site
		this.limit = (cloud ? (options.multiple ? 135 : 28) : 15) * rate
	}

	private length = 0
	private start = -1
	private end = 0
	private voiced = 0
	private lastBand = 0
	private steadyFrames = 0
	private floor = 0.00014

	// Speech in a quiet room can be softer than a fan in a loud room. Use
	// short-window contrast, keeping the noise estimate below voiced syllables.
	private activity(view: DataView, count: number) {
		let quiet = Infinity
		let peak = 0
		let crossings = 0
		const windows = Math.floor(count / this.windowSamples)
		if (!windows) return { level: 0, speech: false }
		for (let block = 0; block < windows; block++) {
			const start = block * this.windowSamples
			let power = 0
			let total = 0
			let previous = 0
			for (let i = start; i < start + this.windowSamples; i++) {
				const value = view.getInt16(i * 2, true) / 32768
				power += value * value
				total += value
				if (value * previous < 0) crossings++
				previous = value
			}
			// Remove microphone DC offset from detection only. The recognizer
			// always receives the original samples.
			const rms = Math.sqrt(Math.max(0, power / this.windowSamples - (total / this.windowSamples) ** 2))
			quiet = Math.min(quiet, rms)
			peak = Math.max(peak, rms)
		}
		// Broadband hiss has many zero crossings. Fans and mains hum have
		// few, but their 20 ms windows stay similar across adjacent frames.
		// Once speech starts, wait for three stable 100 ms frames before
		// adapting to a new background so a held vowel isn't cut short.
		const band = (quiet + peak) / 2
		const stable = windows > 1 && peak < quiet * 1.8
		const similar = this.lastBand > 0 && band < this.lastBand * 1.28 && this.lastBand < band * 1.28
		this.steadyFrames = stable && similar ? this.steadyFrames + 1 : 0
		this.lastBand = band
		const broadband = crossings > windows * this.windowSamples * 0.34
		const initialFloor = !this.hasSpeech && (similar || this.length === 0)
		const steadyNoise = stable && (broadband || (peak < 0.035 && (this.steadyFrames >= 3 || initialFloor)))
		const threshold = Math.max(0.00025, this.floor * 2)
		const speech = !steadyNoise && peak > threshold
		if (!speech || quiet < this.floor) {
			this.floor += steadyNoise ? (band - this.floor) * 0.62 : (quiet - this.floor) * 0.25
		}
		return {
			level: Math.min(1, Math.sqrt(peak * 10)),
			speech,
		}
	}

	revise(transcript: string) {
		this.timing.revise(transcript, this.length / this.rate)
	}

	append(block: ArrayBuffer): CaptureFrame {
		const samples = block.byteLength / 2
		const from = this.length
		const remaining = this.limit - (this.options.continuous ? this.length - this.from : this.length)
		const count = Math.min(samples, remaining)
		const { speech, level } = this.activity(new DataView(block), count)
		if (this.quietBeforeNext !== undefined) {
			this.quietBeforeNext = speech ? 0 : this.quietBeforeNext + count
			if (this.quietBeforeNext >= this.rate * 0.4) this.quietBeforeNext = undefined
			return { level, elapsed: 0, pause: 0, voiced: false }
		}
		this.length += count
		if (count > 0) this.frames.push(count === samples ? block : block.slice(0, count * 2))
		if (speech) {
			if (this.start < 0) this.start = from
			if (this.hasSpeech) this.timing.resumed((from - this.end) / this.rate)
			this.end = this.length
			this.voiced += count
		} else if (!this.hasSpeech && this.length - this.end > this.rate * 0.4) {
			this.start = -1
			this.voiced = 0
		}

		if (!this.hasSpeech) {
			while (this.length - this.from > this.rate * 0.5) {
				this.from += this.frames.shift()!.byteLength / 2
			}
		} else if (this.options.stream) {
			for (const pcm of this.frames) this.options.stream(pcm)
			this.frames.length = 0
		}
		const duration = this.options.continuous ? this.length - this.from : this.length
		const state: CaptureFrame = {
			level,
			elapsed: this.options.continuous && !this.hasSpeech ? 0 : duration / this.rate,
			pause: this.hasSpeech ? (this.length - this.end) / this.rate : 0,
			voiced: this.hasSpeech,
		}
		if (duration >= this.limit) state.end = 'limit'
		else if (this.options.purpose === 'dictation' && duration > this.limit * 0.78 && state.pause >= 0.25)
			state.end = 'done'
		// In this mode the provider or server finds the sentence boundaries
		// while we speak. Only close after an extended rest or for rotation.
		else if (this.options.multiple) {
			if (state.pause >= 3.5) state.end = 'done'
		} else if (this.silenceSeconds !== null) {
			if (
				this.hasSpeech &&
				(this.silenceSeconds === 'adaptive'
					? this.timing.finished(this.length / this.rate, state.pause, this.voiced / this.rate)
					: state.pause >= this.silenceSeconds)
			)
				state.end = 'done'
			else if (!this.hasSpeech && !this.options.continuous && this.length >= this.rate * 6)
				state.end = 'silent'
		}
		return state
	}

	get hasSpeech() {
		return this.voiced >= 0.16 * this.rate
	}

	finish() {
		if (!this.hasSpeech || this.options.stream) return
		const first = Math.max(this.from, this.start - 0.32 * this.rate)
		const last = Math.min(this.length, this.end + 0.24 * this.rate)
		const pcm = new Float32Array(last - first)
		let position = this.from
		for (const chunk of this.frames) {
			const view = new DataView(chunk)
			for (let i = 0; i < chunk.byteLength && position < last; i += 2, position++) {
				if (position >= first) pcm[position - first] = view.getInt16(i, true) / 32768
			}
		}
		const wav = encodeWav(pcm, this.rate)
		pcm.fill(0)
		return wav
	}

	// Carry the learned room level and speaking pace into the next turn.
	clear() {
		this.frames.length = 0
		this.length = this.end = this.voiced = this.from = 0
		this.start = -1
		this.timing.reset()
	}

	discardUntilQuiet() {
		this.clear()
		this.quietBeforeNext = 0
	}
}

export function asBase64(wav: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader()
		reader.onload = () => {
			if (typeof reader.result === 'string') resolve(reader.result.slice(reader.result.indexOf(',') + 1))
			else reject(new Error('Invalid audio'))
		}
		reader.onerror = () => reject(reader.error)
		reader.readAsDataURL(wav)
	})
}
