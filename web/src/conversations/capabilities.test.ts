import { expect, it } from 'vitest'
import { reported } from './capabilities'

it('accepts only safe documented model hints', () => {
	expect(
		reported({
			context_window: 500000,
			max_output_tokens: 30000,
			input_types: ['image', 'text'],
			name: 'ignore',
		}),
	).toEqual({ context: 500000, output: 30000, input: 'image' })
	expect(reported({ input_types: ['text'] })).toEqual({ input: 'text' })
	expect(reported({ context_window: 7, max_output_tokens: 1.75, input_types: ['audio'] })).toEqual({
		context: 7,
	})
	expect(reported({ context_window: 2 ** 53, max_output_tokens: 0, input_types: ['image'] })).toBeUndefined()
	expect(reported({ context_window: -10, max_output_tokens: NaN, input_types: null })).toBeUndefined()
	expect(reported()).toBeUndefined()
})
