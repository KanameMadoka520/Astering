import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'

const source = readFileSync(new URL('./livePcmCapture.js', import.meta.url), 'utf8')

function recorder(inputRate: number, rate: number) {
	const frames: number[] = []
	const notices: string[] = []
	const port = {
		onmessage: (_: { data: string }) => {},
		postMessage(message: string | ArrayBuffer) {
			if (typeof message === 'string') notices.push(message)
			else {
				const data = new DataView(message)
				for (let i = 0; i < message.byteLength; i += 2) frames.push(data.getInt16(i, true))
			}
		},
	}
	type Processor = new (options: { processorOptions: { rate: number } }) => {
		process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean
	}
	let node: InstanceType<Processor>
	runInNewContext(source, {
		sampleRate: inputRate,
		AudioWorkletProcessor: class {
			port = port
		},
		registerProcessor(name: string, ctor: Processor) {
			expect(name).toBe('astering-live-pcm')
			node = new ctor({ processorOptions: { rate } })
		},
	})
	return {
		frames,
		notices,
		tick(length: number, amplitude?: number) {
			const channels = amplitude === undefined ? [] : [new Float32Array(length).fill(amplitude)]
			node.process([channels], [[new Float32Array(length)]])
		},
		send(data: string) {
			port.onmessage({ data })
		},
	}
}

describe('live PCM capture used by the notebook and voice control', () => {
	it.each([
		[48000, 24000],
		[48000, 16000],
		[44100, 16000],
		[44100, 24000],
	])('keeps the same clock at %d to %d Hz when active silent input has zero channels', (input, rate) => {
		const normal = recorder(input, rate),
			silent = recorder(input, rate)
		for (const [size, signal] of [
			[121, 0.5],
			[128, 0],
			[64, 0],
			[256, 0],
			[128, -0.5],
		] as const) {
			normal.tick(size, signal)
			silent.tick(size, signal || undefined)
		}
		for (const capture of [normal, silent]) {
			capture.send('flush')
			expect(capture.notices).toEqual(['flushed'])
			expect(capture.frames.length).toBe(Math.ceil((697 * rate) / input))
			expect(capture.frames[0]).toBe(16384)
			expect(capture.frames[Math.floor(capture.frames.length / 2)]).toBe(0)
			expect(capture.frames.at(-1)).toBe(-16384)
		}
		expect(normal.frames).toEqual(silent.frames)
	})
	it('does not build an unbounded queue of silence after a stalled main thread', () => {
		const capture = recorder(48000, 16000)
		for (let i = 0; i < 1000; i++) capture.tick(128)
		expect(capture.frames.length).toBe(3 * 1600)
		expect(capture.notices).toEqual(['overflow'])
	})
	it('accepts a long silent span with regular acknowledgements and preserves the next word', () => {
		const capture = recorder(48000, 24000)
		for (let i = 0; i < 70; i++) {
			capture.tick(4800)
			capture.send('ack')
		}
		capture.tick(4800, 0.5)
		capture.send('flush')
		expect(capture.frames.length).toBe(71 * 2400)
		expect(capture.frames[70 * 2400 - 1]).toBe(0)
		expect(capture.frames[70 * 2400]).toBe(16384)
		expect(capture.notices).toEqual(['flushed'])
	})
})
