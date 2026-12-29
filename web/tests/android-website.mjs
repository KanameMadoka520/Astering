// Serialized by Playwright. No references to the Node process or test credentials.
export function install({ origin, legacy, token, mode }) {
	if (location.origin !== origin) return
	if (legacy) {
		window.API_URL = origin
		window.TESTING = true
		localStorage.setItem('API_URL', origin)
		localStorage.setItem('token', token)
	}
	if (mode === 'browser') return
	const calls = []
	const bridge = {
		postMessage(encoded) {
			const command = JSON.parse(encoded)
			calls.push({ action: command.action, keys: Object.keys(command).sort() })
			const success = !(command.action === 'clientInfo' && mode === 'unsupported')
			let result = {}
			if (command.action === 'clientInfo' && success) {
				result = {
					version_name: '2.7.1-aster.78',
					version_code: 78,
					capabilities: { clientSettings: true, deviceNotifications: true },
				}
			} else if (command.action === 'session') {
				const segment = command.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
				const claims = JSON.parse(atob(segment))
				result = { user_id: claims.id, sid: claims.sid }
				if (mode === 'early')
					queueMicrotask(() =>
						bridge.onmessage?.({
							data: JSON.stringify({
								event: 'openNotification',
								user_id: claims.id,
								sid: claims.sid,
								server_origin: origin,
								target: { kind: 'notifications', id: '' },
							}),
						}),
					)
			}
			queueMicrotask(() =>
				bridge.onmessage?.({
					data: JSON.stringify({
						id: command.id,
						ok: success,
						result,
						...(!success && { error: 'unsupported' }),
					}),
				}),
			)
		},
	}
	window.AsteringNative = bridge
	window.nativeJourney = {
		calls,
		notify: (event) => bridge.onmessage?.({ data: JSON.stringify(event) }),
	}
}
