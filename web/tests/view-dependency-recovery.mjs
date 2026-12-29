import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer as http, request } from 'node:http'
import { createServer as httpsServer } from 'node:https'
import { chromium, expect, firefox, webkit } from '@playwright/test'

const input = []
for await (const chunk of process.stdin) input.push(chunk)
const { upstream, roots, user, tls, engine, expected, scenario, language, project, task, public_path: publicPath, android_browser: androidBrowser } = JSON.parse(Buffer.concat(input))
const zh = language === 'zh-CN'
const text = (chinese, english) => zh ? chinese : english
const peer = new URL(upstream)
assert.equal(peer.hostname, '127.0.0.1')
assert.equal(peer.protocol, 'http:')
const browser = await { chromium, firefox, webkit }[engine].launch({ executablePath: process.env.BROWSER_PATH })
const embeddedAgent = androidBrowser === 'webview'
const nativeBridge = scenario === 'native-draft' && !androidBrowser
const singleWindow = nativeBridge || embeddedAgent
const userAgent = androidBrowser
	? 'Mozilla/5.0 (Linux; Android 14; Pixel 7' + (embeddedAgent ? '; wv) ' : ') ') +
		'AppleWebKit/537.36 (KHTML, like Gecko) ' + (embeddedAgent ? 'Version/4.0 ' : '') +
		'Chrome/132.0.0.0 Mobile Safari/537.36'
	: undefined
const certificates = tls ? { key: await readFile(tls.key), cert: await readFile(tls.cert) } : undefined

async function exercise(fault, check, { start = '/ai', writePaths = [] } = {}) {
	const target = roots[fault] && '/' + roots[fault]
	if (target) assert.match(target, /^\/assets\/[\w.-]+-[\w-]{8}\.js$/)
	const trace = { fault, target, methods: [], responses: [], documents: 0, writes: 0 }
	const relay = (incoming, outgoing) => {
		const method = incoming.method
		const address = incoming.url
		if (!address?.startsWith('/') || address.startsWith('//') || address.includes('\\')) {
			outgoing.writeHead(400).end()
			return
		}
		const url = new URL(address, upstream)
		if (url.origin !== upstream || incoming.headers.host !== new URL(base).host) {
			outgoing.writeHead(400).end()
			return
		}
		const permittedPost = method === 'POST' && ['/api/v2/login', '/api/v2/user/token/refresh', ...writePaths].includes(url.pathname)
		if (!['GET', 'HEAD'].includes(method) && !permittedPost) {
			trace.writes++
			outgoing.writeHead(405).end()
			return
		}
		const watched = url.pathname === target
		if (watched) trace.methods.push(method)
		if (watched && fault === 'dependency' && method === 'GET' && !trace.responses.length) {
			trace.responses.push('body disconnected')
			outgoing.writeHead(200, {
				'content-type': 'text/javascript',
				'content-length': '1024',
				'cache-control': 'no-store',
			})
			outgoing.write('/')
			setTimeout(() => outgoing.destroy(), 30)
			return
		}
		if (watched && fault !== 'dependency' && !trace.restored) {
			trace.responses.push(404)
			outgoing.writeHead(404, { 'cache-control': 'no-store' }).end()
			return
		}
		const headers = { ...incoming.headers, host: peer.host }
		if (headers.origin === base) headers.origin = upstream
		const forward = request(url, { method, headers }, (response) => {
			if (watched) trace.responses.push(response.statusCode)
			outgoing.writeHead(response.statusCode, response.headers)
			response.pipe(outgoing)
		})
		forward.on('error', () => outgoing.destroy())
		outgoing.on('close', () => forward.destroy())
		incoming.pipe(forward)
	}
	const server = certificates ? httpsServer(certificates, relay) : http(relay)
	server.listen(0, '127.0.0.1')
	await once(server, 'listening')
	const base = (certificates ? 'https' : 'http') + '://127.0.0.1:' + server.address().port
	const mobile = ['local-recovery', 'additional-recovery'].includes(scenario) || scenario === 'native-draft' && fault === 'note'
	const context = await browser.newContext({
		ignoreHTTPSErrors: !!certificates,
		serviceWorkers: 'block',
		locale: language,
		userAgent,
		viewport: { width: mobile ? 390 : 1366, height: 900 },
	})
	try {
		if (nativeBridge) await context.addInitScript(() => {
			const bridge = {
				postMessage(encoded) {
					const command = JSON.parse(encoded)
					// Simulate only the browser-facing bridge. The fault and
					// application document are from real HTTPS and Rust.
					queueMicrotask(() => bridge.onmessage?.({
						data: JSON.stringify({ id: command.id, ok: false, error: 'unavailable' }),
					}))
				},
			}
			window.AsteringNative = bridge
		})
		const signedIn = await context.request.post(base + '/api/v2/login', {
			data: { username: user.username, password: user.password },
		})
		assert.equal(signedIn.status(), 200)
		const page = await context.newPage()
		page.on('request', (req) => {
			if (req.resourceType() === 'document') trace.documents++
		})
		await page.goto(base + start, { waitUntil: 'domcontentloaded' })
		assert.equal(await page.evaluate(() => navigator.serviceWorker.controller), null)
		assert.equal(await page.evaluate(() => typeof window.AsteringNative?.postMessage === 'function'), nativeBridge)
		await check({ base, trace, context, page })
		assert.equal(trace.writes, 0)
		assert.equal(trace.documents, 1)
	} finally {
		console.log(JSON.stringify(trace))
		await context.close()
		server.closeAllConnections()
		await new Promise((resolve) => server.close(resolve))
	}
}

async function dropReceipt(page, paths, status) {
	const writes = []
	await page.route((url) => paths.includes(url.pathname), async (route) => {
		if (route.request().method() !== 'POST') return route.continue()
		const response = await route.fetch()
		assert.equal(response.status(), status)
		writes.push(await response.json())
		await route.abort('failed')
	})
	return writes
}

async function checkNewTab(page, link, url, panel, trace) {
	const shouldOffer = !singleWindow || expected === 'baseline'
	await expect(link).toHaveCount(shouldOffer ? 1 : 0)
	trace.newTabOffered = shouldOffer
	if (!singleWindow) {
		const [popup] = await Promise.all([page.waitForEvent('popup'), link.click()])
		await expect(popup).toHaveURL(url)
		assert.equal(await popup.evaluate(() => window.opener), null)
		await popup.close()
		await expect(panel).toBeVisible()
	}
}

async function checkQuickRecovery() {
	const endpoint = '/api/v2/projects/' + project.id + '/tasks/bulk'
	const writePaths = [endpoint, endpoint + '/with-receipt']
	await exercise('quick', async ({ page, trace }) => {
		const writes = await dropReceipt(page, writePaths, 201)
		await page.locator('[data-add]').filter({ visible: true }).first().click()
		const input = page.locator('.composer textarea').filter({ visible: true })
		const original = 'One recovery example\n  Nested recovery example'
		await input.fill(original)
		await input.press('Control+Enter')
		const review = page.getByRole('dialog', { name: 'Review quick entry', exact: true })
		await review.getByRole('button', { name: /^Create/ }).click()
		await expect(review.getByRole('alert')).toContainText('Unconfirmed creation')
		await checkNewTab(page, review.getByRole('link', { name: /Check project in a new tab/ }),
			new RegExp(`/projects/${project.id}(?:/\\d+)?$`), review, trace)
		if (singleWindow && expected === 'candidate') {
			await expect(review).toContainText('Keep this screen open and check these projects in a browser.')
			await expect(review.getByText('Recovery test project', { exact: true }).last()).toBeVisible()
		}
		await review.getByRole('button', { name: 'End recovery', exact: true }).click()
		const confirm = page.getByRole('dialog', { name: 'End this recovery', exact: true })
		await expect(confirm.getByRole('textbox')).toHaveValue(original)
		assert.equal(writes.length, 1)
		assert.equal(writes[0].tasks.length, 2)
		assert.equal(new Set(writes[0].tasks.map(({ id }) => id)).size, 2)
		trace.draftRetained = true
		trace.acceptedWrites = writes.length
	}, { start: `/projects/${project.id}/${project.board}`, writePaths })
}

async function checkDriveRecovery() {
	const writePaths = ['/api/v2/drive/files']
	await exercise('drive', async ({ page, trace }) => {
		const writes = await dropReceipt(page, writePaths, 200)
		const name = 'recovery-example.txt'
		await page.locator('.drive-ui.browser input[type=file]').setInputFiles({
			name, mimeType: 'text/plain', buffer: Buffer.from('A receipt lost after write.'),
		})
		const dialog = page.getByRole('dialog', { name: 'Upload to Drive', exact: true })
		await dialog.getByRole('button', { name: 'Start upload', exact: true }).click()
		const item = dialog.getByRole('listitem').filter({ hasText: name })
		await expect(item).toContainText('No reliable receipt.')
		await dialog.getByRole('button', { name: 'Check Drive for these files', exact: true }).click()
		await expect(item).toContainText('These matches do not confirm this upload.')
		const id = writes[0]?.file_id
		assert.ok(Number.isInteger(id))
		await expect(item).toContainText('#' + id)
		await checkNewTab(page, item.getByRole('link', { name: `Open file #${id} in a new tab`, exact: true }),
			new RegExp(`/drive\\?file=${id}$`), dialog, trace)
		if (singleWindow && expected === 'candidate') {
			await expect(item).toContainText('Keep this upload open and check these file IDs in Drive in a browser.')
		}
		await expect(item.getByRole('button', { name: 'Upload this file again anyway', exact: true })).toBeVisible()
		assert.equal(writes.length, 1)
		trace.localFileRetained = true
		trace.acceptedWrites = writes.length
	}, { start: '/drive', writePaths })
}

async function checkProjectRecovery() {
	const writePaths = ['/api/v2/projects']
	await exercise('project-form', async ({ page, trace }) => {
		const writes = await dropReceipt(page, writePaths, 201)
		const dialog = page.getByRole('dialog', { name: 'Create project', exact: true })
		const title = 'Unconfirmed training project'
		await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(title)
		await dialog.getByRole('button', { name: 'Create and open', exact: true }).click()
		await dialog.getByRole('button', { name: 'Check the project list', exact: true }).click()
		const id = writes[0]?.id
		assert.ok(Number.isInteger(id))
		await expect(dialog.getByRole('listitem')).toContainText(`${title} · #${id}`)
		await checkNewTab(page, dialog.getByRole('link', { name: `${title} · #${id}`, exact: true }),
			new RegExp(`/projects/${id}/[0-9]+$`), dialog, trace)
		if (singleWindow && expected === 'candidate') {
			await expect(dialog).toContainText('Keep this form open and check these projects in a browser.')
		}
		await expect(dialog.getByRole('button', { name: 'Create and open', exact: true })).toHaveCount(0)
		assert.equal(writes.length, 1)
		trace.acceptedWrites = writes.length
	}, { start: '/projects/new', writePaths })
}

async function checkCopyRecovery() {
	const writePaths = [`/api/v2/tasks/${task}/duplicate`]
	await exercise('task-copy', async ({ page, trace }) => {
		const writes = await dropReceipt(page, writePaths, 201)
		await page.getByRole('button', { name: 'Duplicate task', exact: true }).click()
		const dialog = page.getByRole('dialog', { name: 'Duplicate this task?', exact: true })
		const submit = dialog.getByRole('button', { name: 'Duplicate', exact: true })
		await submit.click()
		await dialog.getByRole('button', { name: 'Check for copies', exact: true }).click()
		const { title, id } = writes[0].duplicated_task
		await expect(dialog.getByRole('listitem')).toContainText(`${title} · #${id}`)
		await checkNewTab(page, dialog.getByRole('link', { name: `${title} · #${id}`, exact: true }),
			new RegExp(`/tasks/${id}$`), dialog, trace)
		if (singleWindow && expected === 'candidate') {
			await expect(dialog).toContainText('Keep this task open and check these copies by ID in a browser.')
		}
		await expect(submit).toBeDisabled()
		assert.equal(writes.length, 1)
		trace.acceptedWrites = writes.length
	}, { start: `/tasks/${task}`, writePaths })
}

async function checkPublicationDraft() {
	await exercise('showcase', async ({ base, page, trace }) => {
		const editor = page.locator('.showcase-editor')
		const title = editor.getByRole('textbox', { name: 'Page title', exact: true })
		const visit = editor.getByRole('link', { name: 'Visit', exact: true })
		const json = editor.getByRole('link', { name: 'JSON', exact: true })
		await expect(visit).toHaveAttribute('href', base + publicPath)
		const publishedTitle = await title.inputValue()
		const draft = 'Retain the unpublished draft.'
		await title.fill(draft)
		await expect(editor.getByText('Unsaved', { exact: true })).toBeVisible()
		await checkNewTab(page, visit, base + publicPath, editor, trace)
		if (singleWindow && expected === 'candidate') {
			await expect(json).toHaveCount(0)
			await page.evaluate(() => {
				Object.defineProperty(navigator.clipboard, 'writeText', {
					value: () => Promise.reject(new Error('Unavailable clipboard in this browser fixture')),
				})
			})
			await editor.getByRole('button', { name: 'Copy public URL', exact: true }).click()
			await expect(editor.getByRole('textbox', { name: 'Public address to copy', exact: true })).toHaveValue(base + publicPath)
		}
		await expect(title).toHaveValue(draft)
		await title.fill(publishedTitle)
		await expect(visit).toHaveAttribute('href', base + publicPath)
		await expect(json).toBeVisible()
		trace.draftRetained = true
		trace.cleanLinksRestored = true
	}, { start: '/user/settings/showcase' })
}

try {
	if (scenario === 'additional-recovery') {
		assert.ok(androidBrowser)
		await checkProjectRecovery()
		await checkCopyRecovery()
		await checkPublicationDraft()
	} else if (scenario === 'local-recovery') {
		assert.ok(androidBrowser)
		await checkQuickRecovery()
		await checkDriveRecovery()
	} else if (scenario === 'receipts') {
		await exercise('dependency', async ({ page, trace }) => {
			const composer = page.getByRole('textbox', { name: text('发送消息', 'Message Arona'), exact: true })
			const error = page.locator('[data-module-issue]')
			if (expected === 'baseline') {
				await expect(error).toBeVisible()
				trace.issue = true
				assert.deepEqual(trace.responses, ['body disconnected'])
			} else {
				await expect(composer).toBeVisible()
				await composer.fill('The conversation is editable.')
				trace.editable = true
				assert.deepEqual(trace.methods, [])
			}
		})
	} else {
		await exercise('models', async ({ trace, context, page }) => {
			const composer = page.getByRole('textbox', { name: text('发送消息', 'Message Arona'), exact: true })
			const unsent = 'Retain the original tab draft.'
			await composer.fill(unsent)
			await page.getByRole('button', { name: text('账户与显示', 'Account and display'), exact: true }).click()
			await page.getByRole('button', { name: text('模型与共享', 'Models & sharing'), exact: true }).click()
			const pane = page.locator('[data-module-issue]')
			await expect(pane).toBeVisible()
			if (singleWindow && expected === 'candidate') {
				await expect(pane).toContainText(text(
					'保存当前内容后，可以手动刷新。',
					'Save any unfinished work before reloading.',
				))
			}
			await pane.getByRole('button', { name: text('刷新此页面', 'Reload this page'), exact: true }).press('Enter')
			await expect(pane).toContainText(text('还有未处理的内容', 'unfinished work'))
			assert.ok(trace.responses.length && trace.responses.every((status) => status === 404))
			const link = pane.getByRole('link', { name: text('在新标签页打开', 'Open in a new tab'), exact: true })
			trace.newTabOffered = await link.count() === 1
			if (singleWindow && expected === 'candidate') {
				await expect(link).toHaveCount(0)
			} else {
				await expect(link).toBeVisible()
				assert.equal(await link.getAttribute('rel'), 'noopener noreferrer')
				if (!singleWindow) {
					trace.restored = true
					const [newPage] = await Promise.all([context.waitForEvent('page'), link.click()])
					await newPage.waitForLoadState('domcontentloaded')
					assert.deepEqual(await newPage.evaluate(() => [window.opener, document.referrer]), [null, ''])
					await newPage.close()
				}
			}
			await page.goBack()
			await expect(composer).toHaveValue(unsent)
			trace.draftRetained = true
		})
		if (scenario === 'native-draft') await exercise('note', async ({ page, trace }) => {
			const composer = page.getByRole('textbox', { name: text('发送消息', 'Message Arona'), exact: true })
			const unsent = 'Keep this draft when the next page stalls.'
			await composer.fill(unsent)
			await page.getByRole('button', { name: text('打开导航', 'Open navigation'), exact: true }).click()
			await page.getByRole('dialog', { name: text('导航', 'Navigation') }).getByRole('link', { name: text('笔记', 'Notes'), exact: true }).click()
			const retry = page.getByRole('button', { name: text('重试打开页面', 'Retry navigation'), exact: true })
			await expect(retry).toBeVisible()
			await retry.press('Enter')
			const keep = page.getByRole('button', { name: text('保留草稿并刷新…', 'Reload with draft…'), exact: true })
			await expect(keep).toBeVisible()
			const link = page.getByRole('link', { name: text('新标签页打开', 'Open in new tab'), exact: true })
			trace.newTabOffered = await link.count() === 1
			await expect(link).toHaveCount(singleWindow && expected === 'candidate' ? 0 : 1)
			await page.getByRole('button', { name: text('留在此页', 'Stay here'), exact: true }).press('Enter')
			await expect(composer).toHaveValue(unsent)
			trace.draftRetained = true
		})
	}
} finally {
	await browser.close()
}
