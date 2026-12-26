// Ported from Astering .81 frontend/src/helpers/navigation/turnTiming.ts.
export type TurnPause = 'adaptive' | number | null
export type TurnUse = 'control' | 'dictation'
export type PhraseShape = 'unfinished' | 'command' | 'sentence' | 'open' | 'unknown'

// This is an endpoint hint, never a permission to execute a command. Partial
// words can change even after the recognizer has added final punctuation.
export function phraseShape(text: string, purpose: TurnUse = 'control'): PhraseShape {
	const raw = text.trim().slice(-240)
	if (!raw) return 'unknown'
	const words = raw.replace(/[.。,，！!?？；;\s]+$/u, '').trim()
	if (
		!words ||
		/[，,：:、…]$|\.{2,}$/u.test(raw) ||
		/(?:帮我|我想先?|我要先?|让我|打开|看下|看一下|去看|找找|请问|进去|切到|进入|翻到|回到|给我|带我去|跳转到?|显示|我记得|叫做?|名字是|里面的?|关于|接下来|然后|因为|所以|但是|不过|比如说?|还有|或者|以及|不对|不是|说错了|改成|我是说|应该是|第[一二两三四五六七八九十\d]*|这个|那个|[的把和到在跟呃嗯啊])$/u.test(
			words,
		) ||
		/\b(?:open|go to|take me|show me|find|the|of|to|on|my|a|an|in|named|about|but|and|or|so|if|is|because|with|for|uh|um|sorry|i mean|actually|instead of)$/iu.test(
			words,
		)
	)
		return 'unfinished'
	if (
		purpose === 'control' &&
		/(?:返回|上[一个]+页|回去|暂停|停下|停止|关闭语音控制|取消|是的|确认|确定|第[一二两三四五六七八九十\d]+[个篇项]|上一[篇周月]|下一[篇周月]|向[上下](?:翻|滑|滚动)|回到顶部|滚到底部|\b(?:stop|go back|yes|no|cancel|scroll down|scroll up|next week))$/iu.test(
			words,
		)
	)
		return 'command'
	if (/[。！？.!?；;]$/u.test(raw)) return 'sentence'
	// A full, short request for the notes page is common. Matching the
	// whole request keeps the longer pause for named articles and qualifiers.
	if (
		purpose === 'control' &&
		/^(?:(?:请|帮我|带我|给我|我想)*(?:进入|打开|回到|切到|查看|去)(?:我的)?笔记(?:本)?|(?:please )?(?:open|go to|show(?: me)?) (?:my )?notes)$/iu.test(
			words,
		)
	)
		return 'command'
	if (
		purpose === 'control' &&
		/(?:工作台|首页|项目列表|我的网盘|网盘|回收站|日历|阿罗[娜纳]|星图|通知中心|提醒|看板|设置|标签|团队|任务列表|\b(?:home|calendar|drive|dashboard|settings|arona|projects|notifications))$/iu.test(
			words,
		)
	)
		return 'command'
	return 'open'
}

// Keep an estimate of *within-sentence* pauses, not of time between
// commands. A user who routinely hesitates gets a little more room.
export class TurnTiming {
	private shape: PhraseShape = 'unknown'
	private revision = 0
	private observedGap = 0
	private wording = ''

	constructor(private readonly purpose: TurnUse) {}

	revise(text: string, elapsed: number) {
		const next = text.trim().slice(-240)
		if (next === this.wording) return
		this.wording = next
		this.shape = phraseShape(next, this.purpose)
		this.revision = elapsed
	}

	resumed(gap: number) {
		if (gap < 0.18 || gap > 2.4) return
		this.observedGap = this.observedGap * 0.5 + gap * 0.5
	}

	reset() {
		this.wording = ''
		this.shape = 'unknown'
		this.revision = 0
		this.observedGap *= 0.7
	}

	finished(elapsed: number, pause: number, spokenSeconds: number) {
		if (pause < 0.28) return false
		const dictating = this.purpose === 'dictation'
		const hesitation = Math.min(0.5, this.observedGap * 0.65)
		const sinceRevision = elapsed - this.revision
		const wait =
			this.shape === 'unfinished'
				? dictating
					? 1.65
					: 1.45
				: this.shape === 'command'
					? 0.34
					: this.shape === 'sentence'
						? dictating
							? 0.52
							: 0.4
						: this.shape === 'unknown'
							? dictating
								? 1.14
								: 0.86
							: dictating
								? 0.9
								: spokenSeconds > 2.2
									? 0.74
									: 0.61
		// Avoid chopping a revision in half, but a provider streaming many
		// late punctuation corrections must not hold the mic indefinitely.
		return pause >= wait + hesitation && (sinceRevision >= 0.14 || pause >= wait + hesitation + 0.3)
	}
}
