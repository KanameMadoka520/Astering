import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '../core/session'
import { dictationSource, preferences, persist, restoreChoice, profileKey, key, pinnedProvider } from './preferences'
import { parseCommand, unclearOpening } from './language/parse'

const map = new Map<string, string>()
const account = (id = 41) => ({ user: { id }, signal: new AbortController().signal }) as Session
const field = JSON.stringify(['voice-control', 'https://fixture.invalid/api/v2', 41])
const clear = { engine: 'clear', name: 'Site', id: '', stream: true, rate: 16000 } as const
const another = { name: 'other preset', id: 'other', stream: true, rate: 24000 } as const
const profile = { id: 'fast', connection_id: 'connected', model: 'test-model' }
describe('chat dictation source', () => {
	const site = { ...clear, engine: 'balanced' } as const
	const shared = { ...another, id: 'shared-one' }
	const changed = { ...another, id: 'shared-two' }
	const list = [site, shared, changed]

	it('follows an authorized account default while keeping a manual source for this login', () => {
		const session = account()
		const pref = preferences(session, true)
		pref.source = dictationSource(pref, list, shared.id)
		expect(pref.source).toBe(key(shared))
		expect(dictationSource(pref, list, changed.id)).toBe(key(changed))
		pref.dictationOverride = true
		expect(dictationSource(pref, list, changed.id)).toBe(key(shared))
		expect(preferences(session, false).source).toBeUndefined()
		expect(dictationSource(preferences(account(), true), list, changed.id)).toBe(key(changed))
	})

	it('does not silently switch to another provider when a default is cleared or revoked', () => {
		const pref = preferences(account(), true)
		expect(dictationSource(pref, list)).toBe(key(site))
		pref.source = key(shared)
		expect(dictationSource(pref, list)).toBe('')
		expect(dictationSource(pref, [site, changed])).toBe(key(shared))
		pref.source = ''
		pref.dictationOverride = true
		expect(dictationSource(pref, list, changed.id)).toBe('')
	})

	it('distinguishes a new target for the same id and model from a renamed connection', () => {
		const ready = { ...shared, version: 'before', model: 'unchanged-model' }
		const renamed = { ...ready, name: 'New caption' }
		const retargeted = { ...ready, version: 'after' }
		const pref = preferences(account(), true)
		pref.source = key(ready)
		pref.dictationOverride = true
		expect(key(renamed)).toBe(key(ready))
		expect(key(retargeted)).not.toBe(key(ready))
		expect(dictationSource(pref, [retargeted], ready.id)).toBe(key(ready))
	})
})
describe('voice command device settings', () => {
	beforeEach(() => {
		map.clear()
		vi.stubGlobal('localStorage', {
			getItem: (k: string) => map.get(k) ?? null,
			setItem: (k: string, v: string) => map.set(k, v),
		})
		vi.stubGlobal('location', { origin: 'https://fixture.invalid' })
	})
	afterEach(() => {
		vi.unstubAllGlobals()
	})
	it('reads .81 review and fixed pause without routing dictation through commands', () => {
		map.set(
			field,
			JSON.stringify({
				mode: 'continuous',
				pause: 0.8,
				reviewFirst: true,
				readReplies: true,
				siteEngine: 'clear',
				autoStart: true,
			}),
		)
		const s = account()
		const p = preferences(s, false)
		expect(p).toMatchObject({ delay: 'adaptive', review: true, auto: true, mode: 'continuous' })
		expect(restoreChoice(s, [clear], []).source).toBe(key(clear))
		expect(preferences(s, true)).toMatchObject({
			delay: 'adaptive',
			review: false,
			auto: false,
			mode: 'once',
		})
		p.delay = 0.8
		p.profile = profileKey(profile)
		persist(s, p, clear, profile)
		expect(JSON.parse(map.get(field)!)).toMatchObject({ readReplies: true, fixedPause: true })
		expect(map.get(field)).not.toContain('test-model')
		expect(preferences(account(), false).delay).toBe(0.8)
		expect(preferences(account(51), false).review).toBe(false)
	})
	it('only waits for the personal directory when a remote choice needs revalidation', () => {
		map.set(field, JSON.stringify({ siteEngine: 'balanced', speechID: 'previous' }))
		expect(pinnedProvider(account())).toBe(false)
		map.set(field, JSON.stringify({ preferredSpeech: 'unknown-previous-choice' }))
		expect(pinnedProvider(account())).toBe(true)
		map.set(field, JSON.stringify({ assistant: true, profileID: '', profileConnection: 'saved' }))
		const s = account()
		expect(pinnedProvider(s)).toBe(true)
		expect(pinnedProvider(account(42))).toBe(false)
		const active = preferences(s, false)
		active.profile = ''
		active.source = key(clear)
		expect(pinnedProvider(s)).toBe(false)
		active.source = key(another)
		expect(pinnedProvider(s)).toBe(true)
		active.source = 'missing'
		expect(pinnedProvider(s)).toBe(true)
	})
	it('keeps stale grant selections unavailable without falling back locally', () => {
		map.set(
			field,
			JSON.stringify({
				siteEngine: 'clear',
				preferredSpeech: 'gone',
				speechID: 'gone',
				assistant: true,
				profileID: 'fast',
				profileConnection: 'retired',
			}),
		)
		const s = account()
		expect(restoreChoice(s, [clear, another], [profile])).toEqual({ source: 'missing', profile: 'missing' })
		const p = preferences(s, false)
		p.profile = 'missing'
		persist(s, p)
		expect(JSON.parse(map.get(field)!)).toMatchObject({
			preferredSpeech: 'gone',
			profileConnection: 'retired',
		})
	})
	it('keeps temporary services out of device storage and binds an explicit choice to one account', () => {
		const s = account()
		const p = preferences(s, false)
		const ready = { ...another, version: 'synthetic-selection-version' }
		p.source = key(ready)
		persist(s, p, ready)
		expect(preferences(s, false).source).toBe(key(ready))
		expect(map.get(field)).not.toContain('other')
		expect(restoreChoice(account(), [another], []).source).toBeUndefined()
		p.rememberSpeech = true
		persist(s, p, ready)
		expect(preferences(account(), false).rememberSpeech).toBe(true)
		expect(restoreChoice(account(), [another], []).source).toBe(key(another))
		expect(restoreChoice(account(), [clear], []).source).toBe('missing')
		expect(restoreChoice(account(52), [another], []).source).toBeUndefined()
		expect(preferences(account(), true).rememberSpeech).toBe(false)
		expect(map.get(field)).not.toContain('preset')
		expect(map.get(field)).not.toContain(ready.version)
		p.rememberSpeech = false
		persist(s, p, another)
		expect(pinnedProvider(account())).toBe(false)
		expect(map.get(field)).not.toContain('other')
	})
	it('retains a matching .81 pin until the user chooses the site engine', () => {
		map.set(field, JSON.stringify({ preferredSpeech: another.id, speechID: another.id }))
		const s = account()
		const p = preferences(s, false)
		expect(p.rememberSpeech).toBe(true)
		persist(s, p, another)
		expect(restoreChoice(account(), [another, clear], []).source).toBe(key(another))
		persist(s, p, clear)
		expect(pinnedProvider(account())).toBe(false)
		expect(restoreChoice(account(), [another, clear], []).source).toBe(key(clear))
		expect(map.get(field)).not.toContain('other')
	})
	it('does not activate a microphone or a service from malformed flags', () => {
		for (const v of ['{', '[true]', '{"autoStart":"true","assistant":[],"announce":1}']) {
			map.set(field, v)
			const s = account()
			expect(preferences(s, false)).toMatchObject({ auto: false, narrate: false })
			expect(restoreChoice(s, [], [profile]).profile).toBe('')
		}
	})
})
const today = '2026-03-19'
describe('spoken requests', () => {
	it.each(['停一下星图', '请暂停一下，日历', 'stop listening now', 'Cancel, open drive'])(
		'stops before dispatching %s',
		(t) => {
			expect(parseCommand(t, today)).toEqual({ kind: 'cancel' })
		},
	)
	it.each([
		['切换到另一个项目', 'projects'],
		['我存的文件在哪里', 'drive'],
		['帮我查一下以前记下的东西', 'notes'],
		['我给自己立过哪些规矩', 'principle'],
		['我之前给自己定的那些规矩', 'principle'],
		['翻到实验室项目低看板', 'board'],
	])('retains the page for %s', (t, page) => {
		expect(parseCommand(t, today)).toMatchObject({ kind: 'open', target: { page } })
	})
	it('does not open a title or a list position from ambiguous syllables', () => {
		expect(unclearOpening('这一下笔记。')).toBe(true)
		expect(unclearOpening('打开笔记《这一下》')).toBe(false)
		expect(parseCommand('一二个就好', today)).toEqual({ kind: 'restate' })
		expect(parseCommand('第十二个就好', today)).toEqual({ kind: 'pick', index: 11 })
	})
	it('preserves quotes, discourse context and possible misheard negation', () => {
		expect(parseCommand('打开笔记《停一下星图》', today)).toMatchObject({
			kind: 'open',
			target: { page: 'note', subject: '停一下星图' },
		})
		expect(parseCommand('我上次的历史版本', today)).toEqual({ kind: 'recall', page: 'versions' })
		expect(unclearOpening('部打开日历')).toBe(true)
		expect(unclearOpening('返回到上一页')).toBe(false)
		expect(parseCommand('我又看课堂记录这篇笔记', today)).toMatchObject({
			kind: 'open',
			target: { page: 'note', subject: '课堂记录' },
		})
		expect(parseCommand('打开笔记《我又看课堂记录》', today)).toMatchObject({
			kind: 'open',
			target: { page: 'note', subject: '我又看课堂记录' },
		})
	})
})

describe('ambiguous and negative instructions before routing', () => {
	it.each([
		'Please do not go to projects',
		"You'll not open my notes",
		'Without switching to my drive',
		'Do not show my calendar',
		'我没打算打开日历',
		'现在还不是要看日历的时候',
		'暂时不看日历',
		'我不准备去星图',
		'我也没想打开网盘',
		'我不打算打开星图了',
		'我不需要切到看板',
		'别 切换 到网盘',
		'我没叫你打开笔记',
		'不必返回上页',
		'别急着打开日历',
		'I have no intention of opening the calendar',
		'I was not asking to open notes',
		'No need to open drive',
		'Not now, no calendar',
		'Please refrain from opening my calendar',
	])('will not navigate for %s', (t) => {
		expect(parseCommand(t, today)).toEqual({ kind: 'blocked' })
	})
	it.each(['这是我昨天写的文章', '那篇是我自己的笔记', 'This is my calendar'])(
		'does not navigate on a statement like %s',
		(t) => {
			expect(parseCommand(t, today)).toEqual({ kind: 'restate' })
		},
	)
	it.each(['You now to open my notes', '那中医上午十点的日历', '我天上午九点有安排吗'])(
		'asks for confirmation for %s',
		(t) => {
			expect(unclearOpening(t)).toBe(true)
		},
	)
	it.each(['今天下午三点', '带我去昨天下午四点的安排', '帮我看上午九点', '周三下午五点'])(
		'keeps clear date %s',
		(t) => {
			expect(unclearOpening(t)).toBe(false)
		},
	)
	it('respects titles and task scopes', () => {
		expect(parseCommand('打开笔记《这是我昨天写的文章》', today)).toMatchObject({
			kind: 'open',
			target: { subject: '这是我昨天写的文章' },
		})
		expect(parseCommand('Show my tasks today', today)).toMatchObject({
			kind: 'open',
			target: { page: 'today' },
		})
	})
})
