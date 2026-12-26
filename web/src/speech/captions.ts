import type { LiveNoteConnection, VoiceChoice } from '@sdk/types.gen'

// Short recognition and live dictation have different provider support.
// Check the current login's live capabilities by connection ID and model.
function liveProtocol(c: VoiceChoice, live: LiveNoteConnection[] | null | undefined) {
	if (!c.id || !c.streaming) return
	return live?.find((l) => l.id === c.id && l.model === c.model && l.sample_rate === c.sample_rate)?.protocol
}
export function liveDictation(c: VoiceChoice, live: LiveNoteConnection[] | null | undefined) {
	return ['openai-realtime', 'dashscope-asr', 'qwen-asr-realtime'].includes(liveProtocol(c, live) ?? '')
}
export function liveCommands(c: VoiceChoice, live: LiveNoteConnection[] | null | undefined) {
	return liveProtocol(c, live) === 'openai-realtime'
}

type Line = { text: string; final: boolean }

// Keep the first occurrence of each segment in provider order, even when
// final responses arrive in reverse order. A draft can only be appended to,
// so never include a partial and never replay a previously accepted sentence.
export class Captions {
	private indexes = new Map<string, number>()
	private lines: Line[] = []
	private cursor = 0

	update(id: string, text: string, final: boolean) {
		const previous = this.indexes.get(id)
		if (previous === undefined) {
			if (this.lines.length >= 2048) throw new RangeError('Caption limit')
			this.indexes.set(id, this.lines.length)
			this.lines.push({ text, final })
		} else if (!this.lines[previous].final) this.lines[previous] = { text, final }
	}

	preview() {
		let value = ''
		for (let i = this.lines.length - 1; i >= 0 && value.length < 240; i--) {
			if (this.lines[i].text) value = this.lines[i].text + (value ? ' ' + value : '')
		}
		return value.slice(-240)
	}

	confirmed(ending = false) {
		const ready: string[] = []
		while (this.cursor < this.lines.length) {
			const row = this.lines[this.cursor]
			if (!row.final && !ending) break
			if (row.final && row.text.trim()) ready.push(row.text.trim())
			this.cursor++
		}
		return ready
	}
}
