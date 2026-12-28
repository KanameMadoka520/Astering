// Ported from Astering .81 frontend/src/helpers/navigation/clarification.ts.
import { spokenNumber } from './dates'
import { blockedCommand, searchKey, type Target } from './parse'
import type { Choice, Resolution } from './resolve'

type Answer = { kind: 'pick'; index: number } | { kind: 'clarify' } | { kind: 'subset'; choices: Choice[] }

// Resolve only replies to the visible question. The assistant does not
// need the titles or IDs of the candidates, even when it asked the question.
export function answerSelection(input: string, offered?: Resolution, byTitle = false): Answer | undefined {
	if (!offered?.choices.length || blockedCommand(input)) return
	const { choices } = offered
	const ask = { kind: 'clarify' } as const
	const text = input.normalize('NFKC').trim().toLowerCase()
	const question = /(?:吗|么|\?)[.。!?]*$/u.test(text)
	const words = text
		.replace(/[.。!?]+$/u, '')
		.replace(/(?:吗|么)$/u, '')
		.replace(/^(?:请|帮我|就|我要|要|选择?|打开|看看|我想要?|please |choose |pick |the )+/u, '')
		.replace(/(?:吧|就行|就好)$/u, '')
		.trim()
	const fromEnd = words.match(
		/^(?:最后一?([个条项篇])|倒数第([一二两三四五六七八九十\d]+)[个条项篇]|(second[ -]to[ -])?last(?: one)?)$/u,
	)
	const simple = words.match(
		/^(?:(?:不是|不选)第[一二两三四五六七八九十\d]+[个条项篇],?\s*(?:是|选)?)?第([一二两三四五六七八九十\d]+)[个条项篇]$/u,
	)
	if (fromEnd || simple) {
		if (question || (fromEnd && offered.prompt === 'more')) return ask
		const nth = fromEnd?.[2] ? spokenNumber(fromEnd[2]) : fromEnd?.[3] ? 2 : 1
		const index = simple ? spokenNumber(simple[1]) - 1 : choices.length - nth
		return choices[index] ? { kind: 'pick', index } : ask
	}
	if (/^第.{1,6}(?:还是|或者|或|和)第/u.test(words)) return ask
	// A repeated title answers the visible question. Don't guess when a
	// second result has the same normalized name or more pages may match.
	if (byTitle) {
		const key = searchKey(text)
		const matches = key ? choices.filter((item) => item.label && searchKey(item.label) === key) : []
		if (matches.length) {
			if (question || offered.prompt === 'more') return ask
			if (matches.length === 1) return { kind: 'pick', index: choices.indexOf(matches[0]) }
			return { kind: 'subset', choices: matches }
		}
	}
	const name =
		words.match(
			/^(?:(?:名字|标题|名称)(?:里|中)?)?(?:包含|带有?|有|含有?)\s*(.*?)\s*的(?:那一?[篇个条项])?$/u,
		)?.[1] ?? words.match(/^one (?:with|containing) (.+)$/u)?.[1]
	if (!name) return
	const key = searchKey(name)
	if (question || key.length < 2 || offered.prompt === 'more') return ask
	const matches = choices.filter((item) => item.label && searchKey(item.label).includes(key))
	if (matches.length === 1) return { kind: 'pick', index: choices.indexOf(matches[0]) }
	if (matches.length === 0 || matches.length === choices.length) return ask
	return { kind: 'subset', choices: matches }
}

// A second interpretation can discard speech fillers but cannot replace
// a named resource with a different area or broaden a scoped task query.
export function fitsRequest(answer: Target, request: Target) {
	if (answer.page !== request.page) return false
	if (request.current && !answer.current) return false
	if (request.inProject && searchKey(answer.inProject ?? '') !== searchKey(request.inProject)) return false
	if (request.lookup || request.focus) return false
	if (!request.subject) return true
	const requested = searchKey(request.subject)
	const replied = searchKey(answer.subject ?? '')
	if (requested === replied) return true
	return (
		replied.length >= 2 &&
		requested.includes(replied) &&
		!/[\p{N}零〇一二两三四五六七八九十]/u.test(requested)
	)
}
