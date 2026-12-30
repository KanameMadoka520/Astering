// Real browser sessions. Delay only the request under test so that a second
// author can commit, including recovery when a response is lost after commit.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { base, expect, folder, launch, shot } from './notebook-fixture.mjs'
import { notePeople } from './note-members-ui.mjs'

const field = (page) => page.locator('.writer .cm-content')
const value = (page) =>
	field(page).evaluate((element) => {
		const clone = element.cloneNode(true)
		clone.querySelectorAll('.remote-caret,.cm-placeholder').forEach((el) => el.remove())
		return [...clone.querySelectorAll('.cm-line')].map((line) => line.textContent).join('\n')
	})
const content = (page, text) => expect.poll(() => value(page)).toBe(text)
const write = async (page, at, text) => {
	await field(page).focus()
	await page.keyboard.press('Control+' + at)
	await page.keyboard.insertText(text)
}

async function simultaneous(browser, profile) {
	const users = await notePeople(browser, profile)
	const { owner, editor, viewer } = users
	const o = owner.page,
		e = editor.page,
		v = viewer.page
	const initial = '夜间观测计划 🌌\n整理测量记录，确认观测地点。'
	const width = profile.width
	try {
		const note = await owner.call(
			'/notes',
			{ title: '星野观测 · 协作日志', content: initial },
			{ status: 201 },
		)
		const path = '/notes/' + note.id
		for (const [user, role, expected_version] of [
			[editor, 'editor', 1],
			[viewer, 'viewer', 2],
		])
			await owner.call(
				path + '/members',
				{ username: user.username, role, expected_version },
				{ method: 'PUT' },
			)
		for (const page of [o, e, v]) page.on('pageerror', (error) => console.error(error.message.slice(0, 200)))
		await Promise.all(
			[o, e, v].map(async (page) => {
				await page.goto(base + path)
				await expect(field(page)).toBeVisible()
				await content(page, initial)
			}),
		)
		await expect(field(v)).toHaveAttribute('contenteditable', 'false')
		await expect(v.locator('.workspace .toolbar .arona')).toHaveCount(0)
		await expect(o.locator('[data-note-latest]')).toContainText(/在线|online/)
		let requests = 0,
			release,
			locked
		const intercepted = new Promise((resolve) => (locked = resolve))
		const resume = new Promise((resolve) => (release = resolve))
		const endpoint = '**/api/v2' + path + '/edits'
		const blocker = async (route) => {
			requests++
			if (requests === 1) {
				locked()
				await resume
			}
			await route.continue()
		}
		await e.route(endpoint, blocker)
		await write(e, 'End', '区域 B')
		await intercepted
		await e.keyboard.insertText(' ✅')
		await write(o, 'Home', '区域 A · ')
		await expect.poll(async () => (await owner.call(path)).content).toBe('区域 A · ' + initial)
		release()
		let expected = '区域 A · ' + initial + '区域 B ✅'
		await expect.poll(async () => (await editor.call(path)).content).toBe(expected)
		assert.ok(requests >= 2)
		for (const page of [o, e, v]) await content(page, expected)
		await expect(o.locator('.writer .remote-caret').first()).toBeAttached()
		await shot(o, 'coauthors-' + width)
		await shot(v, 'reader-' + width)
		await e.unroute(endpoint, blocker)
		// Local undo must not erase the other author's insertion.
		await e.keyboard.press('Control+z')
		await expect.poll(async () => (await owner.call(path)).content).not.toBe(expected)
		assert.ok((await owner.call(path)).content.startsWith('区域 A · '))
		await e.keyboard.press('Control+Shift+z')
		await expect.poll(async () => (await owner.call(path)).content).toBe(expected)
		// The write reaches PostgreSQL but the browser receives no response.
		const drop = async (route) => {
			const result = await route.fetch()
			assert.equal(result.status(), 200)
			await route.abort('failed')
		}
		await e.route(endpoint, drop, { times: 1 })
		await write(e, 'End', '⭐')
		expected += '⭐'
		await content(o, expected)
		await expect(e.locator('.toolbar .status')).toContainText(/已保存|Saved/)
		assert.equal((await owner.call(path)).content, expected)
		// The other author should see some of this line before typing stops.
		const line = 'abcdefghijklmnopqrstuvwx'
		await field(e).focus()
		await e.keyboard.press('Control+End')
		await e.keyboard.type(line, { delay: 105 })
		const duringTyping = await value(o)
		assert.ok(duringTyping.startsWith(expected + 'a') && duringTyping !== expected + line)
		expected += line
		await content(o, expected)
		await content(v, expected)
		// Keep the tab alive while offline. Reconnect with a disjoint remote edit.
		await e.context().setOffline(true)
		try {
			await write(e, 'End', ' 离线补记')
			await expect(e.locator('.toolbar .status')).toContainText(/离线|重连中|Offline|Retrying/)
			await write(o, 'Home', '同步 · ')
			await content(v, '同步 · ' + expected)
		} finally {
			await e.context().setOffline(false)
		}
		expected = '同步 · ' + expected + ' 离线补记'
		for (const page of [e, o, v]) await content(page, expected)
		// Conflicting replacements must stop instead of overwriting.
		let go, arrived
		const hold = new Promise((resolve) => (go = resolve))
		const caught = new Promise((resolve) => (arrived = resolve))
		await e.route(
			endpoint,
			async (route) => {
				arrived()
				await hold
				await route.continue()
			},
			{ times: 1 },
		)
		await field(e).focus()
		await e.keyboard.press('Control+a')
		await e.keyboard.insertText('保留我的本地草稿')
		await caught
		const prev = await owner.call(path)
		await owner.call(
			path,
			{ title: prev.title, content: '另一位成员的替换', expected_revision: prev.revision },
			{ method: 'PUT' },
		)
		go()
		await expect(e.locator('.workspace .notice')).toContainText(/服务器已有更新|server has a new version/)
		await content(e, '保留我的本地草稿')
		await e.getByRole('button', { name: /比较版本|Compare/ }).click()
		await expect(e.locator('dialog[open] .compare textarea').last()).toHaveValue('另一位成员的替换')
		await e.getByRole('button', { name: /使用服务器版本|Use server version/ }).click()
		await content(e, '另一位成员的替换')
		await e.reload()
		await content(e, '另一位成员的替换')
		const history = await owner.call(path + '/activity')
		assert.equal(
			new Set(history.items.filter((event) => event.kind === 'edit').map((item) => item.author.username))
				.size,
			2,
		)
		for (const who of [owner, editor, viewer]) assert.deepEqual(who.errors, [])
		console.log(
			'PASS',
			width,
			'presence, simultaneous input, rebase, undo, lost receipt, live typing, offline reconnect, conflict, reader, authors, reload',
		)
	} catch (error) {
		for (const [page, kind] of [
			[o, 'owner'],
			[e, 'editor'],
			[v, 'viewer'],
		])
			await page.screenshot({ path: join(folder, 'failure-' + width + '-' + kind + '.png') }).catch(() => {})
		throw error
	} finally {
		await users.close()
	}
}

const browser = await launch()
try {
	for (const [width, height, language] of [
		[1440, 900, 'zh-CN'],
		[390, 844, 'zh-CN'],
		[320, 660, 'en'],
	])
		if (!process.env.NOTEBOOK_WIDTH || Number(process.env.NOTEBOOK_WIDTH) === width)
			await simultaneous(browser, { width, height, language, reduced: true })
} finally {
	await browser.close()
}
