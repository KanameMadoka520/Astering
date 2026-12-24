// IDs are ordered by first appearance. A late provisional update can never
// rewrite a confirmed sentence. Only the contiguous confirmed prefix may
// leave this buffer while a cloud dictation session is still open.
export const MAX_TRANSCRIPT_BYTES = 64 * 1024
const encoder = new TextEncoder()

type Update = {id: string, text: string, final: boolean}
type Segment = {text: string, bytes: number, final: boolean}

export class SpeechTranscript {
	private segments = new Map<string, Segment>()
	private pending = new Set<Segment>()
	private bytes = 0
	private nonempty = 0
	private prefix = ''

	update(event: Update) {
		const {id, text, final} = event
		if (typeof id !== 'string' || !id || id.length > 128 ||
			typeof text !== 'string' || typeof final !== 'boolean') return false
		let segment = this.segments.get(id)
		if (segment?.final) return !final || segment.text === text ? undefined : false
		if (!segment) {
			if (this.segments.size >= 2048) return false
			segment = {text: '', bytes: 0, final: false}
			this.segments.set(id, segment)
			this.pending.add(segment)
		}
		const size = encoder.encode(text).byteLength
		this.nonempty += Number(Boolean(text)) - Number(Boolean(segment.text))
		this.bytes += size - segment.bytes
		if (this.bytes + Math.max(0, this.nonempty - 1) > MAX_TRANSCRIPT_BYTES) return false
		segment.bytes = size
		segment.text = text
		segment.final = final
		const confirmed: string[] = []
		for (const first of this.pending) {
			if (!first.final) break
			this.pending.delete(first)
			if (first.text) confirmed.push(first.text)
		}
		const appended = confirmed.join('\n')
		if (appended) this.prefix += (this.prefix ? '\n' : '') + appended
		const pending = [...this.pending].filter(item => item.text)
		const preview = pending.map(item => item.text).join('\n')
		return {
			appended,
			preview,
			text: this.prefix && preview ? this.prefix + '\n' + preview : this.prefix || preview,
			partial: pending.filter(item => !item.final).map(item => item.text).join('\n'),
		}
	}

	matches(text: string) {
		return this.prefix === text && ![...this.pending].some(item => item.text)
	}

	clear() {
		this.pending.clear()
		this.segments.clear()
		this.prefix = ''
		this.nonempty = this.bytes = 0
	}
}
