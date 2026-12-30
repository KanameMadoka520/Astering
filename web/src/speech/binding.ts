// Store the reference and server binding atomically. A merge of two devices'
// edits must never combine the id from one with the version from the other.
export function speechReference(id?: string, version?: string) {
	return id && version ? JSON.stringify([id, version]) : undefined
}
