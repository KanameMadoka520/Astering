// Runs in the tab's realm through page.evaluate. Verify the build actually
// handling the tab, including Firefox where the wrapper can stay "activating".
export async function workerVersion(target) {
	const sw = navigator.serviceWorker
	const type = target === 'waiting' || target === 'active' ? target : undefined
	const worker = type ? (await sw.getRegistration('/'))?.[type] : sw.controller
	if (!worker) throw new Error('Missing worker')
	return new Promise((resolve, reject) => {
		const channel = new MessageChannel()
		const timeout = setTimeout(() => reject(new Error('no worker version')), 5000)
		channel.port1.onmessage = (event) => {
			clearTimeout(timeout)
			resolve(event.data.version)
			channel.port1.close()
		}
		worker.postMessage('getVersion', [channel.port2])
	})
}
