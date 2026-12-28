import { prefixed } from '../quick/prefixed'

/** Guest quick entry can save a title, without applying labels or other account metadata. */
export function guestTaskTitle(source: string) {
	const input = source.trim()
	const quoted = /^(['"])([\s\S]+)\1$/.exec(input)?.[2].trim()
	if (quoted) return { title: quoted, skippedLabel: false }
	let skippedLabel = false
	const clean = input
		.replace(prefixed, (match, _space, key, double, single, plain) => {
			if (key !== '*') return match
			const label = (double ?? single ?? plain).trim()
			if (plain ? !/^[\p{L}\p{N}\p{M}][\p{L}\p{N}\p{M}_-]*$/u.test(label) : !label || label.includes('*'))
				return match
			skippedLabel = true
			return ''
		})
		.trim()
	return clean ? { title: clean, skippedLabel } : { title: input, skippedLabel: false }
}
