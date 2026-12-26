// One recorder stop may cover hundreds of confirmed phrases. Submit only the
// unedited dictation suffix once. This option is opt-in for the active editor.
export type Cleaner = { id: string; name: string; scope: string }
export type DraftBridge = {
	read: () => string
	replace: (next: string) => void
	writable: () => boolean
	limit: () => number
	model: () => Cleaner | undefined
	protocol: (id: string) => string | undefined
	request: (text: string, id: string, signal: AbortSignal) => Promise<string | undefined>
}
type Batch = { scope: string; start: number; value: string }
export class Tidier {
	private active?: AbortController
	private revision = 0
	edited() {
		this.revision++
		this.abortBatch()
		this.applied = this.previous = ''
	}
	private batch?: Batch
	private autoScope = $state('')
	private bridge: DraftBridge
	pending = $state(false)
	failed = $state(false)
	previous = $state('')
	proposal = $state('')
	applied = $state('')
	elapsed = $state(0)

	constructor(bridge: DraftBridge) {
		this.bridge = bridge
	}
	get model() {
		return this.bridge.model()
	}
	protocol(id: string) {
		return this.bridge.protocol(id)
	}
	get auto() {
		return !!this.autoScope && this.autoScope === this.model?.scope
	}
	set auto(enabled: boolean) {
		this.autoScope = enabled ? (this.model?.scope ?? '') : ''
	}
	get canTidy() {
		const text = this.bridge.read()
		return this.bridge.writable() && !!text.trim() && text.length <= 12000 && !!this.model && !this.pending
	}
	get canUndo() {
		return (
			this.applied &&
			this.applied === this.bridge.read() &&
			this.bridge.writable() &&
			this.previous.length <= this.bridge.limit()
		)
	}
	reset() {
		this.active?.abort()
		this.active = undefined
		this.batch = undefined
		this.pending = this.failed = false
		this.previous = this.proposal = this.applied = ''
		this.elapsed = 0
	}
	// Changing the destination never transfers opt-in or an unfinished batch.
	changed() {
		this.reset()
		this.auto = false
	}
	undo() {
		if (this.canUndo) this.bridge.replace(this.previous)
		this.reset()
	}
	begin() {
		this.reset()
		const value = this.bridge.read()
		if (this.auto) this.batch = { scope: this.autoScope, start: value.length, value }
	}
	append(previous: string, next: string) {
		const batch = this.batch
		if (!batch) return
		if (batch.value !== previous || !next.startsWith(previous)) this.batch = undefined
		else batch.value = next
	}
	finish() {
		const batch = this.batch
		this.batch = undefined
		if (batch && this.auto && this.autoScope === batch.scope && batch.value === this.bridge.read())
			return this.run(batch.start)
	}
	abortBatch() {
		this.batch = undefined
	}
	async run(start = 0) {
		const selected = this.model,
			revision = this.revision
		const value = this.bridge.read()
		const source = value.slice(start).trim()
		if (!selected || !this.bridge.writable() || !source || source.length > 12000) return
		const prefix = value.slice(0, value.indexOf(source, start))
		this.reset()
		const active = (this.active = new AbortController())
		const current = () =>
			this.active === active && !active.signal.aborted && this.model?.scope === selected.scope
		this.pending = true
		const began = performance.now()
		try {
			const response = (await this.bridge.request(source, selected.id, active.signal))?.trim()
			if (!current()) return
			if (!response || prefix.length + response.length > this.bridge.limit()) {
				this.failed = true
				return
			}
			if (revision === this.revision && value === this.bridge.read() && this.bridge.writable()) {
				this.previous = value
				this.applied = prefix + response
				this.bridge.replace(this.applied)
			} else {
				// A manual edit during inference always wins, even when it
				// leaves enough room to append a second copy of the message.
				this.proposal = response
			}
		} catch {
			if (current()) this.failed = true
		} finally {
			if (this.active === active) {
				this.elapsed = Math.round(performance.now() - began)
				this.pending = false
				this.active = undefined
			}
		}
	}
}
