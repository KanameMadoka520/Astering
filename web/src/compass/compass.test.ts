import { describe, it, expect, vi, afterEach } from 'vitest'
import type { Session } from '../core/session'
import { route, library, empty, parse, filters, normalizeSpace, normalizeEntry, can, envelope } from './model'
import {
	clearDeviceDrafts,
	compassReadingPrefsKey,
	countDeviceDrafts,
	identity,
	draftLease,
	lastCompassSpaceKey,
	localCompassKey,
	readLastCompassSpace,
	rememberCompassSpace,
} from './storage'
import {
	compassDraftKey,
	emptyCompassDraftFields,
	saveCompassDraft,
	loadCompassDraft,
	changedCompassDraftFields,
} from './drafts'
import { compassImageAttributes, compassImageIds, isCompassImageType, clipCompassImageText } from './images'
import { createStoredZip } from './zipStore'
import { previous, keepPosition } from './positions'
afterEach(() => vi.unstubAllGlobals())
function owner(id: number) {
	const life = new AbortController()
	return { life, session: { user: { id }, signal: life.signal } as Session }
}
function device() {
	const index = new Map<string, string>()
	vi.stubGlobal('localStorage', {
		get length() {
			return index.size
		},
		setItem: (k: string, v: string) => index.set(k, v),
		getItem: (k: string) => index.get(k) ?? null,
		key: (i: number) => [...index.keys()][i],
		removeItem: (k: string) => index.delete(k),
	})
	vi.stubGlobal('location', { origin: 'https://synthetic.example.test' })
}
describe('Compass routing', () => {
	it('round-trips an anchored filtered library and strips unsupported states', () => {
		const state = {
			...empty,
			kind: 'vision' as const,
			q: '观察 / 记录',
			tag: '1 + 2',
			pinned: true,
			language: '',
			page: 4,
		}
		const url = new URL(library(17, state, true), 'https://synthetic.example.test')
		const result = parse(url.searchParams)
		expect(result).toEqual({ ...empty, kind: 'vision', q: state.q, tag: state.tag, pinned: true, page: 4 })
		expect(url.hash).toEqual('#compass-library')
		expect(filters(result)).toMatchObject({ kind: 'vision', pinned: 'true', page: 4 })
		expect(parse(new URLSearchParams('state=trash&kind=bad&pinned=0&page=-6&sort=x'))).toEqual(empty)
	})
	it('accepts known read, history and write routes and rejects unsafe ids', () => {
		expect(route('/compass/entries/8/history')).toEqual({ id: 8, entry: 8, screen: 'history' })
		expect(route('/compass/spaces/54/write')).toMatchObject({ screen: 'write', space: 54 })
		for (const path of [
			'/compass/spaces/-1',
			'/compass/entries/0',
			'/compass/entries/9007199254740993',
			'/compass/spaces/1/edit',
			'/compass/entries/1/write',
			'/compass/new/1',
			'/projects',
		])
			expect(route(path).screen).toBe('missing')
	})
	it('limits scroll memory to an authenticated session and flushes on abort', () => {
		const { session, life } = owner(5)
		keepPosition(session, 2, '/compass/spaces/2', 90)
		expect(previous(session, 2)?.position).toBe(90)
		expect(previous(owner(5).session, 2)).toBeUndefined()
		life.abort()
		expect(previous(session, 2)).toBeUndefined()
	})
})
describe('Revision and draft boundaries', () => {
	it('requires valid scope, revision, state and exact permission', () => {
		const source = {
			id: 37,
			space_id: 5,
			revision: 7,
			title: '远行',
			state: 'archived' as const,
			kind: 'memory' as const,
			theme: 'inherit' as const,
			pinned: true,
		}
		expect(() => normalizeEntry(source, 37, 8)).toThrow()
		expect(() => normalizeEntry({ ...source, revision: 0 })).toThrow()
		expect(() => normalizeSpace({ id: 5, title: 'A', theme: 'aurora', revision: 6 }, 37)).toThrow()
		expect(can(3)).toEqual({ manage: false, write: false })
		expect(can(1)).toEqual({ manage: false, write: true })
		expect(envelope(normalizeEntry(source, 37, 5), { title: '新的篇章' })).toMatchObject({
			revision: 7,
			pinned: true,
			state: 'archived',
			title: '新的篇章',
		})
	})
	it('can recover old keys only for this account, server, space and entry', () => {
		device()
		const { session } = owner(7)
		const legacy = compassDraftKey(encodeURIComponent(location.origin + '/api/v2') + ':7', 3, 8)
		const key = compassDraftKey(identity(session), 3, 8)
		saveCompassDraft(legacy, {
			v: 1,
			spaceId: 3,
			entryId: 8,
			baseRevision: 1,
			savedAt: 'now',
			fields: emptyCompassDraftFields('memory'),
		})
		expect(localCompassKey(session, key)).toBe(legacy)
		expect(loadCompassDraft(legacy, 3, 8)?.fields.kind).toBe('memory')
		expect(loadCompassDraft(legacy, 3, 9)).toBeNull()
		expect(loadCompassDraft(legacy, 5, 8)).toBeNull()
		expect(countDeviceDrafts(8)).toBe(0)
	})
	it('keeps an author-only draft distinct from a whole-space draft', () => {
		device()
		const key = compassDraftKey(identity(owner(7).session), 3, 0)
		const draft = {
			v: 1 as const,
			spaceId: 3,
			entryId: 0,
			baseRevision: 0,
			savedAt: 'now',
			fields: emptyCompassDraftFields(),
		}
		for (const audience of [null, { member_ids: [], team_ids: [] }]) {
			saveCompassDraft(key, { ...draft, audience })
			expect(loadCompassDraft(key, 3, 0)?.audience).toEqual(audience)
		}
		saveCompassDraft(key, draft)
		expect(loadCompassDraft(key, 3, 0)?.audience).toBeUndefined()
	})
	it('reads earlier same-origin space and reading settings without adopting another account or server', () => {
		device()
		const { session } = owner(7)
		const local = identity(session)
		const earlier = encodeURIComponent(location.origin + '/api/v2') + ':7'
		const localReading = compassReadingPrefsKey(local)
		const earlierReading = compassReadingPrefsKey(earlier)
		localStorage.setItem(
			lastCompassSpaceKey(encodeURIComponent('https://other.example.test/api/v2') + ':7'),
			'18',
		)
		localStorage.setItem(lastCompassSpaceKey(encodeURIComponent(location.origin + '/api/v2') + ':8'), '19')
		expect(readLastCompassSpace(session)).toBe(0)
		localStorage.setItem(lastCompassSpaceKey(earlier), '21')
		localStorage.setItem(earlierReading, '{"font":"sans","size":"large"}')
		expect(readLastCompassSpace(session)).toBe(21)
		expect(localCompassKey(session, localReading)).toBe(earlierReading)
		rememberCompassSpace(local, 27)
		localStorage.setItem(localReading, '{"font":"serif","size":"small"}')
		expect(readLastCompassSpace(session)).toBe(27)
		expect(localCompassKey(session, localReading)).toBe(localReading)
	})
	it('expires editors after explicit clear or logout and leaves other accounts untouched', () => {
		device()
		const { session } = owner(8),
			another = owner(18)
		const current = draftLease(session),
			other = draftLease(another.session)
		localStorage.setItem(compassDraftKey(identity(session), 2, 0), '{}')
		localStorage.setItem(compassDraftKey(identity(another.session), 2, 0), '{}')
		expect(countDeviceDrafts(8)).toBe(1)
		clearDeviceDrafts(8)
		expect(current()).toBe(false)
		expect(other()).toBe(true)
		expect(countDeviceDrafts(8)).toBe(0)
		expect(countDeviceDrafts(18)).toBe(1)
		another.life.abort()
		expect(other()).toBe(false)
	})
	it('normalizes empty editor output but retains image-only content', () => {
		const sample = emptyCompassDraftFields()
		expect(changedCompassDraftFields(sample, { ...sample, content: '<p><br></p>' })).toEqual([])
		expect(changedCompassDraftFields(sample, { ...sample, content: '<img data-compass-image="2">' })).toEqual(
			['content'],
		)
	})
})
describe('Media and archives', () => {
	it('accepts only canonical raster references', () => {
		expect(isCompassImageType('image/webp; name=test')).toBe(true)
		expect(isCompassImageType('image/svg+xml')).toBe(false)
		expect(
			compassImageIds(
				'<img data-compass-image="2"><img data-compass-image="3"><img data-compass-image="2"><img data-compass-image="9007199254740999">',
			),
		).toEqual([2, 3])
		expect(compassImageAttributes({ fileId: 5, alt: '  图   一 ', width: 400 })).toEqual({
			'data-compass-image': '5',
			alt: '图 一',
		})
		expect(Array.from(clipCompassImageText('⭐'.repeat(700)))).toHaveLength(500)
	})
	it('stores UTF-8 filenames and rejects parent and absolute archive paths', async () => {
		const data = new TextEncoder().encode('星图')
		for (const name of ['/a', '../bad', 'bar/../bad', 'bar\\..\\bad', 'a//b', 'C:/bad'])
			expect(() => createStoredZip([{ name, data }])).toThrow()
		const blob = createStoredZip([{ name: '阅读.md', data }])
		expect(await blob.text()).toContain('阅读.md')
	})
})
