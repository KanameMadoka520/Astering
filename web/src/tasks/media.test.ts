import { QueryClient } from '@tanstack/svelte-query'
import { taskAttachmentsPreview } from '@sdk/sdk.gen'
import { afterEach, expect, it, vi } from 'vitest'
import type { Session } from '../core/session'
import { mountBody, type PreparedBody } from './media'

vi.mock('@sdk/sdk.gen', () => ({ taskAttachmentsPreview: vi.fn() }))
vi.mock('../core/session', () => ({ Failure: class extends Error {} }))

afterEach(() => {
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
})

function fixture() {
	const signal = new AbortController()
	const cache = new QueryClient()
	let current: Placeholder[] = []
	const element = {
		replaceChildren: (root?: { nodes: Placeholder[] }) => (current = root?.nodes ?? []),
	}
	const mounted = mountBody(
		element as unknown as HTMLElement,
		{ signal: signal.signal, cache, site: { epoch: 0 } } as Session,
		14,
		'en',
	)
	return { signal, cache, mounted, current: () => current }
}

type TestImage = { src?: string; alt?: string; title?: string }
type Placeholder = {
	dataset: { attachment: string; alt: string }
	title: string
	image?: TestImage
	replaceChildren: (image: TestImage) => void
	replaceWith: (node: Placeholder) => void
}

function prepared(alts: string[], created: string): PreparedBody {
	return {
		render() {
			const nodes: Placeholder[] = alts.map((alt, index) => {
				const node: Placeholder = {
					dataset: { attachment: '9', alt },
					title: 'caption',
					replaceChildren: (image) => (node.image = image),
					replaceWith: (previous) => (nodes[index] = previous),
				}
				return node
			})
			const querySelectorAll = (selector: string) => (selector === 'span[data-attachment]' ? [...nodes] : [])
			return { nodes, querySelectorAll } as unknown as DocumentFragment
		},
		protectedBody: false,
		images: new Map([[9, { id: 9, file: { id: 81, created } }]]),
	}
}

it('retains the rendered occurrences on a text update and releases removed or changed images', async () => {
	vi.stubGlobal('document', { createElement: () => ({}) })
	vi.stubGlobal('window', { clearTimeout })
	const read = vi.mocked(taskAttachmentsPreview)
	read.mockResolvedValue({ data: new Blob(['fixture'], { type: 'image/png' }) } as Awaited<
		ReturnType<typeof taskAttachmentsPreview>
	>)
	const revoke = vi.spyOn(URL, 'revokeObjectURL')
	const { signal, cache, mounted, current } = fixture()
	try {
		mounted.render('Original', prepared(['first', 'second', 'second'], '1'))
		const [first, second, repeated] = current()
		await vi.waitFor(() => expect(repeated?.image?.src).toMatch(/^blob:/))
		expect(read).toHaveBeenCalledOnce()
		const original = first?.image
		expect(second?.image?.alt).toBe('second')
		expect(second?.image?.title).toBe('caption')

		mounted.render('Edited text', prepared(['second', 'first'], '1'))
		expect(current()[0]).toBe(second)
		expect(current()[1]?.image).toBe(original)
		expect(read).toHaveBeenCalledOnce()
		expect(revoke).toHaveBeenCalledExactlyOnceWith(repeated?.image?.src)

		mounted.render('New source file', prepared(['first'], '2'))
		expect(revoke).toHaveBeenCalledTimes(3)
		await vi.waitFor(() => expect(current()[0]?.image?.src).toMatch(/^blob:/))
		expect(current()[0]?.image).not.toBe(original)
		expect(read).toHaveBeenCalledTimes(2)

		signal.abort()
		expect(revoke).toHaveBeenCalledTimes(4)
		expect(current()).toEqual([])
	} finally {
		mounted.release()
		cache.clear()
	}
})
