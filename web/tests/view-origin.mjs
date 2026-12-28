/**
 * Faults must reach the production service worker's own fetch(). Routing at
 * the page level would either miss those or hit only some of the browsers.
 * Use a disposable loopback HTTP origin with exactly one fixed lab upstream.
 */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:http'

export async function viewOrigin(target, build) {
	assert.match(target, /^http:\/\/127\.0\.0\.1:\d+$/)
	assert.match(process.env.LAB_DATABASE, /^rehearsal_[0-9a-f]{12}_b$/)
	assert.ok(!process.env.DATABASE_URL)
	const upstream = new URL(target)
	const open = new Set()
	const remember = (socket) => {
		open.add(socket)
		socket.on('error', () => socket.destroy())
		socket.once('close', () => open.delete(socket))
	}
	let stage
	const server = createServer()
	server.on('connection', remember)
	server.listen(0, '127.0.0.1')
	await once(server, 'listening')
	const origin = 'http://127.0.0.1:' + server.address().port
	const allowed = (req) => 'http://' + req.headers.host === origin && /^\/(?!\/)/.test(req.url)
	function forward(req) {
		const headers = { ...req.headers, host: upstream.host }
		if (headers.origin === origin) headers.origin = target
		return request({
			hostname: '127.0.0.1',
			port: upstream.port,
			path: req.url,
			method: req.method,
			headers,
			agent: false,
		})
	}
	server.on('request', (req, res) => {
		if (!allowed(req)) return res.writeHead(403).end()
		const path = req.url.split('?', 1)[0]
		if (build && req.method === 'GET' && (path === '/sw.js' || path === '/web-version.json')) {
			const body = path === '/sw.js' ? build.worker : build.marker
			if (body) {
				res.writeHead(200, {
					'cache-control': 'no-store',
					'content-type': path === '/sw.js' ? 'text/javascript' : 'application/json',
				})
				return res.end(body)
			}
		}
		if (req.method === 'GET' && stage?.match.test(path)) {
			stage.hits++
			if (stage.hits <= stage.unavailable) {
				res.writeHead(503, { 'cache-control': 'no-store', 'content-type': 'text/plain' })
				return res.end('Isolated asset outage')
			}
		}
		const client = forward(req)
		client.on('error', () => res.destroy())
		client.on('response', (result) => {
			res.writeHead(result.statusCode, result.headers)
			result.on('error', () => res.destroy())
			result.pipe(res)
		})
		res.on('close', () => client.destroy())
		req.pipe(client)
	})
	server.on('upgrade', (req, local, head) => {
		if (!allowed(req) || req.headers.upgrade?.toLowerCase() !== 'websocket') return local.destroy()
		const client = forward(req)
		client.on('error', () => local.destroy())
		client.on('response', (result) => {
			result.destroy()
			local.destroy()
		})
		client.on('upgrade', (result, remote, initial) => {
			remember(remote)
			local.once('close', () => remote.destroy())
			remote.once('close', () => local.destroy())
			local.write('HTTP/1.1 101 Switching Protocols\r\n')
			for (let i = 0; i < result.rawHeaders.length; i += 2)
				local.write(result.rawHeaders[i] + ': ' + result.rawHeaders[i + 1] + '\r\n')
			local.write('\r\n')
			if (head.length) remote.write(head)
			if (initial.length) local.write(initial)
			local.pipe(remote).pipe(local)
		})
		client.end()
	})
	return {
		origin,
		fail(match, unavailable) {
			stage = { match, unavailable, hits: 0 }
			return stage
		},
		close() {
			server.close()
			for (const socket of open) socket.destroy()
		},
	}
}
