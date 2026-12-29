import { resolve, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { viewSourceId } from '../../worker/build'

const source = resolve('checkout', 'src', 'astering', 'web', 'src')

describe('lazy component registry IDs', () => {
	it('uses the Vite source root even when the checkout has a src ancestor', () => {
		const moduleId = resolve(source, 'conversations', 'Conversations.svelte')
		expect(viewSourceId(source, moduleId)).toBe('conversations/Conversations')
		expect(viewSourceId(source, moduleId.replaceAll(sep, '/'))).toBe('conversations/Conversations')
	})

	it('excludes anything outside the source root and non-component module IDs', () => {
		for (const moduleId of [
			resolve(source, '../src-extra/conversations/Conversations.svelte'),
			resolve(source, '../external/src/conversations/Conversations.svelte'),
			resolve(source, 'conversations/Conversations.ts'),
			resolve(source, 'conversations/Conversations.svelte') + '?query',
			'virtual:conversations/Conversations.svelte',
			'src/conversations/Conversations.svelte',
			null,
		]) {
			expect(viewSourceId(source, moduleId)).toBeUndefined()
		}
	})
})
