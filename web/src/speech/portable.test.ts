import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '../core/session'
import { cloudValue, saveCloud } from '../core/cloudPreferences'
import {
	dictationSource,
	key,
	persist,
	preferences,
	profileKey,
	restoreChoice,
	syncVoice,
} from './preferences'
import { profileReference, saveVoice, sourceReference, watchVoice } from './portable'
import { speechReference } from './binding'

const account = (id = 41) => ({ user: { id }, signal: new AbortController().signal }) as Session
const site = { id: '', name: 'Site', rate: 16000, stream: true, engine: 'clear' } as const
const asr = {
	id: 'shared-23',
	name: 'Private label',
	model: 'Synthetic',
	rate: 24000,
	stream: true,
	version: 'a'.repeat(64),
}
const profile = {
	id: 'template',
	name: 'Private profile',
	model: 'Synthetic',
	connection_id: 'shared-21',
	connection_version: 'b'.repeat(64),
}
const other = { ...asr, id: 'shared-24' }
const field = JSON.stringify(['voice-control', 'https://fixture.invalid/api/v2', 41])
const storage = new Map<string, string>()

describe('portable voice preferences', () => {
	beforeEach(() => {
		storage.clear()
		vi.stubGlobal('localStorage', {
			getItem: (key: string) => storage.get(key) ?? null,
			setItem: (key: string, value: string) => storage.set(key, value),
		})
		vi.stubGlobal('location', { origin: 'https://fixture.invalid' })
	})
	afterEach(() => {
		vi.unstubAllGlobals()
	})

	it('migrates only explicit, account-scoped non-disclosure settings', () => {
		storage.set(
			field,
			JSON.stringify({
				mode: 'continuous',
				pause: 0.8,
				fixedPause: true,
				reviewFirst: true,
				announce: true,
				readReplies: true,
				autoStart: true,
				assistant: true,
				profileID: 'template',
				siteEngine: 'clear',
				previewProfile: 'private',
			}),
		)
		const s = account()
		syncVoice(s, false)
		const other = account(42)
		syncVoice(other, false)
		expect(cloudValue(other, 'voice.command')).toBeUndefined()
		expect(cloudValue(s, 'voice.command')).toEqual({
			mode: 'continuous',
			delay: 0.8,
			review: true,
			source: 'site/clear',
		})
	})

	it('isolates command, dictation and device-only switches with the same account', () => {
		const s = account()
		saveCloud(s, 'voice.command', {
			mode: 'continuous',
			source: sourceReference(site),
			delay: 0.5,
			review: true,
			auto: true,
			narrate: true,
			previewProfile: 'malicious',
		})
		saveVoice(s, true, { source: sourceReference(asr), mode: 'manual' })
		syncVoice(s, false)
		syncVoice(s, true)
		expect(preferences(s, false)).toMatchObject({
			mode: 'continuous',
			delay: 0.5,
			review: true,
			auto: false,
			narrate: false,
		})
		expect(preferences(s, false).previewProfile).toBeUndefined()
		expect(restoreChoice(s, [site, asr], []).source).toBe(key(site))
		expect(preferences(s, true).mode).toBe('manual')
		expect(dictationSource(preferences(s, true), [site, asr, other], other.id)).toBe(key(asr))
		const stranger = account(42)
		syncVoice(stranger, false)
		expect(preferences(stranger, false).mode).toBe('once')
		expect(restoreChoice(stranger, [site, asr], []).source).toBeUndefined()
	})

	it('rejects new grants, expired grants and a retargeted id without choosing a fallback', () => {
		const source = sourceReference(asr)
		expect(source).toBe(JSON.stringify([asr.id, asr.version]))
		expect(speechReference(asr.id, undefined)).toBeUndefined()
		for (const replacement of [other, { ...asr, version: 'changed' }, { ...asr, expiresAt: 1 }]) {
			const s = account()
			saveVoice(s, false, { source })
			saveVoice(s, true, { source })
			syncVoice(s, false)
			syncVoice(s, true)
			expect(restoreChoice(s, [site, replacement], []).source).toBe('missing')
			expect(dictationSource(preferences(s, true), [site, replacement], replacement.id)).toBe('missing')
		}
	})

	it('requires device consent for the exact profile, connection and target', () => {
		const reference = profileReference(profile)
		expect(reference).toBe(JSON.stringify([profile.id, profile.connection_id, profile.connection_version]))
		const s = account()
		saveVoice(s, false, { profile: reference })
		syncVoice(s, false)
		expect(restoreChoice(s, [], [profile]).profile).toBe('')
		const pref = preferences(s, false)
		pref.profile = profileKey(profile)
		persist(s, pref, undefined, profile)
		const next = account()
		saveVoice(next, false, { profile: reference })
		syncVoice(next, false)
		expect(restoreChoice(next, [], [profile]).profile).toBe(profileKey(profile))
		const changed = { ...profile, connection_version: 'changed' }
		expect(restoreChoice(next, [], [changed]).profile).toBe('missing')
		pref.previewProfile = pref.profile
		saveVoice(s, false, { profile: profileReference(changed) })
		syncVoice(s, false)
		expect(pref.previewProfile).toBeUndefined()
		expect(restoreChoice(s, [], [changed]).profile).toBe('')
	})

	it('preserves explicit legacy pins when the directory starts reporting versions', () => {
		storage.set(
			field,
			JSON.stringify({
				preferredSpeech: asr.id,
				speechID: asr.id,
				profileID: profile.id,
				profileConnection: profile.connection_id,
				assistant: true,
			}),
		)
		const s = account()
		syncVoice(s, false)
		const expected = { source: key(asr), profile: profileKey(profile) }
		expect(restoreChoice(s, [asr], [profile])).toEqual(expected)
		expect(cloudValue(s, 'voice.command')).toEqual({
			source: sourceReference(asr),
			profile: profileReference(profile),
		})
		syncVoice(s, false)
		expect(restoreChoice(s, [asr], [profile])).toEqual(expected)
		const changed = { ...profile, connection_id: 'another' }
		saveVoice(s, false, { profile: profileReference(changed) })
		syncVoice(s, false)
		expect(restoreChoice(s, [asr], [changed]).profile).toBe('')
	})

	it('does not upload stale or unversioned legacy references', () => {
		storage.set(
			field,
			JSON.stringify({
				preferredSpeech: asr.id,
				speechID: asr.id,
				profileID: profile.id,
				profileConnection: profile.connection_id,
				assistant: true,
			}),
		)
		const s = account()
		syncVoice(s, false)
		restoreChoice(s, [{ ...asr, expiresAt: 1 }], [{ ...profile, connection_version: undefined }])
		expect(cloudValue(s, 'voice.command')).toBeUndefined()
	})

	it('does not extend local hands-free consent to a remote switch to continuous recording', () => {
		storage.set(field, JSON.stringify({ mode: 'single', autoStart: true }))
		const s = account()
		saveVoice(s, false, { mode: 'continuous' })
		syncVoice(s, false)
		expect(preferences(s, false)).toMatchObject({ auto: false, mode: 'continuous' })
	})

	it('preserves a temporary source when only the mode changed elsewhere', () => {
		const s = account()
		saveVoice(s, false, { source: sourceReference(site) })
		syncVoice(s, false)
		const pref = preferences(s, false)
		pref.source = key(asr)
		const dispose = watchVoice(s, false, () => syncVoice(s, false))
		saveVoice(s, false, { mode: 'manual' })
		dispose()
		expect(cloudValue(s, 'voice.command')).toEqual({ source: sourceReference(site), mode: 'manual' })
		expect(pref).toMatchObject({ source: key(asr), mode: 'manual' })
	})
})
