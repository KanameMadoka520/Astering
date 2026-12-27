import { expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const folder = process.env.ASTERING_TEST_GATE
export function accountCertificates() {
	// The Rust fixture owns and deletes this directory. The ephemeral test
	// certificate is accepted only by the two isolated Playwright contexts.
	execFileSync(
		'openssl',
		[
			'req',
			'-x509',
			'-newkey',
			'rsa:2048',
			'-nodes',
			'-keyout',
			'test.key',
			'-out',
			'test.pem',
			'-days',
			'1',
			'-subj',
			'/CN=localhost',
			'-addext',
			'subjectAltName=IP:127.0.0.1',
		],
		{ cwd: folder, stdio: 'ignore' },
	)
	return { key: readFileSync(join(folder, 'test.key')), cert: readFileSync(join(folder, 'test.pem')) }
}
async function entered(name, body = 'ready') {
	await expect
		.poll(() => existsSync(join(folder, name)) && readFileSync(join(folder, name), 'utf8') === body, {
			timeout: 16000,
		})
		.toBe(true)
}
const release = (name) => writeFileSync(join(folder, name + '.continue'), 'ok', { flag: 'wx' })
const editor = (page) => page.locator('.ar-composer textarea')
const send = (page) => page.locator('.ar-send')
async function login(page, user, password) {
	await page.locator('input[autocomplete=username]').fill(user)
	await page.locator('#password').fill(password)
	await page.locator('button[type=submit]').click()
	await page.locator('.identity').waitFor({ state: 'attached' })
}
async function assist(page, mcp = false) {
	await page.locator('.ar-profile').click()
	const menu = page.locator('.ar-config[open]')
	const profiles = menu.locator('select').first()
	for (const id of ['plan', 'ask', 'assist']) await profiles.selectOption(id)
	if (mcp) {
		await menu.getByRole('button', { name: /MCP/ }).click()
		await menu.locator('label').filter({ hasText: 'Synthetic outlet' }).locator('input').check()
	}
	await menu.locator('button.solid').click()
}
async function challenge(page, base, message, mcp = false) {
	await page.goto(base + 'ai')
	await expect(page.locator('[data-cue="create"]')).toBeEnabled()
	if (message !== 'gate-send') await assist(page, mcp)
	await editor(page).fill(message)
	const request = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/messages'))
	await send(page).click()
	const posted = await request,
		policy = posted.postDataJSON()
	assert.equal(policy.message, message)
	const headers = posted.headers()
	assert.match(headers['x-astering-settings-version'], /^[0-9a-f]{64}$/)
	if (mcp) {
		const remote = JSON.parse(headers['x-astering-mcp-revisions'])
		assert.equal(remote.length, 1)
		assert.equal(remote[0][0], policy.mcp_server_ids[0])
		assert.match(remote[0][1], /^[0-9a-f-]{36}$/)
	}
	if (message === 'gate-send') assert.equal(policy.mode, 'read')
	else {
		assert.equal(policy.mode, 'write')
		assert.equal(policy.approval, 'smart')
	}
	assert.equal(policy.mcp_server_ids?.length ?? 0, mcp ? 1 : 0)
	if (message === 'gate-revoke') assert.ok(policy.connection_id.startsWith('shared-'))
	else assert.equal(policy.connection_id, 'only')
	return new URL(posted.url()).pathname.split('/').at(-2)
}
async function reread(page, base, id) {
	const url = '/api/v2/ai/conversations/' + id
	const response = page.waitForResponse(
		(r) => new URL(r.url()).pathname === url && r.request().method() === 'GET',
	)
	await page.goto(base + 'ai?chat=' + id)
	const r = await response
	return { code: r.status(), body: r.ok() ? await r.json() : null }
}
async function terminal(page, base, id, expected) {
	let current
	await expect
		.poll(
			async () => {
				const record = await reread(page, base, id)
				assert.equal(record.code, 200)
				current = record.body.turns.at(-1)
				return current?.status
			},
			{ timeout: 17000 },
		)
		.toBe(expected)
	return current
}
async function setupMcp(page, base) {
	await page.goto(base + 'user/settings/ai')
	const panel = page.locator('.ar-settings')
	await panel.locator('[data-mcp-tab]').click()
	await page.locator('[data-mcp-add]').click()
	const box = panel.locator('dialog[open]')
	await box.locator('[data-mcp-name]').fill('Synthetic outlet')
	await box.locator('[data-mcp-url]').fill('https://remote.invalid/mcp')
	await box.locator('[data-mcp-key]').fill('isolated')
	await box.locator('[data-mcp-reads]').fill('inspect')
	await box.locator('input[type=checkbox]').first().check()
	await box.locator('[data-mcp-save]').click()
	const profile = panel.locator('article').filter({ hasText: 'Synthetic outlet' })
	await profile.waitFor()
	return async (rename = false) => {
		if (rename) {
			await profile.locator('button').first().click()
			await box.locator('[data-mcp-name]').fill('Synthetic outlet II')
			await box.locator('[data-mcp-save]').click()
			await expect(profile).toContainText('Synthetic outlet II')
			return
		}
		await profile.locator('button').last().click()
		await box.locator('footer button').last().click()
		await expect(profile).toHaveCount(0)
	}
}
export async function isolate({ p, base, browser, options, shot, name, password, voice }) {
	assert.equal(new URL(base).protocol, 'https:')
	const owner = await browser.newContext(options)
	const active = p.context()
	const tab = async (context = active) => {
		const child = await context.newPage()
		child.setDefaultTimeout(16000)
		return child
	}
	const supervisor = await tab(owner)
	const identity = await tab()
	const sendView = await tab(),
		toolView = await tab(),
		upload = await tab()
	const pages = [p, sendView, toolView, upload]
	const all = [...pages, identity]
	const posts = []
	identity.on('requestfailed', (request) => {
		const path = new URL(request.url()).pathname
		if (['/api/v2/user', '/api/v2/login', '/api/v2/user/token/refresh'].includes(path))
			console.log('identity transport failure', path, request.failure()?.errorText?.slice(0, 72))
	})
	for (const page of all)
		page.on('request', (r) => {
			if (r.method() === 'POST' && r.url().endsWith('/messages')) posts.push(r.postDataJSON().message)
		})
	let allowUpload
	const pending = new Promise((resolve) => {
		allowUpload = resolve
	})
	try {
		await supervisor.goto(base)
		await login(supervisor, 'synthetic-reader', password)
		await identity.goto(base)
		await expect(identity.locator('.identity')).toBeVisible()
		console.log('account fixture ready', name)
		await p.goto(base + 'ai')
		await expect(p.locator('[data-cue="create"]')).toBeEnabled()
		await editor(p).fill('A-private-draft')
		const sending = await challenge(sendView, base, 'gate-send')
		await entered('send')
		const running = await challenge(toolView, base, 'gate-tool')
		await entered('tool', '71')
		await upload.goto(base + 'ai')
		await editor(upload).fill('A-private-transfer')
		let stored = '',
			accepted = 0
		// WebKit drops multipart bytes when replaying route.fetch(). Keep the
		// browser's original POST intact and hold only delivery to the composer.
		await upload.exposeFunction('holdAttachmentReceipt', async (id, status) => {
			assert.equal(status, 201)
			stored = id
			accepted++
			await pending
		})
		await upload.evaluate(() => {
			const send = XMLHttpRequest.prototype.send
			XMLHttpRequest.prototype.send = function (...args) {
				const done = this.onload
				if (done)
					this.onload = async (e) => {
						const path = new URL(this.responseURL).pathname
						const match = path.match(/\/ai\/conversations\/([^/]+)\/attachments$/)
						if (match) await window.holdAttachmentReceipt(match[1], this.status)
						done.call(this, e)
					}
				return send.apply(this, args)
			}
		})
		await upload.locator('.ar-draft input[type=file]').setInputFiles({
			name: 'A-private-file.txt',
			mimeType: 'text/plain',
			buffer: Buffer.from('held transfer'),
		})
		await upload.locator('.ar-modal[open] button.solid').click()
		await expect.poll(() => accepted, { timeout: 11000 }).toBe(1)
		await p.bringToFront()
		await p.locator('.ar-composer button:has(.lucide-mic)').click()
		await p.locator('.voice-unit .v-mode button').nth(1).click()
		assert.ok(
			await p.evaluate(
				() => !!window.__testMicrophone && navigator.mediaDevices.getUserMedia === window.__testMicrophone,
			),
		)
		await p.locator('.voice-unit .v-start').click()
		try {
			await expect(p.locator('.v-heard')).toContainText('合成', { timeout: 9500 })
		} catch (error) {
			console.log(
				'test recorder state',
				await p.evaluate(() => ({
					secure: window.isSecureContext,
					visible: document.visibilityState,
					track: window.__syntheticTrack?.readyState ?? 'absent',
				})),
				voice.started(),
			)
			throw error
		}
		assert.equal(voice.started(), 1)
		assert.equal(await p.evaluate(() => window.__syntheticTrack?.readyState), 'live')
		console.log('active ASR, pending response, held upload and committed tool before switch', name)
		await identity.bringToFront()
		await identity.locator('.identity').click()
		await identity.getByText('记住此账号并切换').click()
		for (const page of all) await expect(page.locator('#password')).toBeVisible({ timeout: 15000 })
		await expect.poll(() => p.evaluate(() => window.__syntheticTrack?.readyState)).toBe('ended')
		await login(identity, 'synthetic-member', process.env.ASTERING_SECOND_PASSWORD)
		await identity.goto(base + 'ai')
		await expect(identity.locator('[data-cue="create"]')).toBeEnabled()
		await editor(identity).fill('B-public-draft')
		release('send')
		release('tool')
		allowUpload()
		const complete = await terminal(supervisor, base, sending, 'completed')
		assert.equal(complete.result.reply, 'A-private-finished')
		const tool = await terminal(supervisor, base, running, 'completed')
		assert.equal(tool.result.operations.length, 1)
		assert.equal(tool.result.operations[0].status, 'succeeded')
		const attached = await reread(supervisor, base, stored)
		assert.equal(attached.body.draft_attachments.length, 1)
		assert.equal(attached.body.draft_attachments[0].name, 'A-private-file.txt')
		assert.equal(accepted, 1)
		await expect(editor(identity)).toHaveValue('B-public-draft')
		assert.deepEqual(posts, ['gate-send', 'gate-tool'])
		for (const page of all) {
			const visible = await page.locator('body').innerText()
			assert.ok(!/A-private|gate-tool|gate-send|合成听写/.test(visible))
			assert.ok(
				!(await page
					.locator('textarea')
					.evaluateAll((nodes) => nodes.some((x) => x.value.includes('A-private')))),
			)
		}
		await shot(identity, name + '-switched')
		for (const id of [sending, running, stored]) {
			const result = await reread(upload, base, id)
			assert.equal(result.code, 404)
		}
		console.log(
			'remember/switch, released microphone, discarded late A responses, A-only durable effects and three denied direct reads',
			name,
		)
		await supervisor.goto(base + 'user/settings/ai')
		const panel = supervisor.locator('.ar-settings')
		await panel.locator('[data-arona-connection=only] [data-share]').click()
		const box = panel.locator('dialog[open]')
		await expect(box.locator('[data-revoke]')).toBeVisible()
		const borrowing = await challenge(identity, base, 'gate-revoke')
		await entered('revoke')
		await box.locator('[data-revoke]').click()
		await box.locator('[data-confirm-share]').click()
		await expect(box.locator('[data-revoke]')).toHaveCount(0)
		release('revoke')
		const revoked = await terminal(identity, base, borrowing, 'failed')
		assert.equal(revoked.result.error_code, 'CONNECTION_UNAVAILABLE')
		assert.equal(revoked.result.operations?.length ?? 0, 0)
		await expect(identity.locator('.ar-draft')).toContainText('暂无可用模型')
		await expect(identity.locator('.ar-send:enabled')).toHaveCount(0)
		await expect(identity.locator('.ar-draft .ar-waiting button').filter({ hasText: '重试' })).toHaveCount(0)
		await expect(identity.locator('.ar-viewport .ar-warning')).toContainText('共享')
		console.log('revoked shared model during inference, no tool or fallback', name)
		const remove = await setupMcp(supervisor, base)
		const another = await tab(owner)
		await another.goto(base + 'ai')
		await expect(another.locator('[data-cue="create"]')).toBeEnabled()
		await assist(another, true)
		await editor(another).fill('gate-mcp')
		await remove(true)
		const fail = another.waitForResponse(
			(r) => r.request().method() === 'POST' && r.url().endsWith('/messages'),
		)
		await send(another).click()
		const changed = await fail
		assert.equal(changed.status(), 409)
		assert.equal((await changed.json()).detail, 'mcp_selection_changed')
		await expect(another.locator('.ar-draft .ar-warning')).toContainText('MCP')
		await expect(editor(another)).toHaveValue('gate-mcp')
		assert.equal(existsSync(join(folder, 'mcp')), false)
		const staleRequest = changed.request()
		const oldStamp = staleRequest.headers()['x-astering-mcp-revisions']
		assert.equal(JSON.parse(oldStamp).length, 1)
		await another.locator('.ar-profile').click()
		const popover = another.locator('.ar-config[open]')
		const toggle = popover.locator('[data-mcp-pick]')
		if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
		const row = popover.locator('label').filter({ hasText: 'Synthetic outlet II' }).locator('input')
		await expect(popover.locator('[data-changed-mcp]')).toBeVisible()
		await row.uncheck()
		await row.check()
		await expect(popover.locator('[data-changed-mcp]')).toHaveCount(0)
		await popover.locator('button.solid').click()
		const next = another.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/messages'))
		await send(another).click()
		const confirmed = await next
		assert.equal(confirmed.url(), staleRequest.url())
		assert.deepEqual(confirmed.postDataJSON(), staleRequest.postDataJSON())
		assert.notEqual(oldStamp, confirmed.headers()['x-astering-mcp-revisions'])
		const mcp = new URL(confirmed.url()).pathname.split('/').at(-2)
		await entered('mcp')
		await remove()
		release('mcp')
		const stopped = await terminal(another, base, mcp, 'failed')
		assert.equal(stopped.result.error_code, 'MCP_CONNECTION_CHANGED')
		assert.equal(stopped.result.operations?.length ?? 0, 0)
		await expect(another.locator('.ar-viewport .ar-warning')).toContainText('MCP')
		await expect(another.locator('.ar-draft .ar-waiting button').filter({ hasText: '重试' })).toHaveCount(0)
		assert.deepEqual(posts, ['gate-send', 'gate-tool', 'gate-revoke'])
		for (const key of ['duplicate', 'unexpected-write', 'unexpected-plan'])
			assert.ok(!existsSync(join(folder, key)), key)
		console.log(
			'rapid preset changes, selected MCP removed before tool authorization, no duplicate execution',
			name,
		)
	} catch (e) {
		for (const [i, page] of [...all, ...owner.pages()].entries())
			await page
				.screenshot({
					path:
						'../server/target/conversations-browser/' +
						process.env.ENGINE +
						'/' +
						name +
						'-switch-fail-' +
						i +
						'.png',
				})
				.catch(() => {})
		throw e
	} finally {
		allowUpload()
		await owner.close()
		for (const page of all) if (page !== p) await page.close()
	}
}
