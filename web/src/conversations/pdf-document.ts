import { marked, type Token, type Tokens } from 'marked'
import type { ChatAttachment, Conversation } from '@sdk/types.gen'
import type { Content, ContentText, TDocumentDefinitions } from 'pdfmake/interfaces'
import { activity, isImage, seconds, stamp } from './format'

import type { PaperImage } from './pdf-images'

export type ExportImages = Map<string, PaperImage | 'missing' | 'limited'>
const maxCharacters = 512_000

function inline(tokens: Token[], style: Partial<ContentText> = {}): ContentText[] {
	return tokens.flatMap((token) => {
		switch (token.type) {
			case 'html':
			case 'image':
				return []
			case 'strong':
				return inline((token as Tokens.Strong).tokens, { ...style, bold: true })
			case 'em':
				return inline((token as Tokens.Em).tokens, { ...style, italics: true })
			case 'del':
				return inline((token as Tokens.Del).tokens, { ...style, decoration: 'lineThrough' })
			case 'link':
				return inline((token as Tokens.Link).tokens, style)
			case 'br':
				return [{ ...style, text: '\n' }]
			default:
				return [{ ...style, text: ('text' in token ? token.text : token.raw) || '' }]
		}
	})
}

function markdown(text: string): Content[] {
	const body = (source: string) => inline(marked.Lexer.lexInline(source))
	return marked.lexer(text).flatMap((token): Content[] => {
		switch (token.type) {
			case 'space':
			case 'html':
				return []
			case 'heading':
				return [
					{
						text: body(token.text),
						bold: true,
						fontSize: Math.max(11, 18 - 2 * token.depth),
						margin: [0, 8, 0, 4],
					},
				]
			case 'code':
				return [{ text: token.text, color: '#334155', fontSize: 9, preserveLeadingSpaces: true }]
			case 'table': {
				const table = token as Tokens.Table
				return [
					{
						table: {
							headerRows: 1,
							widths: table.header.map(() => '*'),
							body: [
								table.header.map((cell) => ({ text: inline(cell.tokens), bold: true })),
								...table.rows.map((row) => row.map((cell) => ({ text: inline(cell.tokens) }))),
							],
						},
						layout: 'lightHorizontalLines',
						margin: [0, 5, 0, 8],
					},
				]
			}
			case 'list': {
				const list = token as Tokens.List
				const items = list.items.map((item) => ({ text: body(item.text) }))
				return [list.ordered ? { ol: items, start: list.start || 1 } : { ul: items }]
			}
			case 'blockquote':
				return [{ text: body(token.text), color: '#475569', margin: [12, 4, 0, 6] }]
			default:
				return [{ text: body(('text' in token ? token.text : token.raw) || ''), margin: [0, 0, 0, 5] }]
		}
	})
}

export function documentDefinition(
	chat: Conversation,
	images: ExportImages,
	zh: boolean,
): TDocumentDefinitions {
	let characters = 0
	const text = (value: string) => {
		characters += value.length
		if (characters > maxCharacters) throw new RangeError('export_limit')
		return value
	}
	const title = text(chat.title || (zh ? '阿罗娜对话' : 'Arona conversation'))
	const embedded: Record<string, string> = {}
	const heading = (label: string, at?: string): Content => ({
		text: text([label, stamp(at)].filter(Boolean).join(' · ')),
		fontSize: 14,
		headlineLevel: 1,
		bold: true,
		color: '#075985',
		margin: [0, 10, 0, 5],
	})
	const muted = (label: string): Content => ({
		text: text(label),
		color: '#475569',
		fontSize: 9,
		margin: [0, 2, 0, 5],
	})
	const figures = (files?: ChatAttachment[] | null): Content[] =>
		(files ?? []).flatMap((file): Content[] => {
			const image = file.id ? images.get(file.id) : undefined
			if (file.missing || image === 'missing')
				return [muted((zh ? '附件不可用 · ' : 'Unavailable attachment · ') + (file.name ?? ''))]
			if (image === 'limited' || (isImage(file) && !image))
				return [muted((zh ? '图片超出 PDF 限制 · ' : 'Image exceeds PDF limits · ') + (file.name ?? ''))]
			if (image && file.id) {
				const key = 'attachment-' + file.id
				embedded[key] = image.data
				return [
					{
						stack: [
							{ image: key, fit: [Math.min(460, image.width * 0.75), Math.min(400, image.height * 0.75)] },
							muted(file.name ?? ''),
						],
						margin: [0, 5, 0, 5],
						unbreakable: true,
					},
				]
			}
			return [muted((zh ? '附件 · ' : 'Attachment · ') + (file.name ?? ''))]
		})
	const content: Content[] = [
		{ text: title, fontSize: 22, bold: true, margin: [0, 0, 0, 10] },
		muted(['Astering', stamp(chat.created)].filter(Boolean).join(' · ')),
	]
	for (const [index, turn] of (chat.turns ?? []).entries()) {
		content.push(heading(index + 1 + ' / ' + (zh ? '你' : 'You'), turn.started))
		if (turn.prompt) content.push({ text: text(turn.prompt) })
		content.push(...figures(turn.attachments))
		for (const item of turn.steering ?? []) {
			content.push(muted([zh ? '补充指令' : 'Follow-up', stamp(item.created)].filter(Boolean).join(' · ')))
			if (item.message) content.push({ text: text(item.message) })
		}
		const result = turn.result
		content.push(heading(zh ? '阿罗娜' : 'Arona', turn.finished))
		content.push(
			muted(
				[activity(turn.status, zh), result?.model, seconds(result?.duration_ms)].filter(Boolean).join(' · '),
			),
		)
		if (result?.reply) content.push(...markdown(text(result.reply)))
		if (result?.error) content.push({ text: text(result.error), color: '#b91c1c' })
		for (const action of result?.actions ?? []) {
			if (action.tool) content.push(muted(action.tool))
			if (action.result) content.push({ text: text(action.result), fontSize: 9 })
		}
	}
	if (chat.draft_attachments?.length)
		content.push(heading(zh ? '未发送附件' : 'Unsent attachments'), ...figures(chat.draft_attachments))
	for (const entry of chat.compactions ?? [])
		content.push(heading(zh ? '上下文摘要' : 'Context summary'), ...markdown(text(entry.summary ?? '')))
	return {
		info: { title, author: 'Astering' },
		pageSize: 'A4',
		pageMargins: [40, 45, 40, 45],
		defaultStyle: { font: 'NotoSansSC', fontSize: 10, lineHeight: 1.3 },
		content,
		images: embedded,
		pageBreakBefore: (node, container) =>
			node.headlineLevel === 1 && container.getFollowingNodesOnPage().length === 0,
		footer: (page, pages) => ({
			text: page + ' / ' + pages,
			alignment: 'center',
			fontSize: 8,
			color: '#475569',
			margin: [0, 12, 0, 0],
		}),
	}
}
