import { base, api, account, browser, project, errors, folder, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

const path = '/projects/' + project
const setup = await account(1280, 'mapper')
async function request(actor, path, body, method = body ? 'POST' : 'GET') {
	const res = await actor.ctx.request.fetch(api + path, { headers: actor.headers, method, data: body })
	assert.ok(res.ok(), path + ' ' + res.status())
	return res.json()
}
const names = [
	['reader', 'Coastal survey coordinator'],
	['editor', '复杂地貌采样负责人LongNameWithoutBreaks'],
	['visitor', 'Field station observer'],
]
try {
	for (const [user, name] of names) {
		const actor = await account(1280, user)
		await request(actor, '/user/settings/general', { name }, 'PATCH')
		if (user !== 'visitor') await request(setup, path + '/users', { username: user, permission: 0 })
		await actor.ctx.close()
	}
	for (const width of [1280, 320]) {
		const zh = width === 320
		const actor = await account(width, 'mapper', 800)
		const { p } = actor
		const press = (node) => (zh ? node.tap() : node.click())
		await p.addInitScript(() => {
			const create = URL.createObjectURL.bind(URL)
			const revoke = URL.revokeObjectURL.bind(URL)
			window.avatarUrls = { opened: [], closed: [] }
			URL.createObjectURL = (blob) => {
				const url = create(blob)
				if (blob.type.startsWith('image/')) window.avatarUrls.opened.push(url)
				return url
			}
			URL.revokeObjectURL = (url) => {
				window.avatarUrls.closed.push(url)
				revoke(url)
			}
		})
		const task = await request(actor, path + '/tasks', {
			title: 'Panel visibility ' + width,
			priority: 3,
			percent_done: 0.5,
			due_date: '2030-01-03T18:00:00Z',
			start_date: '2030-01-02T18:00:00Z',
		})
		const avatarReads = []
		p.on('request', (r) => {
			const url = new URL(r.url())
			if (url.pathname.includes('/api/v2/avatar/')) avatarReads.push(url)
		})
		await p.goto(base + '/tasks/' + task.id)
		const picker = p.locator('.assignment .picker')
		const open = p.getByRole('button', { name: zh ? '指派成员' : 'Assign people' })
		await expect(open).toBeVisible()
		assert.equal(avatarReads.filter((url) => names.some(([user]) => url.pathname.endsWith('/' + user))).length, 0)
		await press(open)
		let selected
		for (const [user, name] of names) {
			const result = picker.getByRole('button', { name: name + ' @' + user, exact: true })
			await result.scrollIntoViewIfNeeded()
			const img = result.locator('img')
			await expect(img).toBeVisible()
			await expect.poll(() => img.evaluate((node) => node.complete && node.naturalWidth > 0)).toBe(true)
			await expect(result.locator('bdi')).toHaveText(name)
			assert.ok(await result.evaluate((node) => {
				const avatar = node.querySelector('img')
				const name = node.querySelector('bdi')
				return avatar.getBoundingClientRect().width === 28 &&
					name.getBoundingClientRect().width > 28 && node.scrollWidth <= node.clientWidth + 1
			}))
			assert.ok(avatarReads.some((url) => url.pathname.endsWith('/' + user) && url.searchParams.get('size') === '64'))
			selected = result
		}
		await p.screenshot({ path: folder + '/members-' + width + '.png' })
		await press(selected)
		await expect(selected).toHaveAttribute('aria-pressed', 'true')
		assert.ok((await request(actor, '/tasks/' + task.id)).assignees.some((user) => user.username === 'visitor'))
		await press(p.locator('.assignment').getByRole('button', { name: zh ? '收起' : 'Close', exact: true }))
		await expect(picker).toHaveCount(0)
		await expect.poll(() => p.evaluate(() =>
			window.avatarUrls.opened.every((url) => window.avatarUrls.closed.includes(url))
		)).toBe(true)
		await actor.ctx.close()
		console.log('PASS', engine, width, 'visible avatar reads, long names, real assignment, and object URL release')
	}
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
