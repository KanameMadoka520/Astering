// Ported from Astering .81 frontend/src/helpers/navigation/noteCommand.ts.
import { spokenNumber } from './dates'

export type NoteSection = 'preview' | 'article' | 'transcript'

// These words mean a panel of the open note only. Never start, stop,
// request microphone access or alter a draft when switching panels.
export function noteSection(text: string): NoteSection | undefined {
	if (
		/^(?:预览(?:这篇)?(?:正文|文章|笔记)?|(?:正文|文章|笔记)预览|阅读模式|预览模式|preview(?: (?:the )?note)?|reading mode)$/u.test(
			text,
		)
	)
		return 'preview'
	if (/^(?:正文|笔记正文|文章正文|退出预览|返回正文|article|note body|exit preview)$/u.test(text))
		return 'article'
	if (
		/^(?:(?:这篇笔记的|笔记|录音|语音|原始)?转录(?:记录|文本)?|录音记录|(?:recording |note )?transcript)$/u.test(
			text,
		)
	)
		return 'transcript'
}

// A note inside the notebook is one destination. Only collapse this narrow
// grammar: "open notes and then open drive" is still a blocked chain.
export function singleNoteRequest(phrase: string) {
	const chain =
		/^(?:(?:请|帮我|我想|先|麻烦|给我|带我)\s*)*(?:打开|翻到|去|进入|进去|切到)(?:我的)?笔记(?:本|列表|页面|里(?:面)?)?[,，]?\s*(?:(?:并且|然后|再|接着)\s*)?(?:打开|翻到|查看|找到|找出|点开|读一下)(.+)$/u.exec(
			phrase,
		)
	const english =
		/^(?:please )?(?:open|go to) (?:my )?notes,?\s+(?:and |then |and then )?(?:open|find|show) (.+)$/iu.exec(
			phrase,
		)
	const leaf = (chain?.[1] ?? english?.[1])?.trim()
	if (
		!leaf ||
		!/(?:篇|[《“「"]|名为|叫|文章|笔记|第.{1,5}[页条个]|\b(?:note|article|page|named|called)\b)/iu.test(leaf)
	)
		return phrase
	if (/(?:然后|并且|[,，]|另外|再打开|同时|\b(?:and|then|also)\b)/iu.test(leaf)) return phrase
	return chain ? '笔记里的' + leaf : 'note ' + leaf.replace(/^(?:the )?note /iu, '')
}

export type NoteCommand =
	| { kind: 'notePage'; page: number }
	| { kind: 'noteIndex'; position: number }
	| { kind: 'noteStep'; unit: 'page' | 'note'; direction: 1 | -1 }

export function notePosition(raw: string, inside: boolean): NoteCommand | undefined {
	if (!inside && !/笔记|文章|\b(?:notes?|article)\b/iu.test(raw)) return
	const phrase = raw
		.replace(/^(?:接着|继续)?(?:读一下|阅读|读|翻到|点开)/u, '')
		.replace(/^(?:笔记(?:本|列表)?(?:里(?:面)?|当?中|下(?:面)?)?的?|(?:the )?notes? )/iu, '')
	// "Next note" is a relative move. Stripping the noun first turns it into
	// a search for a document literally named Next. Quoted titles stay intact.
	const position = phrase.replace(/(?:的?笔记|文章|(?: in)? (?:my )?notes?)$/iu, '')
	const ordinal = /^第([零〇一二两三四五六七八九十\d]+)(篇|页|条|个)$/u.exec(position)
	const english =
		/^(?:the )?(?:note |page )?(first|second|third|fourth|fifth|\d+)(?: (?:page|article|note))?$/iu.exec(
			position,
		)
	const order =
		/^(?:上|前|下)一?(?:页|篇|条)$/u.test(position) ||
		/^(?:next|previous) (?:note|page|article)$/iu.test(phrase)
	if (order && inside) {
		return {
			kind: 'noteStep',
			unit: /页|page/iu.test(position) ? 'page' : 'note',
			direction: /^(?:上|前|previous)/iu.test(position) ? -1 : 1,
		}
	}
	const token = ordinal?.[1] ?? english?.[1]
	if (!token) return
	const index = /^[a-z]/iu.test(token)
		? 'first second third fourth fifth'.split(' ').indexOf(token.toLowerCase()) + 1
		: spokenNumber(token)
	if (!Number.isSafeInteger(index) || index < 1 || index > 10000) return
	return /页|page/iu.test(position)
		? { kind: 'notePage', page: index }
		: { kind: 'noteIndex', position: index }
}

export function articleTitle(raw: string, inside: boolean): string | undefined {
	const named = /^(?:我?记得|好像)?有一篇(?:笔记|文章)(?:名为|叫做?|标题(?:是|为))(.+)$/u.exec(raw)
	if (named) return named[1].replace(/^[“「《"']+|[”」》"']+$/gu, '').trim()
	const scoped =
		/^(?:笔记(?:本|列表)?(?:里(?:面)?|当?中|下(?:面)?)的?|(?:在)?(?:我的)?笔记[,，]|(?:article|note) (?:called|named|titled) )(.+)$/iu.exec(
			raw,
		)
	const embedded = /^(?:笔记)?(?:那篇|这篇|一篇|名为|叫做?|标题(?:是|为))(.+?)(?:的)?(?:文章|笔记)$/u.exec(
		raw,
	)
	const quoted = !inside ? undefined : /^[“「《"](.+)[”」》"]$/u.exec(raw)
	if (!scoped && !embedded && !quoted) return
	const title = (scoped?.[1] ?? embedded?.[1] ?? quoted?.[1] ?? '')
		.replace(
			/^(?:那篇|这篇|一篇|篇|名为|叫做?|标题(?:是|为)|那一篇|这一个|有一篇|文章(?:叫做?)?|笔记(?=[“「《"]))+/u,
			'',
		)
		.replace(/(?:的?(?:那篇|这篇|那一篇|这一篇)|的)?(?:文章|笔记)$/u, '')
		.replace(/^[“「《"']+|[”」》"']+$/gu, '')
		.trim()
	return title && !/^(?:所有|全部|几篇|哪些|最新|最近|我的|之前|那篇|第一篇)$/u.test(title)
		? title
		: undefined
}
