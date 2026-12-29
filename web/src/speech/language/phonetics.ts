// Ported from Astering .81 frontend/src/helpers/navigation/phonetics.ts.
import { searchKey } from './parse'

// A name with a number (grades, rooms, cohorts, editions) must not be
// matched by sound. Never depend on a third-party service for these titles.
export function phoneticKey(name: string) {
	const key = searchKey(name)
	if (
		key.length < 2 ||
		key.length > 32 ||
		!/^[\p{Script=Han}a-z]+$/u.test(key) ||
		!/[\p{Script=Han}]/u.test(key) ||
		/[零〇一二两三四五六七八九十百千万亿]/u.test(key)
	)
		return
	return key
}

// A mid-word pause can make both recognizers repeat part of a Mandarin
// title. Try dropping one adjacent repeated phrase, without changing any
// original text. Require a full-title hit and an explicit choice.
export function repetitionRepairs(name: string) {
	const key = phoneticKey(name)
	const repairs = new Set<string>()
	if (!key || key.length < 6) return repairs
	const chars = [...key]
	for (let length = 2; length <= 4 && chars.length - length >= 4; length++) {
		for (let i = 0; i + 2 * length <= chars.length; i++) {
			const part = chars.slice(i, i + length).join('')
			if (/^[\p{Script=Han}]+$/u.test(part) && part === chars.slice(i + length, i + length * 2).join('')) {
				repairs.add([...chars.slice(0, i), ...chars.slice(i + length)].join(''))
			}
		}
	}
	return repairs
}

// Load the dictionary only when there are plausible matches.
// Keep syllable boundaries (西安 != 先), require the same Latin fragments,
// and only ever surface hits for explicit confirmation.
export async function homophones<T extends { title: string }>(items: T[], name: string, required = false) {
	const needle = phoneticKey(name)
	if (!needle) return []
	const candidates: [T, string][] = []
	for (const item of items) {
		const key = phoneticKey(item.title)
		if (key && key.length === needle.length) candidates.push([item, key])
		if (candidates.length === 600) break
	}
	if (!candidates.length) return []
	const dictionary = await import('pinyin-pro').catch((error: unknown) => {
		if (required) throw error
	})
	if (!dictionary) return []
	const read = (word: string) =>
		dictionary
			.pinyin(word, {
				toneType: 'none',
				type: 'array',
				nonZh: 'consecutive',
			})
			.join('|')
	const desired = read(needle)
	const matches: T[] = []
	let started = performance.now()
	for (const [item, key] of candidates) {
		if (read(key) === desired) matches.push(item)
		if (matches.length > 12) break
		if (performance.now() - started > 8) {
			await new Promise((resolve) => setTimeout(resolve, 0))
			started = performance.now()
		}
	}
	return matches
}
