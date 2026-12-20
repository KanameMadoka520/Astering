export type CaptureError = 'permission' | 'no-device' | 'device' | 'unsupported' | 'interrupted'

/** Some WebViews return a DOMException from a different realm. Never display device details. */
export function captureError(cause: unknown): CaptureError {
	const name = cause && typeof cause === 'object' && 'name' in cause ? cause.name : ''
	switch (name) {
		case 'NotAllowedError':
		case 'SecurityError':
		case 'PermissionDeniedError':
			return 'permission'
		case 'NotFoundError':
		case 'DevicesNotFoundError':
			return 'no-device'
		case 'NotReadableError':
		case 'TrackStartError':
		case 'OverconstrainedError':
			return 'device'
		case 'NotSupportedError':
			return 'unsupported'
		default:
			return 'interrupted'
	}
}
