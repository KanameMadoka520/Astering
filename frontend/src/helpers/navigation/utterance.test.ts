import {describe, expect, it} from 'vitest'

import {asBase64, COMMAND_RATE, isEmptyTranscript, Utterance} from './utterance'

it('treats filler-only transcripts as silence while preserving short replies and names', () => {
	for (const text of [' ', '。', '嗯。', '然后嗯。', 'Um…']) expect(isEmptyTranscript(text)).toBe(true)
	for (const text of ['好', '没错', '嗯，去笔记。', 'UI', '1', 'A']) expect(isEmptyTranscript(text)).toBe(false)
})

const frame = COMMAND_RATE / 10
const silent = new ArrayBuffer(frame * 2)

function voice(amplitude = 4000, count = frame) {
	const pcm = new Int16Array(count)
	for (let i = 0; i < count; i++) {
		pcm[i] = Math.sin(i / 16) * amplitude * (1 + Math.cos(i / 240) * 0.7)
	}
	return pcm.buffer
}

function noise() {
	let seed = 41
	return () => {
		const pcm = new Int16Array(frame)
		for (let i = 0; i < frame; i++) {
			seed = (seed * 16807) % 2147483647
			pcm[i] = Math.round((seed / 2147483647 - 0.5) * 1200)
		}
		return pcm.buffer
	}
}

function append(recorder: Utterance, count: number, data: () => ArrayBuffer) {
	for (let i = 1; i < count; i++) expect(recorder.append(data()).end).toBeUndefined()
	return recorder.append(data())
}

describe('short private microphone commands', () => {
	it.each([25, 300, 2900])('preserves speech and pauses at level %i without long silent padding', async level => {
		const recorder = new Utterance()
		append(recorder, 20, () => silent)
		append(recorder, 4, () => voice(level))
		append(recorder, 6, () => silent)
		append(recorder, 3, () => voice(level))
		expect(append(recorder, 8, () => silent).end).toBe('done')
		const audio = recorder.finish()!
		expect(audio.type).toBe('audio/wav')
		expect(audio.size).toBe(44 + Math.round((1.3 + 0.32 + 0.24) * COMMAND_RATE) * 2)
		expect((await asBase64(audio)).slice(0, 5)).toBe('UklGR')
	})

	it('does not send silence, an isolated pulse or a steady broadband noise floor', () => {
		const mic = new Utterance()
		mic.append(voice())
		expect(append(mic, 59, () => silent).end).toBe('silent')
		expect(mic.finish()).toBeUndefined()
		const fan = new Utterance()
		expect(append(fan, 60, noise()).end).toBe('silent')
		expect(fan.finish()).toBeUndefined()
	})

	it('ends while background noise continues', () => {
		const mic = new Utterance()
		const background = noise()
		append(mic, 6, background)
		append(mic, 5, voice)
		expect(append(mic, 8, background).end).toBe('done')
		expect(mic.finish()).toBeTruthy()
	})

	it('keeps the short final block and never crosses the 15 second WAV boundary', () => {
		const mic = new Utterance()
		append(mic, 149, voice)
		mic.append(voice(1000, 128))
		expect(mic.finish()?.size).toBe(44 + (149 * frame + 128) * 2)
		expect(mic.append(voice()).end).toBe('limit')
		expect(mic.finish()?.size).toBe(44 + COMMAND_RATE * 30)
	})
})
