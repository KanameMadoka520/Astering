import { describe, it, expect } from 'vitest'
import { invitation } from './invitation'
const route = (path: string, guest = false) => invitation(new URL(path, 'https://example.test/'), guest)
describe('guest navigation', () => {
	it('recognizes both old and new entry points', () => {
		expect(route('/share/Abc_9/auth?view=7')).toEqual(route('/?view=7#share-auth-token=Abc_9'))
		expect(route('/projects/8/5?task=4#share-auth-token=A')).toEqual({
			share: 'A',
			project: 8,
			view: 5,
			task: 4,
		})
		expect(route('/tasks/8#share-auth-token=Abc')?.task).toBe(8)
	})
	it('never falls back to the signed-in user for broken or ambiguous invitations', () => {
		for (const url of [
			'/share/x/auth#share-auth-token=y',
			'/#share-auth-token=',
			'/#share-auth-token=..',
			'/#share-auth-token=bad%2fpath',
			'/share/open',
		])
			expect(route(url, true)?.share).toBe('')
		expect(route('/projects/1/1', true)?.share).toBe('')
		expect(route('/projects/1/1')).toBeUndefined()
		expect(route('/compass/spaces/1#compass-library')).toBeUndefined()
	})
})
