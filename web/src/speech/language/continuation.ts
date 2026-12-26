// Ported from Astering .81 frontend/src/helpers/navigation/continuation.ts.
import { blockedCommand, parseCommand } from './parse'
import { phraseShape } from './turnTiming'

// A provider's final audio segment is not necessarily a complete request.
// Hold at most one short, obviously unfinished fragment, never a rejection,
// an ordinal by itself, or a request that could already be acted on.
export function unfinishedPart(input: string) {
	const text = input
		.trim()
		.replace(/[.。,，！!?？；;、…\s]+$/u, '')
		.trim()
	if (text.length > 100 || phraseShape(text) !== 'unfinished' || blockedCommand(text)) return
	if (
		/^(?:(?:阿罗娜|麻烦|请|我想要?|我|帮我|给我|可以|请问|能不能|嗯|好|带我|我要|让我|那个|[,，])\s*)*(?:打开|看一下|我想|我记得|查看一下|我想先|帮我|跳到|翻到|转到|进入|切到|到|带我去|找找|我想要|我想去看|我想打开)$/u.test(
			text,
		) ||
		/^(?:(?:please|can you|could you|i want to|i need to)\s+)*(?:open|show me|go to|find|take me)(?: (?:my|the))?$/iu.test(
			text,
		) ||
		/^(?:请|帮我|给我|我想|打开|看一下|查看|找找|翻到)*.{1,36}(?:项目|笔记|星图|空间)(?:里面?|中)?的$/u.test(
			text,
		) ||
		/\b(?:note|task|project|article) (?:named|called)$/iu.test(text)
	)
		return text
}

export function completePart(first: string, last: string, today: string) {
	const answer = last.trim()
	if (!first || !answer || blockedCommand(answer) || !unfinishedPart(first)) return answer
	const command = parseCommand(answer, today)
	// Never attach an old prefix to a stop, answer, an independent command,
	// an explicit correction or an overlong request.
	if (command.kind !== 'open' && command.kind !== 'match') return answer
	if (
		/^(?:(?:啊|呃|嗯|好)[,，]?\s*)?(?:不对|取消|算了|不是|说错了|改成|我是说|我的意思是|打开|请|帮我|给我|切到|进入|回到|翻到|返回|去看|跳到|(?:open|show|take me|go to|please|cancel|stop|actually|i mean)\b)/iu.test(
			answer,
		)
	)
		return answer
	const merged = first + (/[a-z]$/iu.test(first) ? ' ' : '') + answer
	if (merged.length > 240 || blockedCommand(merged)) return answer
	return merged
}
