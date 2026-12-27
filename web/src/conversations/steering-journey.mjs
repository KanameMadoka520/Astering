import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

// Use the real Rust queue. The simulated model waits; only receipt transport
// is interrupted. Never send a replay or credential to a remote endpoint.
export async function steering(p, shot, name) {
	const fresh = async (label) => {
		await p.locator('.ar-bar button:has(.lucide-plus)').click()
		await p.locator('.ar-modal[open] input').fill(label)
		await p.locator('.ar-modal[open] form button').click()
		await expect(p.locator('.ar-title')).toContainText(label)
		return new URL(p.url()).searchParams.get('chat')
	}
	const id = await fresh('hold ' + name)
	assert.ok(id)
	const composer = p.locator('.ar-composer textarea')
	const post = async (msg) => {
		await composer.fill(msg)
		await p.locator('.ar-send').click()
	}
	const messages = []
	p.on('request', (r) => {
		if (r.method() === 'POST' && r.url().endsWith('/messages')) messages.push(r.postDataJSON().message)
	})
	const sent = []
	let release
	const barrier = new Promise((ok) => {
		release = ok
	})
	await p.route('**/ai/conversations/*/steer', async (route) => {
		const req = route.request()
		const data = req.postDataJSON()
		assert.equal(new URL(req.url()).pathname.split('/').at(-2), id)
		sent.push(data)
		if (sent.length === 1) {
			await barrier
			return route.abort()
		}
		if (sent.length === 2) {
			const result = await route.fetch()
			assert.equal(result.status(), 201)
			// The receipt was committed, but the client's POST failed.
			return route.abort()
		}
		if (data.message === 'local-only') return route.abort()
		return route.continue()
	})
	await post('simulate_stop')
	await p.locator('.ar-stop').waitFor()
	await post('A1')
	await expect(composer).toHaveValue('')
	await post('A2')
	await expect(p.locator('.ar-queue strong')).toHaveText('2')
	assert.equal(sent.length, 1)
	release()
	await p.locator('[data-steer-retry]').waitFor()
	await shot(p, name + '-queue')
	const other = await fresh('other ' + name)
	assert.notEqual(other, id)
	await expect(p.locator('.ar-queue')).toHaveCount(0)
	await expect(composer).toHaveValue('')
	const link = p.locator('.ar-entry a[href*="' + id + '"]:visible').first()
	const search = p.locator('.ar-directory .ar-search input:visible').first()
	if (!(await search.isVisible())) await p.locator('.ar-bar button').first().click()
	await search.fill('hold ' + name)
	await link.click()
	await p.locator('[data-steer-retry]').click()
	await expect(p.locator('.ar-steer')).toHaveCount(2)
	await expect(p.locator('.ar-queue')).toHaveCount(0)
	assert.deepEqual(
		sent.map((row) => row.message),
		['A1', 'A1', 'A2'],
	)
	assert.deepEqual(sent[0], sent[1])
	assert.notEqual(sent[1].request_id, sent[2].request_id)
	assert.equal(sent[1].turn_id, sent[2].turn_id)
	await expect(p.locator('.ar-steer').first()).toContainText('A1')
	await expect(p.locator('.ar-steer').last()).toContainText('A2')
	await post('local-only')
	await p.locator('[data-steer-retry]').waitFor()
	await p.locator('.ar-stop').click()
	await p.locator('[data-steer-restore]').click()
	await expect(composer).toHaveValue('local-only')
	await expect(p.locator('.ar-queue')).toHaveCount(0)
	await p.reload()
	await expect(p.locator('.ar-steer')).toHaveCount(2)
	await expect(composer).toHaveValue('')
	await expect(p.locator('.ar-queue')).toHaveCount(0)
	assert.equal(sent.length, 4)
	assert.deepEqual(messages, ['simulate_stop'])
	assert.equal(
		await p.evaluate(() =>
			[localStorage, sessionStorage].some((storage) =>
				Object.values(storage).some((text) => text.includes('local-only')),
			),
		),
		false,
	)
	console.log(
		'ordered steering, switch and restore, same-ID retry, lost receipt, stop and reload without replay',
		name,
	)
}
