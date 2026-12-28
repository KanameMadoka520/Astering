// The .81 SDK schema predates native Astering modules. Unknown capabilities
// never grant UI access. Authorization always stays on the server.
export function modules(info: unknown): string[] {
	if (!info || typeof info !== 'object' || !('astering_modules' in info)) return []
	const values = info.astering_modules
	if (!Array.isArray(values)) return []
	return ['administration', 'invitations', 'time_tracking', 'activity_log'].filter((key) =>
		values.includes(key),
	)
}
