import {encodeWav} from '@/helpers/tcyAudio'

export const COMMAND_RATE = 16000
const MAX_SAMPLES = 15 * COMMAND_RATE
const WAIT_SAMPLES = 6 * COMMAND_RATE
const TRAILING_SILENCE = 0.8 * COMMAND_RATE
const WINDOW = COMMAND_RATE / 50

// Some recognizers return isolated fillers for short bursts of room noise.
// Don't look these up as names or send them on to the optional assistant.
export function isEmptyTranscript(text: string) {
	const phrase = text.replace(/[\s\p{P}]/gu, '')
	return !phrase || /^(?:(?:然后)?[啊嗯呃唔哦]+|u+h+|u+m+)$/iu.test(phrase)
}

export type CaptureFrame = {
	level: number
	elapsed: number
	end?: 'done' | 'silent' | 'limit'
}

// One bounded buffer per gesture. Leave some room on both sides for quiet
// consonants, but don't upload the seconds spent waiting for the user to start.
export class Utterance {
	private readonly pcm = new Float32Array(MAX_SAMPLES)
	private length = 0
	private start = -1
	private end = 0
	private voiced = 0
	private floor = 0.0002

	// Speech in a quiet room can be softer than a fan in a loud room. Use
	// short-window contrast, keeping the noise estimate below voiced syllables.
	private activity(from: number) {
		let quiet = Infinity
		let peak = 0
		let crossings = 0
		const windows = Math.floor((this.length - from) / WINDOW)
		if (!windows) return {level: 0, speech: false}
		for (let block = 0; block < windows; block++) {
			const start = from + block * WINDOW
			let power = 0
			for (let i = start; i < start + WINDOW; i++) {
				const value = this.pcm[i]
				power += value * value
				if (i > start && value * this.pcm[i - 1] < 0) crossings++
			}
			const rms = Math.sqrt(power / WINDOW)
			quiet = Math.min(quiet, rms)
			peak = Math.max(peak, rms)
		}
		const steadyNoise = windows > 1 && peak < quiet * 1.65 && crossings > windows * WINDOW * 0.34
		const threshold = Math.max(0.0004, this.floor * 2)
		const speech = !steadyNoise && peak > threshold
		if (!speech || quiet < this.floor) {
			this.floor += (quiet - this.floor) * (steadyNoise ? 0.55 : 0.25)
		}
		return {
			level: Math.min(1, Math.sqrt(peak * 10)),
			speech,
		}
	}

	append(block: ArrayBuffer): CaptureFrame {
		const view = new DataView(block)
		const from = this.length
		const count = Math.min(Math.floor(block.byteLength / 2), MAX_SAMPLES - from)
		for (let i = 0; i < count; i++) {
			this.pcm[this.length++] = view.getInt16(i * 2, true) / 32768
		}
		const {speech, level} = this.activity(from)
		if (speech) {
			if (this.start < 0) this.start = from
			this.end = this.length
			this.voiced += count
		} else {
			if (!this.hasSpeech && this.length - this.end > COMMAND_RATE * 0.4) {
				this.start = -1
				this.voiced = 0
			}
		}

		const state: CaptureFrame = {
			level,
			elapsed: this.length / COMMAND_RATE,
		}
		if (this.length >= MAX_SAMPLES) state.end = 'limit'
		else if (this.hasSpeech && this.length - this.end >= TRAILING_SILENCE) state.end = 'done'
		else if (!this.hasSpeech && this.length >= WAIT_SAMPLES) state.end = 'silent'
		return state
	}

	private get hasSpeech() {
		return this.voiced >= 0.16 * COMMAND_RATE
	}

	finish() {
		if (!this.hasSpeech) return
		const first = Math.max(0, this.start - 0.32 * COMMAND_RATE)
		const last = Math.min(this.length, this.end + 0.24 * COMMAND_RATE)
		return encodeWav(this.pcm.subarray(first, last), COMMAND_RATE)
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
