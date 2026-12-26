// Same-origin, script-free print document. Never print the windowed DOM slice.
import type { Conversation, ChatAttachment } from '@sdk/types.gen'
import { Failure, type Session } from '../core/session'
import { attachment } from './api'
import { activity, isImage, stamp, seconds } from './format'
import { render } from './markdown'

export async function transcript(
	session: Session,
	chat: Conversation,
	zh: boolean,
	signal: AbortSignal,
	progress: (n: number, total: number) => void,
) {
	const frame = document.createElement('iframe')
	frame.title = zh ? '打印对话' : 'Print conversation'
	frame.setAttribute('aria-hidden', 'true')
	frame.style.cssText = 'position:fixed;inset:0 auto auto -10000px;width:210mm;height:297mm;border:0'
	document.body.append(frame)
	const images = new Map<string, string>()
	let totalBytes = 0
	const stop = () => {
		for (const href of images.values()) URL.revokeObjectURL(href)
		frame.remove()
		signal.removeEventListener('abort', stop)
		session.signal.removeEventListener('abort', stop)
	}
	const check = () => {
		session.check()
		signal.throwIfAborted()
	}
	session.signal.addEventListener('abort', stop, { once: true })
	signal.addEventListener('abort', stop, { once: true })
	try {
		const doc = frame.contentDocument!
		const view = frame.contentWindow!
		doc.documentElement.lang = zh ? 'zh-CN' : 'en'
		doc.title = chat.title || 'Astering'
		const add = (tag: string, text: string) => {
			const element = doc.createElement(tag)
			element.textContent = text
			doc.body.append(element)
			return element
		}
		add(
			'style',
			`
        @page{size:auto;margin:17mm}
        body{font:11pt/1.65 system-ui,sans-serif;overflow-wrap:anywhere;color:#191c1f}
        h1{font-size:20pt;border-bottom:3px solid} h2{font-size:14pt;border-top:1px solid;padding-top:12pt}
        h1,h2,h3,h4,small{break-after:avoid}
        p,pre{white-space:pre-wrap;orphans:3;widows:3}
        small{font-size:9pt;color:#405563}
        img{display:block;max-height:180mm;max-width:100%;margin:1em auto;break-inside:avoid}
        a{color:#044a77} table{width:100%;border-collapse:collapse} td,th{border:1px solid #999;padding:4pt}
        `,
		)
		const links = async (files?: ChatAttachment[] | null) => {
			for (const file of files ?? []) {
				check()
				let missing = !!file.missing
				if (isImage(file) && file.id && !missing) {
					const id = file.id
					try {
						let href = images.get(id)
						if (!href) {
							if (totalBytes + (file.size ?? 0) > 256 * 1024 * 1024) throw new RangeError()
							const blob = await attachment(session, chat.id!, file, signal)
							check()
							totalBytes += blob.size
							href = URL.createObjectURL(blob)
							images.set(id, href)
						}
						const image = doc.createElement('img')
						image.alt = file.name ?? ''
						image.src = href
						await image.decode()
						doc.body.append(image)
					} catch (error) {
						check()
						if (error instanceof RangeError || (error instanceof Failure && error.status !== 404)) throw error
						missing = true
					}
				}
				add(
					'small',
					(missing
						? zh
							? '图片或附件不可用 · '
							: 'Unavailable attachment · '
						: zh
							? '附件 · '
							: 'Attachment · ') + (file.name ?? ''),
				)
			}
		}
		add('h1', doc.title)
		add('small', 'Astering  /  ' + stamp(chat.created))
		const turns = chat.turns ?? []
		for (let i = 0; i < turns.length; i++) {
			check()
			if (i % 12 === 0) {
				progress(i + 1, turns.length)
				await new Promise((resolve) => setTimeout(resolve, 0))
			}
			const t = turns[i]
			add('h2', i + 1 + '   /   ' + (zh ? '你' : 'You'))
			add('small', stamp(t.started))
			add('p', t.prompt ?? '')
			await links(t.attachments)
			for (const item of t.steering ?? []) add('p', (zh ? '补充指令 · ' : 'Follow-up · ') + item.message)
			add('h3', zh ? '阿罗娜' : 'Arona')
			const r = t.result
			add(
				'small',
				[r?.model, stamp(t.finished), r?.duration_ms ? seconds(r.duration_ms) : '', activity(t.status, zh)]
					.filter(Boolean)
					.join('  ·  '),
			)
			if (r?.reply) doc.body.append(render(r.reply))
			if (r?.error) add('p', r.error)
			for (const call of r?.actions ?? []) {
				add('h4', call.tool ?? '')
				add('pre', call.result ?? '')
			}
		}
		if (chat.draft_attachments?.length) add('h3', zh ? '未发送附件' : 'Unsent attachments')
		await links(chat.draft_attachments)
		for (const compact of chat.compactions ?? []) {
			add('h3', zh ? '上下文摘要' : 'Context summary')
			add('p', compact.summary ?? '')
		}
		await doc.fonts.ready
		check()
		view.addEventListener('afterprint', stop, { once: true })
		view.print()
		setTimeout(stop, 60000)
	} catch (error) {
		stop()
		throw error
	}
}
