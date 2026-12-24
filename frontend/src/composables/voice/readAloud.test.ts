import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {ref, effectScope} from 'vue'
import {markSpeechSession, voiceControlActive} from '@/composables/navigation/microphone'
import {readAloud, readingOwner, speechChunks, stopReading} from './readAloud'
import {readVoicePreferences} from './preferences'

const account = vi.hoisted(() => ({epoch: 0, onChange: undefined as (() => void) | undefined}))
vi.mock('@/helpers/auth', () => ({
	getToken: () => 'test',
	getTokenIdentity: () => ({type: 1, id: 8}),
	getTokenSessionID: () => 'example',
	getAuthSessionEpoch: () => account.epoch,
	onAuthIdentityChanged: (fn: () => void) => {
		account.onChange = fn
		return () => { account.onChange = undefined }
	},
}))
const android = vi.hoisted(() => ({
	active: false,
	request: vi.fn(),
}))
vi.mock('@/helpers/nativeAndroid', () => ({
	isNativeAndroid: () => android.active,
	requestNativeAndroid: android.request,
	getNativeAndroidClientInfo: async () => ({capabilities: {speechPlayback: true}}),
}))

describe('device preferences and narration', () => {
	it('is silent by default and treats corrupt preferences as unset', () => {
		for (const source of ['', 'null', '[]', '{"assistant":"1","announce":"true","readReplies":1,"autoStart":1,"preferredSpeech":5}']) {
			expect(readVoicePreferences(source)).toMatchObject({
				autoStart: false,
				reviewFirst: false,
				announce: false,
				readReplies: false,
				assistant: false,
				preferredSpeech: '',
				mode: 'single',
				siteEngine: 'balanced',
				pause: 'adaptive',
			})
		}
		expect(readVoicePreferences(JSON.stringify({
			mode: 'hold',
			pause: 0,
			profileID: 'x'.repeat(81),
			siteEngine: 'something',
		}))).toMatchObject({
			mode: 'single',
			pause: 'adaptive',
			profileID: '',
			siteEngine: 'balanced',
		})
	})

	it('upgrades the default and remembers explicit pause choices without enabling the microphone', () => {
		expect(readVoicePreferences('{"pause":0.8}').pause).toBe('adaptive')
		for (const pause of [.5, .8, 1.2]) {
			expect(readVoicePreferences(JSON.stringify({pause, fixedPause: true}))).toMatchObject({pause, autoStart: false})
		}
	})

	it('reads the visible prose and skips code, markup, images and link targets', () => {
		const parts = [
			'# 安排',
			'点击[这篇笔记](https://example.test/a_(b))。',
			'````go',
			'secret()',
			'```',
			'hidden',
			'````',
			'![图](data:image/webp;base64,abc)',
			'<b>Review</b> [schedule](/calendar)',
			'Tomorrow.',
			'Next week',
		]
		expect(speechChunks(parts.join('\n'))).toEqual(['安排。 点击这篇笔记。 Review schedule. Tomorrow. Next week'])
		expect(speechChunks('~~~\nexample\n~~~\nhttps://example.test')).toEqual([])
	})

	it('bounds every native utterance, preserving digits and unicode pairs', () => {
		const sentence = '明天 14:50 见。🪐'.repeat(80)
		const chunks = speechChunks(sentence)
		expect(chunks.length).toBeGreaterThan(5)
		expect(chunks.every(part => part.length < 200 && !/[\uD800-\uDBFF]$/u.test(part))).toBe(true)
		expect(chunks.join('').replace(/\s/gu, '')).toEqual(sentence.replace(/\s/gu, ''))
	})
})

class Utterance {
	voice?: SpeechSynthesisVoice
	onend?: () => void
	constructor(public text: string) {}
}
const speaking = vi.fn<(utterance: Utterance) => void>()
const cancel = vi.fn()
const local = {localService: true, lang: 'zh-CN'}
const remote = {localService: false, lang: 'zh-CN', default: true}
let voices = [remote, local]

describe('device voice policy', () => {
	beforeEach(() => {
		voices = [remote, local]
		vi.stubGlobal('SpeechSynthesisUtterance', Utterance)
		vi.stubGlobal('speechSynthesis', {
			speak: speaking,
			getVoices: () => voices,
			cancel,
		})
	})
	afterEach(() => {
		stopReading()
		android.active = false
		voiceControlActive.value = false
		vi.unstubAllGlobals()
		vi.resetAllMocks()
	})

	it('uses the active session for Android and cancels the rest of the answer after losing focus', async () => {
		android.active = true
		android.request.mockRejectedValueOnce(new Error('cancelled'))
		const result = await readAloud('打断后不应继续。'.repeat(100), Symbol(), 'zh-CN')
		expect(result).toBe('stopped')
		expect(android.request).toHaveBeenCalledOnce()
		expect(android.request).toHaveBeenCalledWith('speak', {
			language: 'zh-CN',
			sid: 'example',
			text: expect.any(String),
		}, 90000)
		expect(speaking).not.toHaveBeenCalled()
		expect(readingOwner.value).toBeUndefined()
	})

	it('stops Android playback on an account change while the native promise is still pending', async () => {
		android.active = true
		let resolve!: () => void
		android.request.mockImplementationOnce(() => new Promise<void>(done => { resolve = done }))
			.mockResolvedValue(undefined)
		const result = readAloud('仅在当前账户朗读。'.repeat(60), Symbol(), 'zh-CN')
		await vi.waitFor(() => expect(android.request).toHaveBeenCalledOnce())
		account.epoch++
		account.onChange?.()
		expect(android.request).toHaveBeenLastCalledWith('stopSpeech', {sid: 'example'})
		resolve()
		expect(await result).toBe('stopped')
		expect(android.request).toHaveBeenCalledTimes(2)
	})

	it('requires the selected device to have an offline voice', async () => {
		const owner = Symbol()
		voices = [remote]
		expect(await readAloud('测试', owner, 'zh-CN')).toBe('unavailable')
		expect(speaking).not.toHaveBeenCalled()
		voices.push(local)
		speaking.mockImplementation(utterance => utterance.onend?.())
		expect(await readAloud('测试', owner, 'zh-CN')).toBe('done')
		expect(speaking.mock.calls[0][0].voice).toBe(local)
		expect(readingOwner.value).toBeUndefined()
	})

	it('a new microphone session cancels the current clip and all future chunks', async () => {
		const scope = effectScope()
		const recording = ref(false)
		scope.run(() => markSpeechSession(recording))
		try {
			const playback = readAloud('不要读完整篇。'.repeat(100), Symbol(), 'zh-CN')
			await vi.waitFor(() => expect(speaking).toHaveBeenCalledTimes(1))
			recording.value = true
			expect(await playback).toBe('stopped')
			expect(cancel).toHaveBeenCalledOnce()
			expect(await readAloud('不插话', Symbol(), 'zh-CN')).toBe('stopped')
			expect(speaking).toHaveBeenCalledTimes(1)
		} finally {
			scope.stop()
		}
	})

	it('does not continue on a different account or during a control gesture', async () => {
		voiceControlActive.value = true
		expect(await readAloud('测试', Symbol(), 'zh-CN')).toBe('stopped')
		voiceControlActive.value = false
		const owner = Symbol()
		const playback = readAloud('一个回答', owner, 'zh-CN')
		await vi.waitFor(() => expect(speaking).toHaveBeenCalledOnce())
		stopReading(Symbol())
		expect(readingOwner.value).toBe(owner)
		account.epoch++
		account.onChange?.()
		expect(await playback).toBe('stopped')
		expect(cancel).toHaveBeenCalledOnce()
		expect(readingOwner.value).toBeUndefined()
	})
})
