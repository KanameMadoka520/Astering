import type { Editor } from '@tiptap/core'
import source from '../../../frontend/public/emojis.json?url'

type SymbolEntry = { emoji: string; shortcodes: string[]; annotation: string; tags?: string[] }
type Glyph = { glyph: string; key: string; search: string }
let symbols: Promise<Glyph[]> | undefined
const limit = 15
export type Member = { id: string; label: string }
export type FindMembers = (term: string, signal: AbortSignal) => Promise<Member[]>
export function mentionContent(member: Member) {
	return [
		{ type: 'projectMember', attrs: member },
		{ type: 'text', text: ' ' },
	]
}

export function token(text: string) {
	const match =
		/(?:^|\s)(:[A-Za-z0-9_]{1,72}|\/[\p{Letter}\p{Number}]{0,40}|@[\p{Letter}\p{Number}_.-]{0,250})$/u.exec(
			text,
		)
	return match?.[1]
}

export function target(editor: Editor) {
	if (editor.isDestroyed || !editor.isEditable || editor.view.composing || !editor.isFocused) return
	const { empty, $from } = editor.state.selection
	if (
		!empty ||
		!$from.parent.isTextblock ||
		editor.isActive('codeBlock') ||
		editor.isActive('code') ||
		editor.isActive('link')
	)
		return
	const prefix = $from.parent.textBetween(
		Math.max(0, $from.parentOffset - 254),
		$from.parentOffset,
		'\n',
		'\ufffc',
	)
	const raw = token(prefix)
	if (raw) return { raw, from: $from.pos - raw.length, to: $from.pos }
}

export function matchEmoji(items: Glyph[], query: string) {
	const starts: Glyph[] = [],
		others: Glyph[] = []
	const q = query.toLowerCase()
	if (!q) return []
	for (const item of items) {
		if (item.key.startsWith(q)) starts.push(item)
		else if (others.length < limit && (item.key.includes(q) || item.search.includes(q))) others.push(item)
		if (starts.length === limit) break
	}
	return starts.concat(others).slice(0, limit)
}

export async function emoji(query: string) {
	// Load the bundled, public dictionary on first use. Neither the word
	// being typed nor any document text leaves the editor.
	symbols ??= fetch(source, { credentials: 'omit' })
		.then(async (response) => {
			if (!response.ok) throw new Error('Emoji list unavailable')
			const items: SymbolEntry[] = await response.json()
			return items
				.flatMap(({ emoji, shortcodes, annotation, tags }) => {
					const search = [annotation, ...(tags ?? [])].join('\n').toLowerCase()
					return shortcodes.map((key) => ({ glyph: emoji, key, search }))
				})
				.sort((a, b) => a.key.localeCompare(b.key))
		})
		.catch((error) => {
			symbols = undefined
			throw error
		})
	return matchEmoji(await symbols, query)
}

const formats = [
	['Text', '正文'],
	['Heading 1', '标题 1'],
	['Heading 2', '标题 2'],
	['Heading 3', '标题 3'],
	['Bullet list', '项目符号'],
	['Ordered list', '编号列表'],
	['Checklist', '勾选清单'],
	['Quote', '引用'],
	['Code block', '代码块'],
	['Horizontal rule', '分隔线'],
] as const

export function commands(query: string, zh: boolean, lists: boolean) {
	return formats
		.filter(
			([en, cn]) =>
				(lists || en !== 'Checklist') &&
				(en.toLowerCase().startsWith(query.toLowerCase()) || cn.startsWith(query)),
		)
		.map(([key, cn]) => ({ key, label: zh ? cn : key }))
}

export function format(editor: Editor, range: { from: number; to: number }, key: string) {
	const chain = editor.chain().focus().deleteRange(range)
	switch (key) {
		case 'Text':
			return chain.setParagraph().run()
		case 'Heading 1':
			return chain.setHeading({ level: 1 }).run()
		case 'Heading 2':
			return chain.setHeading({ level: 2 }).run()
		case 'Heading 3':
			return chain.setHeading({ level: 3 }).run()
		case 'Bullet list':
			return chain.toggleBulletList().run()
		case 'Ordered list':
			return chain.toggleOrderedList().run()
		case 'Checklist':
			return chain.toggleTaskList().run()
		case 'Quote':
			return chain.toggleBlockquote().run()
		case 'Code block':
			return chain.toggleCodeBlock().run()
		case 'Horizontal rule':
			return chain.setHorizontalRule().run()
	}
}
