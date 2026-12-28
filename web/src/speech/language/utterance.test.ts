// Adapted from Astering .81 frontend/src/helpers/navigation/utterance.test.ts.
import { describe, expect, it } from 'vitest'

import { phraseShape } from './turnTiming'
import { COMMAND_RATE, isEmptyTranscript, Utterance } from './utterance'

it('treats filler-only transcripts as silence while preserving short replies and names', () => {
	for (const text of [' ', '。', '嗯。', '然后嗯。', 'Um…']) expect(isEmptyTranscript(text)).toBe(true)
	for (const text of ['好', '没错', '嗯，去笔记。', 'UI', '1', 'A'])
		expect(isEmptyTranscript(text)).toBe(false)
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
	it('waits for the user in manual mode and honors short and long pauses', () => {
		const manual = new Utterance(null)
		append(manual, 65, () => silent)
		append(manual, 4, voice)
		expect(append(manual, 15, () => silent).end).toBeUndefined()
		expect(manual.hasSpeech).toBe(true)
		for (const pause of [0.5, 0.8, 1.2]) {
			const mic = new Utterance(pause)
			append(mic, 4, voice)
			expect(append(mic, 10 * pause, () => silent).end).toBe('done')
		}
	})

	it.each([25, 300, 2900])(
		'preserves speech and pauses at level %i without long silent padding',
		async (level) => {
			const recorder = new Utterance()
			append(recorder, 20, () => silent)
			append(recorder, 4, () => voice(level))
			append(recorder, 6, () => silent)
			append(recorder, 3, () => voice(level))
			expect(append(recorder, 8, () => silent).end).toBe('done')
			const audio = recorder.finish()!
			expect(audio.type).toBe('audio/wav')
			expect(audio.size).toBe(44 + Math.round((1.3 + 0.32 + 0.24) * COMMAND_RATE) * 2)
			expect(
				Buffer.from(await audio.arrayBuffer())
					.toString('base64')
					.slice(0, 5),
			).toBe('UklGR')
		},
	)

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

	it.each([16000, 24000])(
		'ignores a constant offset and low fan noise before and after a word at %i Hz',
		(rate) => {
			const background = new Int16Array(rate / 10)
			let phase = 0
			function sample(speaking = false) {
				for (let i = 0; i < background.length; i++) {
					const t = (phase++ * Math.PI * 2) / rate
					const fan = 155 * Math.sin(118 * t) + 95 * Math.sin(237 * t) + 47 * Math.sin(356 * t)
					const word = Math.sin(166 * t) * (1800 + 1400 * Math.cos(7 * t))
					background[i] = Math.round(32 + fan + (speaking ? word : 0))
				}
				return background.buffer
			}
			const idle = new Utterance(0.8, rate)
			expect(append(idle, 60, sample).end).toBe('silent')
			expect(idle.finish()).toBeUndefined()
			const mic = new Utterance(0.8, rate)
			append(mic, 10, sample)
			expect(append(mic, 6, () => sample(true)).voiced).toBe(true)
			let frame = mic.append(sample())
			for (let i = 1; i < 13 && !frame.end; i++) frame = mic.append(sample())
			expect(frame.end).toBe('done')
			expect(mic.finish()).toBeTruthy()
		},
	)

	it('keeps the short final block and never crosses the 15 second WAV boundary', () => {
		const mic = new Utterance()
		append(mic, 149, voice)
		mic.append(voice(1000, 128))
		expect(mic.finish()?.size).toBe(44 + (149 * frame + 128) * 2)
		expect(mic.append(voice()).end).toBe('limit')
		expect(mic.finish()?.size).toBe(44 + COMMAND_RATE * 30)
	})
})

describe('hands-free turn detection', () => {
	it('treats a trailing conjunction or a hesitation as unfinished even with ASR punctuation', () => {
		for (const text of [
			'我想先',
			'文档里的。',
			'我们 review 完之后，',
			'I need to…',
			'The next item is',
			'问题是 because.',
			'Actually, uh...',
		]) {
			expect(phraseShape(text), text).toBe('unfinished')
		}
		expect(phraseShape('Please add a photo.')).toBe('sentence')
	})

	it('does not open a recognizer for minutes of silence, preserves onsets and stays bounded across turns', () => {
		let sent = 0
		const mic = new Utterance('adaptive', COMMAND_RATE, {
			continuous: true,
			stream: (pcm) => {
				sent += pcm.byteLength
			},
		})
		for (let i = 0; i < 1800; i++) {
			if (mic.append(silent).end) throw new Error('Silence must not end hands-free mode')
		}
		expect(sent).toBe(0)
		mic.append(voice())
		expect(sent).toBe(0)
		mic.append(voice())
		expect(sent).toBe(frame * 2 * 6)
		expect(mic.finish()).toBeUndefined()
		mic.revise('打开日历')
		expect(append(mic, 4, () => silent).end).toBe('done')
		mic.clear()
		expect(mic.hasSpeech).toBe(false)
		sent = 0
		append(mic, 144, voice)
		expect(append(mic, 6, voice).end).toBe('limit')
		expect(sent).toBe(COMMAND_RATE * 30)
	})

	it('waits for unfinished phrases, learns hesitations and accepts a correction before a turn boundary', () => {
		const mic = new Utterance('adaptive')
		append(mic, 8, voice)
		mic.revise('请帮我打开')
		append(mic, 11, () => silent)
		append(mic, 5, voice)
		mic.revise('请帮我打开日历，不对')
		append(mic, 9, () => silent)
		append(mic, 4, voice)
		mic.revise('请帮我打开日历，不对，打开网盘。')
		append(mic, 7, () => silent)
		expect(append(mic, 2, () => silent).end).toBe('done')
	})

	it('discards the previous phrase and its tail until a full quiet boundary', () => {
		const streamed: ArrayBuffer[] = []
		const mic = new Utterance('adaptive', COMMAND_RATE, {
			continuous: true,
			stream: (pcm) => streamed.push(pcm),
		})
		append(mic, 4, voice)
		expect(streamed.length).toBeGreaterThan(0)
		mic.discardUntilQuiet()
		streamed.length = 0

		append(mic, 6, voice)
		append(mic, 3, () => silent)
		append(mic, 4, voice)
		expect(mic.hasSpeech).toBe(false)
		expect(streamed).toEqual([])

		append(mic, 4, () => silent)
		const next = voice()
		expect(append(mic, 4, () => next).voiced).toBe(true)
		expect(streamed).toEqual([next, next, next, next])
	})

	it('ends a stable request for the notes page promptly, without shortening an unfinished title or dictation', () => {
		for (const text of ['打开我的笔记', '请帮我进入笔记', 'Open my notes', 'Show me my notes']) {
			const mic = new Utterance('adaptive')
			append(mic, 10, voice)
			mic.revise(text)
			expect(append(mic, 3, () => silent).end).toBeUndefined()
			expect(append(mic, 1, () => silent).end).toBe('done')
			expect(phraseShape(text, 'dictation')).toBe('open')
		}
		for (const text of ['打开笔记里面的', '打开我的笔记，', 'Open my notes about', 'Open my notes, I mean']) {
			expect(phraseShape(text)).toBe('unfinished')
		}
		expect(phraseShape('我刚才提到的那份课堂笔记')).toBe('open')
	})

	it('allows pauses when dictating content even if the words sound like a navigation command', () => {
		const mic = new Utterance('adaptive', COMMAND_RATE, { purpose: 'dictation', continuous: true })
		append(mic, 5, voice)
		mic.revise('Open calendar')
		append(mic, 7, () => silent)
		mic.revise('Open calendar and')
		append(mic, 7, () => silent)
		append(mic, 4, voice)
		mic.revise('Open calendar and check our plans.')
		expect(append(mic, 10, () => silent).end).toBe('done')
	})
})

it('lets the cloud find sentences and rotates on a pause before its server deadline', () => {
	const settings = { purpose: 'dictation' as const, continuous: true, multiple: true, stream: () => {} }
	const mic = new Utterance('adaptive', COMMAND_RATE, settings)
	const data = voice()
	append(mic, 10, () => data)
	mic.revise('一句话。')
	expect(append(mic, 20, () => silent).end).toBeUndefined()
	append(mic, 20, () => data)
	expect(append(mic, 35, () => silent).end).toBe('done')
	mic.clear()
	append(mic, 1060, () => data)
	expect(append(mic, 3, () => silent).end).toBe('done')
	mic.clear()
	expect(append(mic, 1350, () => data).end).toBe('limit')
})
