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
	let owner
	let settingsError = false
	const bridge = {
		postMessage(encoded) {
			const command = JSON.parse(encoded)
			calls.push({ action: command.action, keys: Object.keys(command).sort() })
			let error
			if (command.action === 'clientInfo' && mode === 'unsupported') error = 'unsupported'
			if (command.action === 'openClientSettings' && settingsError) {
				settingsError = false
				error = 'foreground_required'
			}
			let result = {}
			if (command.action === 'clientInfo' && !error) {
				result = {
					version_name: '2.7.1-aster.78',
					version_code: 78,
					capabilities: { clientSettings: true, deviceNotifications: true, speechPlayback: true },
				}
			} else if (command.action === 'session') {
				const segment = command.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
				const claims = JSON.parse(atob(segment))
				result = { user_id: claims.id, sid: claims.sid }
				owner = result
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
			} else if (command.action === 'clearSession') {
				owner = undefined
			}
			queueMicrotask(() =>
				bridge.onmessage?.({
					data: JSON.stringify({
						id: command.id,
						ok: !error,
						...(error ? { error } : { result }),
					}),
				}),
			)
		},
	}
	window.AsteringNative = bridge
	window.nativeJourney = {
		calls,
		owner: () => owner,
		failNextSettings: () => (settingsError = true),
		notify: (event) => bridge.onmessage?.({ data: JSON.stringify(event) }),
	}
}
