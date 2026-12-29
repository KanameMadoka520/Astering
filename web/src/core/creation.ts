import type {
	AutomationCreateData,
	CompassEntriesCreateData,
	NotesCreateData,
	TasksBulkCreateData,
	TasksCreateData,
} from '@sdk/types.gen'

type CreationPath = (
	| AutomationCreateData
	| CompassEntriesCreateData
	| NotesCreateData
	| TasksBulkCreateData
	| TasksCreateData
)['url']

// Keep the generated operation's serialization, path parameters and auth.
// Only the protected alias may receive a confirmed creation. If a rollback
// occurs mid-flight an old server cannot accept it as an ordinary POST.
export function receiptRoute(path: CreationPath, key: string) {
	return { url: `${path}/with-receipt`, headers: { 'Idempotency-Key': key } }
}

const retryWindow = 10 * 60_000

export type CreationWindow = { clock: number; elapsed: number }

export function startCreationWindow(): CreationWindow {
	return { clock: Date.now(), elapsed: performance.now() }
}

export function creationTimeRemaining({ clock, elapsed }: CreationWindow) {
	// Either clock can advance while a page is suspended. A system clock correction
	// must never let a key outlive its server-side receipt.
	return retryWindow - Math.max(Math.abs(Date.now() - clock), performance.now() - elapsed)
}

export function creationKey() {
	if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
	const bytes = crypto.getRandomValues(new Uint8Array(16))
	bytes[6] = (bytes[6]! & 15) | 64
	bytes[8] = (bytes[8]! & 63) | 128
	const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
	return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}
