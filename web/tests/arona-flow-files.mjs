import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect } from '@playwright/test'

const { base, users, evidence, engine } = JSON.parse(await readFile('/dev/stdin', 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
const image = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nGOQqV5GU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAOZ69D1JDQfDAAAAAElFTkSuQmCC',
	'base64',
)
const file = { name: 'survey.png', mimeType: 'image/png', buffer: image }
const root = '/api/v2'
const chats = `${root}/ai/conversations`
const library = `${root}/drive/files`
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})

async function login(context, user) {
	const result = await context.request.post(root + '/login', {
		data: { username: user.username, password: user.password },
	})
	assert.equal(result.status(), 200)
	const { token } = await result.json()
	return { Authorization: `Bearer ${token}` }
}

async function json(response, status = 200) {
	assert.equal(response.status(), status, new URL(response.url()).pathname)
	return response.json()
}

async function exportMenu(page, width) {
	if (width < 760) {
		await page.getByRole('button', { name: 'Manage conversation' }).click()
		return page.locator('.ar-modal[open]').getByRole('button', { name: 'Export', exact: true }).click()
	}
	return page.getByRole('button', { name: 'Export', exact: true }).click()
}

async function pdf(page, width) {
	await exportMenu(page, width)
	await page.getByRole('button', { name: 'Print or save as PDF' }).click()
	await page.waitForFunction(() => window.aronaPrintReady)
	const frame = page.frameLocator('iframe[title="Print conversation"]')
	await expect(frame.locator('h1')).toHaveText('Survey export')
	await expect(frame.locator('img')).toHaveAttribute('alt', file.name)
	assert.equal(await frame.locator('img').evaluate((node) => node.naturalWidth), 32)
	if (engine !== 'chromium') return
	// Playwright prints its main document. Adopt the prepared, script-free
	// print document in this test so the real Chromium PDF backend sees it.
	await page.evaluate(() => {
		const print = document.querySelector('iframe[title="Print conversation"]')
		const content = print.contentDocument.body.cloneNode(true)
		document.body.replaceChildren(...content.childNodes)
	})
	await page.waitForFunction(() => document.images[0]?.naturalWidth === 32)
	await page.pdf({ path: join(evidence, `files-${width}.pdf`), preferCSSPageSize: true })
}

async function files(width, user, otherUser) {
	const context = await browser.newContext({
		baseURL: base,
		viewport: { width, height: 900 },
		locale: 'en',
		// WebKit does not let Playwright intercept requests from service workers.
		serviceWorkers: 'block',
	})
	const outsider = await browser.newContext({ baseURL: base })
	const page = await context.newPage()
	page.setDefaultTimeout(9000)
	const issues = []
	const responses = []
	page.on('pageerror', (error) => issues.push(error.name))
	page.on('response', (response) => {
		const url = new URL(response.url())
		if (response.status() >= 400 && url.origin === base) responses.push([url.pathname, response.status()])
	})
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		if (url.origin === base || ['data:', 'blob:'].includes(url.protocol)) return route.fallback()
		issues.push('external request')
		return route.abort()
	})
	await page.addInitScript((uid) => {
		for (const suffix of ['auto', 'zh-CN', 'en'])
			localStorage.setItem(`astering.ui.person.${uid}.lang.${suffix}`, 'en')
		const append = HTMLBodyElement.prototype.append
		HTMLBodyElement.prototype.append = function (...nodes) {
			append.apply(this, nodes)
			for (const node of nodes) {
				if (node instanceof HTMLIFrameElement && node.title === 'Print conversation')
					node.contentWindow.print = () => {
						window.aronaPrintReady = true
					}
			}
		}
	}, user.uid)
	try {
		const headers = await login(context, user)
		const otherHeaders = await login(outsider, otherUser)
		const connection = await context.request.post(root + '/ai/settings', {
			headers,
			data: {
				assistant: 'fixture',
				connections: [
					{
						id: 'fixture',
						name: 'Local fixture',
						kind: 'chat',
						protocol: 'openai-chat',
						base_url: 'https://127.0.0.1:1/v1',
						model: 'fixture',
						input_types: ['text', 'image'],
					},
				],
			},
		})
		assert.equal(connection.status(), 200)
		const chat = await json(
			await context.request.post(chats, { headers, data: { title: 'Survey export' } }),
			201,
		)
		const remote = await json(await context.request.post(library, { headers, multipart: { file } }))
		const path = `${chats}/${chat.id}`
		const attach = (
			await outsider.request.post(`${path}/attachments/from-drive`, {
				headers: otherHeaders,
				data: { file_id: remote.file_id },
			})
		).status()
		assert.ok([403, 404].includes(attach))
		let reads = 0
		let releaseRetry = () => {}
		const retryGate = new Promise((resolve) => {
			releaseRetry = resolve
		})
		const attachment = new RegExp(`${path}/attachments/[a-f0-9]{64}$`)
		await page.route(attachment, async (route) => {
			reads++
			if (reads === 1) return route.fulfill({ status: 503, json: { message: 'Synthetic preview outage' } })
			if (reads === 2) await retryGate
			return route.fallback()
		})
		const document = await page.goto(`${base}/ai?chat=${chat.id}`, { waitUntil: 'domcontentloaded' })
		assert.equal(document.status(), 200)
		const loginForm = page.locator('input[autocomplete=username]')
		try {
			await loginForm.or(page.locator('.ar-composer textarea')).waitFor()
		} catch (error) {
			const markers = await page.evaluate(() => ({
				path: location.pathname,
				app: Boolean(document.querySelector('#app')),
				arona: Boolean(document.querySelector('.ar-app')),
				lang: document.documentElement.lang,
				alerts: document.querySelectorAll('[role=alert]').length,
			}))
			console.log('Page markers', markers, responses, issues)
			await page.screenshot({ path: join(evidence, `setup-${width}.png`) })
			throw error
		}
		if (await loginForm.isVisible()) {
			await loginForm.fill(user.username)
			await page.locator('#password').fill(user.password)
			await page.locator('button[type=submit]').click()
		}
		const field = page.getByRole('textbox', { name: 'Message Arona' })
		await field.fill('Private in-memory draft')
		const menu = page.getByRole('button', { name: 'Attach', exact: true })
		const upload = page.getByRole('menuitem', { name: 'Upload from this device' })
		const drive = page.getByRole('menuitem', { name: 'Choose from Drive' })
		await menu.focus()
		await page.keyboard.press('Enter')
		await expect(upload).toBeFocused()
		await page.keyboard.press('ArrowDown')
		await expect(drive).toBeFocused()
		await page.keyboard.press('Escape')
		await expect(menu).toBeFocused()
		await expect(drive).toHaveCount(0)
		if (width < 760) {
			await menu.click()
			await drive.click()
		} else {
			await page.keyboard.press('ArrowUp')
			await expect(drive).toBeFocused()
			await page.keyboard.press('Enter')
		}
		const picker = page.getByRole('dialog', { name: 'Choose from Drive' })
		await picker.getByRole('button', { name: file.name, exact: true }).click()
		await picker.getByRole('button', { name: 'Use selection', exact: true }).click()
		await expect(picker).toBeHidden()
		await expect(field).toHaveValue('Private in-memory draft')
		const card = page.locator('.ar-draft .ar-file').filter({ hasText: file.name })
		await expect(card).toBeVisible()
		await card.scrollIntoViewIfNeeded()
		await expect(card.getByRole('alert')).toHaveText('Could not load attachment')
		const retry = card.getByRole('button', { name: 'Retry attachment' })
		await retry.focus()
		await page.keyboard.press('Enter')
		await expect(card.getByRole('status')).toHaveText('Loading…')
		await expect(retry).toBeFocused()
		releaseRetry()
		const preview = card.getByRole('button', { name: 'Preview image' })
		await expect(preview).toBeFocused()
		await expect(preview.locator('img')).toBeVisible()
		await expect(card.getByRole('alert')).toHaveCount(0)
		await expect(card).toContainText('In Drive')
		assert.equal(reads, 2)
		await page.keyboard.press('Enter')
		await expect(page.getByRole('dialog', { name: file.name })).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(preview).toBeFocused()
		const record = await json(await context.request.get(path, { headers }))
		assert.equal(record.draft_attachments.length, 1)
		const [attached] = record.draft_attachments
		assert.equal(attached.drive_file_id, remote.file_id)
		const denied = await outsider.request.get(`${path}/attachments/${attached.id}`, { headers: otherHeaders })
		assert.ok([403, 404].includes(denied.status()))
		assert.equal((await json(await context.request.get(library, { headers }))).total, 1)
		const download = page.waitForEvent('download')
		await card.getByRole('button', { name: `Download ${file.name}` }).click()
		assert.deepEqual(await readFile(await (await download).path()), image)
		assert.equal(reads, 2)
		assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
		await page.screenshot({ path: join(evidence, `files-${width}.png`) })
		await exportMenu(page, width)
		const zip = page.waitForEvent('download')
		await page.getByRole('button', { name: 'ZIP · Markdown + JSON + attachments' }).click()
		await (await zip).saveAs(join(evidence, `files-${width}.zip`))
		await expect(page.locator('.ar-modal[open]')).toHaveCount(0)
		await pdf(page, width)
		assert.deepEqual(issues, [])
		console.log(
			'PASS keyboard menu, transient preview recovery, denied access, Drive reference and print',
			width,
		)
	} catch (error) {
		console.log('File journey failures', width, responses, issues)
		await page.screenshot({ path: join(evidence, `failure-${width}.png`) })
		throw error
	} finally {
		await context.close()
		await outsider.close()
	}
}

try {
	await writeFile(join(evidence, 'survey.png'), image)
	await files(1440, users[0], users[2])
	await files(390, users[1], users[2])
} finally {
	await browser.close()
}
