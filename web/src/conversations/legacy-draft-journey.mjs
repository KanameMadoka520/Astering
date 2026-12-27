import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

// Set only known fake .81 keys in a disposable browser context. Neither
// inspecting unrelated keys nor replaying an old token is necessary.
export async function legacyDraft(p, base, name, id) {
	const key = (owner, origin = '/api/v2', type = 1, chat = id) =>
		'tcy-ai-draft:' + JSON.stringify([origin, { id: owner, type }, chat])
	const here = base + 'ai?chat=' + id
	const button = p.locator('[data-legacy-draft] button.action'),
		box = p.locator('.ar-composer textarea')
	const post = []
	p.on('request', (req) => {
		if (req.method() === 'POST' && /\/(messages|steer|review)$/.test(req.url()))
			post.push(new URL(req.url()).pathname)
	})
	const store = async (values) =>
		p.evaluate((values) => {
			for (const [k, v] of values) sessionStorage.setItem(k, v)
		}, values)
	const protectedOptions = key(71).replace('ai-draft', 'ai-options')
	await store([
		[key(72), 'not this account'],
		[key(71, 'https://different.invalid/api/v2'), 'other site'],
		[key(71, '/api/v2', 2), 'public link'],
		[key(71, '/api/v2', 1, ''), 'anonymous'],
		[
			protectedOptions,
			JSON.stringify({
				profile: 'assist',
				options: { mode: 'write', approval: 'unattended', mcp_server_ids: ['another'] },
			}),
		],
	])
	await p.goto(here)
	await expect(box).toBeVisible()
	await expect(button).toHaveCount(0)
	await expect(box).toHaveValue('')
	const text = '以前输入的草稿 — text only'
	await store([[key(71), text]])
	await p.reload()
	await expect(button).toBeVisible()
	assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
	await expect(box).toHaveValue('')
	await box.fill('new note')
	await expect(button).toHaveCount(0)
	await box.fill('')
	const ack = p.waitForRequest(
		(r) => r.method() === 'GET' && new URL(r.url()).pathname.endsWith('/ai/conversations/' + id),
	)
	await button.click()
	await ack
	await expect(box).toHaveValue(text)
	await expect(button).toHaveCount(0)
	await p.locator('.ar-profile').click()
	await expect(p.locator('.ar-config[open] select').first()).toHaveValue('ask')
	await expect(p.locator('.ar-config[open] [data-mcp-pick]')).not.toContainText('· 1')
		await p.locator('.ar-config[open] button.solid').click()
	assert.equal(await p.evaluate((k) => sessionStorage.getItem(k), key(71)), text)
	assert.equal(post.length, 0)
	console.log('legacy draft · exact account, origin, role and chat · active read, opt-in text only', name)
}
