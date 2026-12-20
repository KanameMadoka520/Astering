import {encodeWav} from '@/helpers/tcyAudio'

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

// One bounded buffer per gesture. Leave some room on both sides for quiet
// consonants, but don't upload the seconds spent waiting for the user to start.
export class Utterance {
	private readonly pcm: Float32Array
	private readonly windowSamples: number

	constructor(private readonly silenceSeconds: number | null = 0.8, private readonly rate = COMMAND_RATE) {
		this.pcm = new Float32Array(15 * rate)
		this.windowSamples = rate / 50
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
	private activity(from: number) {
		let quiet = Infinity
		let peak = 0
		let crossings = 0
		const windows = Math.floor((this.length - from) / this.windowSamples)
		if (!windows) return {level: 0, speech: false}
		for (let block = 0; block < windows; block++) {
			const start = from + block * this.windowSamples
			let power = 0
			let total = 0
			for (let i = start; i < start + this.windowSamples; i++) {
				const value = this.pcm[i]
				power += value * value
				total += value
				if (i > start && value * this.pcm[i - 1] < 0) crossings++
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
		const initialFloor = !this.hasSpeech && (similar || from === 0)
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

	append(block: ArrayBuffer): CaptureFrame {
		const view = new DataView(block)
		const from = this.length
		const count = Math.min(Math.floor(block.byteLength / 2), this.pcm.length - from)
		for (let i = 0; i < count; i++) {
			this.pcm[this.length++] = view.getInt16(i * 2, true) / 32768
		}
		const {speech, level} = this.activity(from)
		if (speech) {
			if (this.start < 0) this.start = from
			this.end = this.length
			this.voiced += count
		} else {
			if (!this.hasSpeech && this.length - this.end > this.rate * 0.4) {
				this.start = -1
				this.voiced = 0
			}
		}

		const state: CaptureFrame = {
			level,
			elapsed: this.length / this.rate,
			pause: this.hasSpeech ? (this.length - this.end) / this.rate : 0,
			voiced: this.hasSpeech,
		}
		if (this.length >= this.pcm.length) state.end = 'limit'
		else if (this.silenceSeconds !== null) {
			if (this.hasSpeech && state.pause >= this.silenceSeconds) state.end = 'done'
			else if (!this.hasSpeech && this.length >= this.rate * 6) state.end = 'silent'
		}
		return state
	}

	get hasSpeech() {
		return this.voiced >= 0.16 * this.rate
	}

	finish() {
		if (!this.hasSpeech) return
		const first = Math.max(0, this.start - 0.32 * this.rate)
		const last = Math.min(this.length, this.end + 0.24 * this.rate)
		return encodeWav(this.pcm.subarray(first, last), this.rate)
	}

	clear() {
		this.pcm.fill(0)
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
