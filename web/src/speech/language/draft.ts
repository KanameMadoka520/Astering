// Ported from Astering .81 frontend/src/helpers/navigation/draft.ts.
import { declinesAction } from './negation'

// Voice control only navigates. These requests must never be treated as
// an instruction to open a matching noun or as input for the intent API.
export function assistantRequest(text: string) {
	return /(?:问问?|告诉|让|交给|发给)阿罗[娜纳]|(?:安排|计划)一[场个次]|(?:整理|分析|汇总|总结|归纳|润色|重写|翻译|起草|导出)(?:一下|这|那|我|今天|昨天|刚|上|下|明|一|给|为|成|本|当前|课|笔记|任务|录音|项目|待办)|(?:设置?|定)(?:一?[个条次]|一下)(?:明天|今天|后天|下周|周[一二三四五六日天]|[零一二两三四五六七八九十\d]+点)|提醒我|(?:给我|帮我).{0,16}提醒|(?:帮我|替我|给我|麻烦你)?(?:记一[条笔下]|记个|记到|写一[篇份封]|建一?个|建一?条|创?建好|设成|设置成|设置为|变更为|改到|推迟到|挪到|移动到|移到|标为|标成)|\b(?:ask arona|remind me|summari[sz]e|draft a|reschedule|move (?:this|the) task|mark (?:this|the) task|translate)\b/iu.test(
		text,
	)
}

// Never pass raw text as a route parameter, trigger submission, or offer
// a rejected/sensitive command as a shortcut. This is a convenience check,
// separate from chat permissions, tool review and server-side validation.
export function sensitiveSpeech(value: string) {
	const text = value.normalize('NFKC')
	const compact = text.toLowerCase().replace(/\s+/gu, '')
	// “Secret” can be the whole name or an adjective in a navigation
	// request. Any other surrounding text or a supplied value stays blocked.
	if (
		/\bsecret\b/iu.test(text) &&
		!/^(?:please )?(?:open|show(?: me)?|go to|find) (?:(?:the|my) )?secret (?:notes?|tasks?|projects?|boards?)[.!?]?$/iu.test(
			text,
		)
	)
		return true
	return (
		/[\p{Cc}<>\\@]|(?:\w+:|^)\/\/|javascript:|(?:^|\s)www\.|[\w-]+\.[a-z]{2,}(?:\b|\/)|\b(?:password|passphrase|token|key|bearer|otp|api[_ -]?key)\b|(?:^|[^a-z\d_])(?:sk-|github_pat_|ghp_)[a-z\d_-]+/iu.test(
			text,
		) ||
		/密码|密钥|秘钥|口令|验证码|令牌|私钥|授权码|银行卡|身份证|apikey|access[_-]?token/u.test(compact) ||
		/[a-z\d_-]{28,}/iu.test(text)
	)
}

export function offerVoiceDraft(value: string) {
	const input = value.normalize('NFKC').trim()
	if (
		!input ||
		input.length > 240 ||
		sensitiveSpeech(value) ||
		declinesAction(input) ||
		/不想|不要|别(?:再|动|去|把|给|帮|删|改|发)|不用|不是|取消|不对|说错|我是说|我的意思|然后|并且|\b(?:don['’]?t|do not|not|never|cancel|instead|then)\b/iu.test(
			input,
		)
	)
		return false
	const text = input.replace(/([\p{Script=Han}])\s+(?=[\p{Script=Han}])/gu, '$1')
	if (/(?:创建|新建|修改)的(?:那篇)?(?:笔记|文章)/u.test(text)) return false
	return (
		assistantRequest(text) ||
		/删除|删掉|移除|新建|创建|新增|添加|改成|修改|清空|标记|发送|发给|共享给|分享给|撤销共享|邀请.+加入|(?:换个|更换|替换|换一?张|设为|换成).{0,6}(?:背景|封面)|\b(?:delete|remove|create|add|change|edit|update|share|invite|revoke|send)\b/iu.test(
			text,
		)
	)
}

// Resolve a demonstrative only from the visible route. No arbitrary query,
// title, body text or hidden parent page becomes part of a chat draft.
export type DraftLink = { path: string; label: string }

export function draftReference(input: string, url: URL, zh: boolean): DraftLink | undefined {
	if (!offerVoiceDraft(input)) return
	const text = input.normalize('NFKC').replace(/([\p{Script=Han}])\s+(?=[\p{Script=Han}])/gu, '$1')
	function link(base: string, id: string, label: string) {
		if (!/^[1-9]\d*$/u.test(id) || !Number.isSafeInteger(Number(id))) return
		return { path: base + id, label: label + ' #' + id }
	}
	const path = url.pathname
	const project = /^\/projects\/([1-9]\d*)(?:\/(?:[1-9]\d*|settings\/(?:share|background)))?\/?$/u.exec(path)
	const task = /^\/tasks\/(\d+)\/?$/u.exec(path)
	const overlay = url.searchParams.getAll('task')
	if (task || overlay.length) {
		if (!/这[个条项]任务|当前的?任务|\b(?:this|current) task\b/iu.test(text)) return
		if (task && !overlay.length) return link('/tasks/', task[1], zh ? '任务' : 'Task')
		if (project && overlay.length === 1) return link('/tasks/', overlay[0], zh ? '任务' : 'Task')
		return
	}
	if (project && /这[个项]项目|当前的?项目|本项目|\b(?:this|current) project\b/iu.test(text))
		return link('/projects/', project[1], zh ? '项目' : 'Project')
	const note = /^\/notes\/(\d+)\/?$/u.exec(path)
	if (
		note &&
		/这(?:篇|份|条|个)(?:笔记|文章|录音|转录)|当前的?(?:笔记|文章)|\b(?:this|current) (?:note|article|transcript)\b/iu.test(
			text,
		)
	)
		return link('/notes/', note[1], zh ? '笔记' : 'Note')
	const space = /^\/compass\/spaces\/(\d+)\/?$/u.exec(path)
	if (space && /这个(?:星图)?空间|当前的?(?:星图)?空间|\b(?:this|current) (?:compass )?space\b/iu.test(text))
		return link('/compass/spaces/', space[1], zh ? '星图空间' : 'Space')
}

export function visibleReference(input: string, url: URL, zh: boolean) {
	if (url.origin !== location.origin) return
	const reference = draftReference(input, url, zh)
	if (!reference) return
	const node = document.querySelector<HTMLElement>('[data-voice-reference="' + reference.path + '"]')
	if (
		!node?.isConnected ||
		node.closest('[inert], [hidden], [aria-hidden=true]') ||
		!node.getClientRects().length
	)
		return
	return reference
}
