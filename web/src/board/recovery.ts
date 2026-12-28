import { Failure } from '../core/session'

export function retryableBoardRead(error: unknown) {
	return error instanceof TypeError ||
		(error instanceof Failure && [408, 429, 500, 502, 503, 504].includes(error.status))
}
