import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

const bundlePrototypes = [
	{
		path: '/assets/index-Bj1meqi4.js',
		digest: '61a383f309e328e3000278aef7a210abf09db960a3752f16322a580620578a46',
		expression: 'session: fC.prototype, queryClient: __.prototype',
	},
	{
		path: '/assets/composition.svelte-DWsdQ8AM.js',
		digest: 'b738b669349008a2d25909f9a7ef5fddd420d9c4354469e428c1c7e9b76d2c14',
		expression: 'composition: D.prototype',
	},
]

export async function exposePrototypes(page, base) {
	await page.addInitScript(() => {
		window.lifecyclePrototypes = Object.create(null)
	})
	for (const { path, digest, expression } of bundlePrototypes) {
		await page.route(base + path, async (route) => {
			const response = await route.fetch({ maxRedirects: 0 })
			try {
				assert.equal(response.status(), 200)
				const body = await response.body()
				assert.equal(createHash('sha256').update(body).digest('hex'), digest)
				const headers = { ...response.headers() }
				delete headers['content-encoding']
				delete headers['content-length']
				const exposure = Buffer.from(`\nObject.assign(globalThis.lifecyclePrototypes,{${expression}});\n`)
				await route.fulfill({ response, headers, body: Buffer.concat([body, exposure]) })
			} finally {
				await response.dispose()
			}
		})
	}
}

const constructors = {
	session: 'lifecyclePrototypes.session',
	queryClient: 'lifecyclePrototypes.queryClient',
	composition: 'lifecyclePrototypes.composition',
	response: 'Response.prototype',
	request: 'Request.prototype',
	readableStream: 'ReadableStream.prototype',
	streamReader: 'ReadableStreamDefaultReader.prototype',
	abortController: 'AbortController.prototype',
	abortSignal: 'AbortSignal.prototype',
	broadcastChannel: 'BroadcastChannel.prototype',
	webSocket: 'WebSocket.prototype',
}

const count = {
	session:
		'function () { return { total: this.length, aborted: this.filter(value => value.signal.aborted).length } }',
	queryClient:
		'function () { return { total: this.length, queries: this.reduce((sum, client) => sum + client.getQueryCache().getAll().length, 0) } }',
}

export async function countObjects(cdp) {
	const objectGroup = 'lifecycle-object-counts'
	const counts = {}
	for (const [kind, expression] of Object.entries(constructors)) {
		try {
			const proto = await cdp.send('Runtime.evaluate', { expression, objectGroup, silent: true })
			assert.ok(proto.result.objectId, `No prototype for ${kind}`)
			const { objects } = await cdp.send('Runtime.queryObjects', {
				prototypeObjectId: proto.result.objectId,
				objectGroup,
			})
			const list = await cdp.send('Runtime.callFunctionOn', {
				objectId: objects.objectId,
				functionDeclaration: count[kind] ?? 'function () { return this.length }',
				returnByValue: true,
				silent: true,
			})
			assert.ok(list.result.value !== undefined, `No object count for ${kind}`)
			counts[kind] = list.result.value
		} finally {
			await cdp.send('Runtime.releaseObjectGroup', { objectGroup })
		}
	}
	return counts
}
