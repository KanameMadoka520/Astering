import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { expect as playwrightExpect } from '@playwright/test'
import { browser, out, url, ENGINE, LAB_LOGIN, request } from './lab.mjs'
const issues = []
let device
const expect = playwrightExpect.configure({ timeout: 15000 })
async function run(width, token, sea, view) {
	const protectedLink = width !== 390
	const password = protectedLink ? randomUUID() : ''
	const path = '/projects/' + sea + '/shares'
	const href = url + '/api/v2' + path
	const task = await request('/projects/' + sea + '/tasks', { title: '共享测试 · 权限复核' }, token)
	const share = await request(path, { name: 'Guest', permission: protectedLink ? 1 : 0, password }, token)
	const entry = protectedLink
		? '/projects/' + sea + '/' + view + '?task=' + task.id + '#share-auth-token=' + share.hash
		: '/share/' + share.hash + '/auth?view=' + view + '&task=' + task.id
	const p = await browser.newPage({
		storageState: device,
		locale: 'zh-CN',
		hasTouch: width < 500,
		viewport: { width, height: width > 500 ? 900 : 740 },
	})
	p.setDefaultTimeout(11000)
	const button = (name) => p.getByRole('button', { name, exact: true })
	const detail = p.locator('dialog.detail')
	const screenshot = (label) => p.screenshot({ path: out + '/guest-' + width + '-' + label + '.png' })
	let active = true
	const revoke = async () => {
		if (!active) return
		const res = await fetch(href + '/' + share.id, {
			method: 'DELETE',
			headers: { Authorization: 'Bearer ' + token },
		})
		assert.equal(res.status, 204)
		active = false
	}
	try {
		if (!device) {
			const login = await p.request.post(url + '/api/v2/login', {
				data: { username: 'mapper', password: LAB_LOGIN },
			})
			assert.equal(login.status(), 200)
			device = await p.context().storageState()
		}
		const cookies = await p.context().cookies()
		assert.ok(cookies.length)
		p.on('pageerror', (e) => issues.push(e.name))
		const paths = []
		p.on('response', (r) => {
			if (r.status() >= 429) issues.push(r.status())
		})
		p.on('request', (req) => {
			const route = new URL(req.url()).pathname
			if (route.startsWith('/api/v2/')) paths.push(route.replace(/shares\/[^/]+\/auth/, 'shares/key/auth'))
		})
		await p.addInitScript(() => {
			const now = Date.now.bind(Date)
			Date.now = () => now() + (globalThis.advance || 0)
		})
		await p.goto(url + entry)
		if (protectedLink) {
			const field = p.getByLabel('分享密码', { exact: true })
			await expect(field).toBeVisible()
			assert.ok(!p.url().includes(share.hash))
			await screenshot('lock')
			await field.fill('incorrect')
			await button('打开项目').click()
			await expect(p.getByRole('alert')).toContainText('分享密码不正确')
			await field.fill(password)
			await button('打开项目').click()
		}
		await expect(detail).toBeVisible()
		await expect(detail).toContainText(task.title)
		await expect(p.locator('#rail')).toHaveCount(0)
		const renewal = p.waitForResponse((r) => new URL(r.url()).pathname === '/api/v2/user/token')
		await p.evaluate(() => {
			globalThis.advance = 365 * 86400000
			document.dispatchEvent(new Event('visibilitychange'))
		})
		const reply = await renewal
		assert.equal(reply.status(), 200)
		assert.equal(await reply.request().headerValue('cookie'), null)
		assert.equal(new URL(p.url()).pathname, '/projects/' + sea + '/' + view)
		assert.ok(!p.url().includes(share.hash))
		await expect(button('删除任务')).toHaveCount(protectedLink ? 1 : 0)
		await expect(button('从网盘选择')).toHaveCount(0)
		await expect(button('指派成员')).toHaveCount(0)
		await expect(button('项目共享')).toHaveCount(0)
		if (protectedLink) {
			await button('写评论').click()
			await detail.getByRole('textbox', { name: '评论正文' }).fill('访客批注')
			await button('发布评论').click()
			await expect(detail.locator('article').first()).toContainText('访客批注')
			const { items } = await request('/tasks/' + task.id + '/comments', null, token)
			assert.equal(items[0].author.id, -share.id)
		}
		await screenshot('detail')
		await detail.getByRole('button', { name: '关闭', exact: true }).first().click()
		await expect(detail).toHaveCount(0)
		await expect(p.getByLabel('项目视图', { exact: true })).toHaveValue('' + view)
		await screenshot('board')
		assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
		const state = await p.evaluate(() => JSON.stringify([history.state, localStorage, sessionStorage]))
		assert.ok(!state.includes(share.hash) && (!password || !state.includes(password)))
		if (width === 390) {
			await revoke()

			await p.getByLabel('项目视图', { exact: true }).selectOption({ index: 0 })
			await expect(p.getByText('请重新打开原分享链接', { exact: true })).toBeVisible({ timeout: 11000 })
		}
		await p.reload()
		await expect(p.getByText('请重新打开原分享链接', { exact: true })).toBeVisible()
		assert.deepEqual(
			(await p.context().cookies()).map((c) => c.value === cookies.find((x) => x.name === c.name)?.value),
			cookies.map(() => true),
		)
		assert.deepEqual(
			paths.filter((path) => /token\/refresh|\/drive|\/accounts|\/notes|\/ai\/|\/compass|login/.test(path)),
			[],
		)
		assert.ok(!paths.some((path) => path.endsWith('/read')))
		assert.deepEqual(issues, [])
		console.log(ENGINE, width, 'visitor scope, cookie isolation, access level and credential cleanup OK')
	} catch (error) {
		await screenshot('fail')
		console.log(issues)
		throw new Error(
			String(error)
				.replaceAll(share.hash, '[link]')
				.replaceAll(password || '[none]', '[password]')
				.slice(0, 600),
		)
	} finally {
		await p.close()
		await revoke()
	}
}
try {
	const { token } = await request('/login', { username: 'mapper', password: LAB_LOGIN })
	const { items } = await request('/projects?per_page=50', null, token)
	const sea = items.find((p) => p.identifier === 'SEA')
	const view = sea.views.find((v) => v.view_kind === 'kanban')
	for (const width of [1440, 390, 320]) await run(width, token, sea.id, view.id)
} finally {
	await browser.close()
}
