import { it, expect, vi } from 'vitest'
import { Tidier } from './tidy.svelte'
import { preparation, outputLength } from './file'

function setup() {
	let value = 'private prefix'
	let scope = 'first'
	let resolve!: (s?: string) => void
	const send = vi.fn(
		(_text: string, _id: string, _signal: AbortSignal) =>
			new Promise<string | undefined>((next) => (resolve = next)),
	)
	const tidy = new Tidier({
		read: () => value,
		replace: (next) => (value = next),
		model: () => ({ id: 'chosen', name: 'Synthetic', scope }),
		request: send,
		writable: () => true,
		limit: () => 12000,
		protocol: () => undefined,
	})
	return {
		tidy,
		send,
		get: () => value,
		set: (s: string) => {
			value = s
			tidy.edited()
		},
		append: (s: string) => {
			const next = value + ' ' + s
			tidy.append(value, next)
			value = next
		},
		finish: (s?: string) => resolve(s),
		switch: () => {
			scope = 'second'
			tidy.changed()
		},
	}
}
it('defaults to no LLM, sends only the unedited voice suffix once per recording and supports undo', async () => {
	const f = setup()
	f.tidy.begin()
	f.append('text')
	await f.tidy.finish()
	expect(f.send).not.toHaveBeenCalled()
	f.tidy.auto = true
	f.tidy.begin()
	f.append('one')
	f.append('two')
	const pending = f.tidy.finish()
	expect(f.send).toHaveBeenCalledOnce()
	expect(f.send.mock.calls[0].slice(0, 2)).toEqual(['one two', 'chosen'])
	f.finish('1, 2.')
	await pending
	expect(f.get()).toBe('private prefix text 1, 2.')
	f.tidy.undo()
	expect(f.get()).toBe('private prefix text one two')
})
it('skips auto cleanup after a mid-recording edit, cancel or a destination change', async () => {
	const f = setup()
	f.tidy.auto = true
	f.tidy.begin()
	f.append('one')
	f.set('typed instead')
	f.append('two')
	await f.tidy.finish()
	f.tidy.begin()
	f.append('three')
	f.tidy.abortBatch()
	await f.tidy.finish()
	f.tidy.begin()
	f.append('four')
	f.switch()
	await f.tidy.finish()
	expect(f.send).not.toHaveBeenCalled()
	expect(f.tidy.auto).toBe(false)
})
it('does not replace a draft edited during cleanup, even if it is later edited back', async () => {
	const f = setup(),
		pending = f.tidy.run()
	f.set('edit')
	f.set('private prefix')
	f.finish('alternative')
	await pending
	expect(f.get()).toBe('private prefix')
	expect(f.tidy.proposal).toBe('alternative')
	f.tidy.reset()
	const next = f.tidy.run()
	const signal = f.send.mock.calls[1][2]
	f.switch()
	expect(signal.aborted).toBe(true)
	f.finish('late')
	await next
	expect(f.get()).toBe('private prefix')
	expect(f.tidy.proposal).toBe('')
})
it('does not truncate or lose text when cleanup fails or returns oversized output', async () => {
	const f = setup()
	for (const result of [undefined, '', 'a'.repeat(12001)]) {
		const pending = f.tidy.run()
		f.finish(result)
		await pending
		expect(f.tidy.failed).toBe(true)
		expect(f.get()).toBe('private prefix')
	}
})
it('keeps file names private and enforces source and normalized audio limits', () => {
	const file = { size: 128, name: 'private sample.mp3', type: 'audio/mpeg' }
	const speech = { id: 'mock', name: 'mock', stream: false, rate: 16000 }
	expect(preparation(file, speech).filename).toBe('recording.mp3')
	expect(preparation({ ...file, name: 'name.m4a' }, speech, 'openai-audio').rate).toBe(16000)
	expect(preparation(file, speech, 'openai-realtime').rate).toBe(24000)
	expect(preparation(file, { ...speech, engine: 'balanced' }).seconds).toBe(15)
	expect(() => preparation({ ...file, size: 0 }, speech)).toThrow('empty')
	expect(() => preparation({ ...file, size: 17 * 1024 * 1024 }, speech)).toThrow('size')
	expect(() => preparation({ ...file, name: 'secret.html', type: 'text/html' }, speech)).toThrow(
		'unsupported',
	)
	expect(() => outputLength(24000, 500, 600)).toThrow('size')
	expect(() => outputLength(16000, 16, 15)).toThrow('length')
	expect(outputLength(16000, 15, 15)).toBe(240000)
})
