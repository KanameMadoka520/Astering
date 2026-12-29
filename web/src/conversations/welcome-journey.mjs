import assert from 'node:assert/strict'
import { expect } from '@playwright/test'

// New starts the user's unsent draft. Its first send creates the durable chat.
export async function freshDraft(page) {
	const paths = []
	const observe = (request) => {
		const path = new URL(request.url()).pathname
		if (request.method() === 'POST' && path === '/api/v2/ai/conversations') paths.push(path)
	}
	page.on('request', observe)
	try {
		await page.locator('.ar-bar button:has(.lucide-plus)').click()
		await expect(page.locator('.ar-landing')).toBeVisible()
		await expect(page.locator('.ar-modal[open]')).toHaveCount(0)
		await expect(page.locator('.ar-composer textarea')).toBeFocused()
		assert.equal(new URL(page.url()).searchParams.has('chat'), false)
		assert.deepEqual(paths, [])
	} finally {
		page.off('request', observe)
	}
}

// The local gateway returns only fixtures. Never submit to a configured service.
export async function welcome(p, base, shot, name) {
	const created = [],
		messages = []
	const inspect = (req) => {
		if (req.method() !== 'POST') return
		const path = new URL(req.url()).pathname
		if (path === '/api/v2/ai/conversations') created.push(req.postDataJSON())
		if (path.endsWith('/messages')) messages.push(req.postDataJSON())
	}
	p.on('request', inspect)
	try {
		await p.goto(base + 'ai')
		const greeting = p.locator('.ar-welcome')
		const cue = p.locator('[data-cue="create"]')
		const text = p.locator('.ar-composer textarea')
		const send = p.locator('.ar-send')
		await expect(cue).toBeEnabled()
		await expect(greeting.locator('[data-cue]')).toHaveCount(4)
		await shot(p, name + '-welcome')
		assert.ok(await greeting.evaluate((el) => el.scrollWidth <= el.clientWidth))
		await cue.click()
		await expect(text).toBeFocused()
		const input = await text.inputValue()
		assert.ok(input.length > 12)
		assert.equal(created.length, 0)
		assert.equal(messages.length, 0)
		await send.click()
		await p.waitForURL(/chat=/)
		await expect(p.locator('.ar-content')).toContainText('模拟结果')
		// We hard-reload the whole document for the next fixture. Let the
		// final storage/attachment reconciliation GET drain first, so WebKit
		// can report real request failures separately from a page teardown.
		await p.waitForLoadState('networkidle')
		await expect(text).toHaveValue('')
		assert.equal(created.length, 1)
		assert.equal(messages.length, 1)
		assert.equal(messages[0].message, input)
		assert.equal(messages[0].mode, 'write')
		assert.equal(messages[0].approval, 'review')
		assert.equal(messages[0].allow_delete, false)
		await p.goto(base + 'ai')
		await expect(cue).toBeEnabled()
		await text.fill('draft for upload')
		const pick = () =>
			p.locator('.ar-draft input[type="file"]').setInputFiles({
				name: 'file-' + name + '.txt',
				mimeType: 'text/plain',
				buffer: Buffer.from('first attachment'),
			})
		await pick()
		await p.keyboard.press('Escape')
		await expect(p.locator('.ar-modal[open]')).toHaveCount(0)
		assert.equal(created.length, 1)
		await pick()
		await p.locator('.ar-modal[open] button.solid').click()
		await p.waitForURL(/chat=/)
		await expect(p.locator('.ar-draft .ar-file')).toHaveCount(1)
		await expect(text).toHaveValue('draft for upload')
		assert.equal(created.length, 2)
		assert.equal(messages.length, 1)
		await text.clear()
		await send.click()
		await expect(p.locator('.ar-content')).toContainText('模拟结果')
		// We hard-reload the whole document for the next fixture. Let the
		// final storage/attachment reconciliation GET drain first, so WebKit
		// can report real request failures separately from a page teardown.
		await p.waitForLoadState('networkidle')
		assert.equal(messages.length, 2)
		assert.ok(messages[1].message)
		assert.equal(messages[1].attachment_ids.length, 1)
		assert.equal(created.length, 2)
		// A missing model must provide a route to recovery without creating
		// a conversation or silently selecting a different provider.
		await p.route(
			'**/api/v2/ai/settings',
			(r) =>
				r.fulfill({ status: 200, json: { connections: [], assistant: '', preferences: { profiles: [] } } }),
			{ times: 1 },
		)
		await p.goto(base + 'ai')
		await greeting.locator('button.solid').click()
		await p.waitForURL(/\/user\/settings\/ai/)
		await expect(p.locator('.ar-settings [data-ai-tab]')).toBeVisible()
		await p.waitForLoadState('networkidle')
		assert.equal(created.length, 2)
		// Reject the first send after creating the record. Retry must reuse
		// that chat, the exact idempotency key and the scoped project.
		await p.goto(base + 'ai?project=6&junk=private')
		await expect(cue).toBeEnabled()
		const retry = 'Synthetic retry ' + name
		await text.fill(retry)
		await p.route(
			'**/api/v2/ai/conversations/*/messages',
			(route) =>
				route.fulfill({
					status: 400,
					contentType: 'application/problem+json',
					json: { status: 400, detail: 'connection_unavailable' },
				}),
			{ times: 1 },
		)
		await send.click()
		await p.waitForURL(/chat=/)
		await expect(p.locator('.ar-draft .ar-warning')).toBeVisible()
		await expect(text).toHaveValue(retry)
		const params = new URL(p.url()).searchParams
		assert.equal(params.get('project'), '6')
		assert.equal(params.has('junk'), false)
		await send.click()
		await expect(p.locator('.ar-content')).toContainText('模拟结果')
		// We hard-reload the whole document for the next fixture. Let the
		// final storage/attachment reconciliation GET drain first, so WebKit
		// can report real request failures separately from a page teardown.
		await p.waitForLoadState('networkidle')
		assert.equal(created.length, 3)
		assert.equal(messages.length, 4)
		assert.equal(messages[2].project_id, 6)
		assert.ok(!JSON.stringify(messages[2]).includes('private'))
		assert.ok(messages[2].request_id)
		assert.equal(messages[2].request_id, messages[3].request_id)
		console.log(
			'welcome: guarded prompts, deferred creation, cancelled file picker, draft promotion, attachment-only send, missing model, project-aware retry',
			name,
		)
	} finally {
		p.off('request', inspect)
	}
}

// A new schema and the Go .81 oracle seed this precise encrypted record.
// Neither unpaired model claims nor the task's stored HTML produce links.
export async function savedReceipts(p, base, shot, name) {
	await p.goto(base + 'ai?chat=018cf7ac-cee6-798d-9888-000000000042')
	const rows = p.locator('[data-receipt]')
	await expect(rows).toHaveCount(5)
	const link = (kind) => p.locator('[data-receipt="' + kind + '"] a')
	await expect(link('image')).toHaveAttribute('href', '/tasks/11')
	await expect(link('order')).toHaveAttribute('href', '/projects/2/4?bucket=9')
	await expect(link('grant')).toHaveAttribute('href', '/projects/2/settings/share')
	await expect(link('save')).toHaveAttribute('href', '/drive?file=15')
	await expect(link('background').last()).toHaveAttribute('href', '/projects/2/settings/background')
	await expect(rows.locator('img')).toHaveCount(0)
	assert.ok(await rows.evaluateAll((items) => items.every((el) => el.scrollWidth <= el.clientWidth)))
	await shot(p, name + '-receipts')
	console.log('legacy .81 receipts validated, access separated, no remote media', name)
}
