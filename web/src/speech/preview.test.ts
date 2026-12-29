import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IntentPreview, type PreviewHint } from './preview'
import type { NavigationResult, VoiceAlias } from '@sdk/types.gen'

const scope = 'notes/model-a'
const query = 'Where did I put that thing?'
const calendar = { intent: { page: 'calendar' } } as NavigationResult

function setup(aliases: VoiceAlias[] = []) {
	const preview = new IntentPreview()
	const interpret = vi.fn(async (_: string, _signal: AbortSignal) => calendar)
	const show = vi.fn<(hint?: PreviewHint) => void>()
	const signal = new AbortController()
	const caption = (text: string, enabled = true) =>
		preview.caption(text, {
			today: '2026-12-29',
			scope,
			surface: 'notes',
			aliases,
			show,
			interpret: enabled ? interpret : undefined,
		})
	const take = (text = query) => preview.take(text, scope, signal.signal)
	return { preview, interpret, signal, caption, take, show }
}

describe('voice control can classify a caption but never act on it', () => {
	beforeEach(() => vi.useFakeTimers())
	afterEach(() => vi.useRealTimers())
	it('labels exact commands locally and never sends omitted, unsafe, ambiguous, or manual input', async () => {
		const { caption, take, show, interpret } = setup()
		caption('Open notes.', false)
		expect(show).toHaveBeenLastCalledWith({ status: 'ready', page: 'notes' })
		caption('Open drive.')
		expect(show).toHaveBeenLastCalledWith({ status: 'ready', page: 'drive' })
		caption(query, false)
		for (const text of [
			'帮我打开。',
			'打开',
			'取消',
			'确认',
			'I would like to open...',
			'help me find that password',
			'Where did I put that token?',
			'What about my OTP?',
			'remind me about that meeting',
			'Where did I put that? https://example.test',
			'a'.repeat(241),
			'你打开笔记。',
			'我没打算打开日历。',
			'No need to open the calendar.',
			'我不是想让你删除项目',
		]) {
			caption(text)
			await vi.advanceTimersByTimeAsync(450)
		}
		expect(interpret).not.toHaveBeenCalled()
		expect(take()).toBeUndefined()
	})
	it('never predicts a shortcut or its incomplete prefix using a model', async () => {
		const { caption, interpret, show } = setup([{ phrase: 'where did my notebook go', page: 'drive' }])
		caption('where did my notebook')
		await vi.advanceTimersByTimeAsync(350)
		caption('where did my notebook go')
		await vi.runAllTimersAsync()
		expect(interpret).not.toHaveBeenCalled()
		expect(show).toHaveBeenLastCalledWith({ status: 'ready', page: 'drive' })
	})
	it('holds an open phrase, drops its stale timer and reuses one response across punctuation changes', async () => {
		const { caption, interpret, take, show } = setup()
		caption('Where did I see that earlier')
		await vi.advanceTimersByTimeAsync(210)
		expect(interpret).not.toHaveBeenCalled()
		caption(query)
		await vi.advanceTimersByTimeAsync(1)
		expect(interpret).toHaveBeenCalledExactlyOnceWith(query, expect.any(AbortSignal))
		expect(show).toHaveBeenLastCalledWith({ status: 'ready', page: 'calendar' })
		caption('Where did I put that thing')
		await vi.advanceTimersByTimeAsync(400)
		await expect(take('Where did I put that thing')).resolves.toEqual(calendar)
		expect(interpret).toHaveBeenCalledOnce()
	})
	it('waits for stability on an open fragment, and cancels when a user corrects themselves', async () => {
		const { caption, interpret, take, show, preview } = setup()
		caption('Where did I see that earlier')
		await vi.advanceTimersByTimeAsync(259)
		expect(interpret).not.toHaveBeenCalled()
		await vi.advanceTimersByTimeAsync(1)
		expect(interpret).toHaveBeenCalledOnce()
		caption('Open notes')
		expect(interpret.mock.calls[0][1].aborted).toBe(true)
		expect(show).toHaveBeenLastCalledWith({ status: 'ready', page: 'notes' })
		caption(query)
		await vi.advanceTimersByTimeAsync(260)
		expect(interpret).toHaveBeenCalledOnce()
		expect(take('Open notes')).toBeUndefined()
		preview.reset()
		caption(query)
		await vi.advanceTimersByTimeAsync(1)
		expect(interpret).toHaveBeenCalledTimes(2)
	})
	it('drops a fast result on a different final transcript, changed account scope or new turn', async () => {
		const { caption, interpret, preview, take, signal } = setup()
		caption(query)
		await vi.advanceTimersByTimeAsync(1)
		preview.finalize('Open notes')
		expect(interpret.mock.calls[0][1].aborted).toBe(true)
		expect(take('Open notes')).toBeUndefined()
		preview.reset()
		caption(query)
		await vi.advanceTimersByTimeAsync(1)
		await expect(preview.take(query, 'another', signal.signal)).rejects.toMatchObject({ name: 'AbortError' })
		preview.reset()
		expect(take()).toBeUndefined()
	})
	it('does not silently retry a failed or superseded prediction', async () => {
		const { caption, interpret, take, show } = setup()
		interpret.mockRejectedValueOnce(new Error('unavailable'))
		caption(query)
		await vi.advanceTimersByTimeAsync(1)
		expect(show).toHaveBeenLastCalledWith({ status: 'failed' })
		await expect(take()).rejects.toThrow('unavailable')
		await expect(take()).rejects.toMatchObject({ name: 'AbortError' })
		expect(interpret).toHaveBeenCalledOnce()
	})
	it('aborts in-flight work on close and clears its UI even if a transport ignores cancellation', async () => {
		const { preview, caption, interpret, show, signal, take } = setup()
		let finish!: (result: NavigationResult) => void
		interpret.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve
				}),
		)
		caption(query)
		await vi.advanceTimersByTimeAsync(1)
		const pending = take()
		signal.abort()
		expect(interpret.mock.calls[0][1].aborted).toBe(true)
		show.mockClear()
		finish(calendar)
		await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
		expect(show).not.toHaveBeenCalled()
		preview.reset()
		caption('Where did I see that earlier')
		preview.flush()
		await vi.advanceTimersByTimeAsync(500)
		expect(interpret).toHaveBeenCalledOnce()
	})
})
