import { chromium, expect as baseExpect } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: base } = process.env
assert.ok(process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))
const expect = baseExpect.configure({ timeout: 15000 })
const out = process.env.BACKDROPS_EVIDENCE ?? mkdtempSync('/tmp/astering-backdrops-')
mkdirSync(out, { recursive: true })
const who = 'profile' + randomBytes(5).toString('hex')
const login = { username: who, password: randomBytes(20).toString('hex') }
const browser = await chromium.launch()
const errors = []
const attempts = []
const btn = (loc, name) => loc.getByRole('button', { name, exact: true })

const api = async (url, body, method) => {
	const res = await fetch(base + '/api/v2' + url, {
		method: method ?? (body ? 'POST' : 'GET'),
		redirect: 'error',
		headers: {
			'Content-Type': method === 'PATCH' ? 'application/merge-patch+json' : 'application/json',
			...(token ? { Authorization: 'Bearer ' + token } : {}),
		},
		body: body ? JSON.stringify(body) : undefined,
	})
	return res
}
let token, storageState, fixture
async function logIn(p) {
	await p.locator('input[autocomplete=username]:visible').fill(who)
	await p.locator('#password').fill(login.password)
	await p.locator('button[type=submit]').click()
	await p.locator('input[autocomplete=username]:visible').waitFor({ state: 'hidden' })
}
const tag = /^"[0-9a-f]{64}"$/i
const current = '/background'
async function run(w, h) {
	const test = w === 1366,
		small = w === 320
	const context = await browser.newContext({
		storageState,
		locale: 'zh-CN',
		viewport: { width: w, height: h },
		isMobile: w < 600,
		hasTouch: w < 600,
	})
	const page = await context.newPage()
	page.setDefaultTimeout(15000)
	const project = '/projects/' + fixture.project,
		board = base + project + '/' + fixture.kanban,
		panel = page.locator('.art-panel')
	const dialog = page.locator('dialog[open]').last()
	const image = page.locator('.backdrop-picture img')
	const confirm = btn(panel, '应用背景')
	const byName = (name) => panel.getByRole('button', { name })
	const checks = []
	page.on('response', (r) => {
		const path = new URL(r.url()).pathname
		if (/^\/api\/v2\/(?:projects\/\d+|info)$/.test(path)) checks.push([path, r.status()])
	})
	const requests = [],
		art = []
	page.on('pageerror', (err) => errors.push(err.name))
	await page.route('**/*', async (r) => {
		const req = r.request(),
			url = new URL(req.url()),
			path = url.pathname.slice('/api/v2'.length)
		if (url.origin !== base) {
			attempts.push(url.protocol)
			return r.abort()
		}
		if (!url.pathname.startsWith('/api/v2/')) return r.continue()
		if (req.method() === 'GET' && path === project + current) art.push(path)
		if (req.method() !== 'GET' && (path.includes('/background') || path.endsWith('/cover'))) {
			const headers = req.headers()
			requests.push({
				path,
				method: req.method(),
				tag: tag.test(headers['if-match']),
				mode: headers['x-vikunja-image-mode'],
			})
		}
		return r.continue()
	})
	async function capture(name) {
		await page.evaluate(() => document.fonts.ready)
		await page.waitForTimeout(140)
		await page.screenshot({ path: out + '/background-' + w + '-' + name + '.png' })
		const over = await page.evaluate(() =>
			[
				'html',
				'.art-panel',
				'dialog[open]',
				'dialog.drive-ui[open] .inner',
				'.materials',
				'.live',
				'.backdrop-bound',
			].filter((s) => {
				const el = document.querySelector(s)
				return el && el.scrollWidth > el.clientWidth + 1
			}),
		)
		assert.deepEqual(over, [])
		assert.deepEqual(errors, [])
		assert.deepEqual(attempts, [])
		console.log(w, name)
	}
	async function editor() {
		await btn(page, '项目操作').click()
		await dialog.getByRole('link', { name: '项目背景' }).click()
		await expect(panel).toBeVisible()
		await expect(btn(panel, '本地图片')).toBeEnabled()
	}
	async function saved() {
		await expect(panel).toContainText('项目背景已更新')
		await expect(panel.locator('.hero img')).toBeVisible()
		await expect(confirm).toHaveCount(0)
	}
	async function readMask() {
		await expect(image).toBeVisible()
		await expect(image).toHaveCSS('filter', 'brightness(0.65)')
		if (!(await btn(page, '截图脱敏').isVisible())) await btn(page, '显示设置').click()
		await btn(page, '截图脱敏').click()
		await expect(image).toHaveCount(0)
		await expect(btn(page, '项目操作')).toHaveCount(0)
		await btn(page, '退出脱敏').click()
		await expect(image).toBeVisible()
	}
	try {
		await page.goto(board)
		if (!storageState) await logIn(page)
		if (new URL(page.url()).pathname !== new URL(board).pathname) await page.goto(board)
		if (test) {
			await btn(page, '项目操作').click()
			await dialog.getByRole('button', { name: /设为默认项目/ }).click()
			await expect(dialog.getByRole('button', { name: /取消默认项目/ })).toBeEnabled()
			assert.equal((await (await api('/user/settings/general')).json()).default_project_id, fixture.project)
			await btn(dialog, '关闭').click()
		}
		await editor()
		await expect(panel.locator('.plates canvas')).toHaveCount(6)
		await capture('initial')
		await byName(/海岸/).click()
		await expect(panel.getByLabel('压缩为 WebP')).toBeChecked()
		await panel.getByLabel('压缩为 WebP').uncheck()
		await expect(confirm).toBeEnabled()
		await capture('art')
		await confirm.click()
		await saved()
		assert.equal(requests[0].mode, 'original')
		assert.ok(requests[0].tag)
		const source = await api(project + current)
		assert.equal(source.headers.get('content-type'), 'image/png')
		const poster = Buffer.from(await source.arrayBuffer())
		assert.equal(poster.readUInt32BE(16), 1600)
		await btn(panel, '返回项目').click()
		await readMask()
		await capture('board')
		if (test || small) {
			for (const kind of ['list', 'table', 'gantt']) {
				await page.goto(base + project + '/' + fixture[kind])
				await readMask()
				await capture(kind)
			}
			await page.goto(board)
			await editor()
			await panel
				.getByLabel('图片文件')
				.setInputFiles({ name: '实测外观.png', mimeType: 'image/png', buffer: poster })
			await panel.getByLabel('压缩为 WebP').check()
			await expect(confirm).toBeEnabled()
			if (test) {
				// A second authenticated session changes the project between preview and save.
				const stale = await api(project + current, undefined, 'DELETE')
				assert.ok(stale.ok)
				await confirm.click()
				await expect(panel).toContainText('本次没有覆盖')
				assert.equal((await api(project + current)).status, 404)
				await capture('stale')
				await btn(panel, '重新读取').click()
				await expect(confirm).toBeEnabled()
			}
			await confirm.click()
			await saved()
			assert.equal(requests.at(-1).mode, 'webp')
			assert.equal((await api(project + current)).headers.get('content-type'), 'image/webp')
			await capture('webp')
			await btn(panel, '从网盘选择').click()
			const pick = dialog.getByRole('button', { name: 'astering-cover-ocean.png', exact: true }).first()
			await expect(pick).toBeEnabled()
			await pick.click()
			await expect(panel).toContainText('复用网盘原件')
			const before = (await (await api('/drive/files')).json()).total
			await confirm.click()
			await saved()
			assert.match(requests.at(-1).path, /\/cover$/)
			assert.equal((await (await api('/drive/files')).json()).total, before)
			const restored = await api(project + current)
			assert.equal(Buffer.compare(Buffer.from(await restored.arrayBuffer()), poster), 0)
			await page.goto(base + '/projects')
			await btn(page, '预览 极夜勘探').click()
			await expect(page.locator('.preview .cover img')).toBeVisible()
			await capture('library')
			await page.goto(board)
		}
		await editor()
		await btn(panel, '移除背景').click()
		await capture('delete')
		await btn(dialog, '确认移除').click()
		await expect(panel).toContainText('背景已移除')
		assert.equal((await api(project + current)).status, 404)
		assert.ok(requests.every((r) => r.tag))
		await btn(panel, '返回项目').click()
		await expect(page.locator('.ba-board')).toBeVisible()
		await expect(image).toHaveCount(0)
		if (test || small) {
			const before = art.length
			for (const path of [
				'/calendar?project=' + fixture.readonly,
				'/calendar',
				'/projects/history?project=' + fixture.project,
				'/compass?project=' + fixture.project,
			]) {
				await page.goto(base + path)
				await expect(page.locator('.mast')).toBeVisible()
				await expect(btn(page, '项目操作')).toHaveCount(0)
				if (path.startsWith('/calendar')) {
					await page.locator('.calendar-screen .new:visible').first().click()
					const p = dialog.getByRole('combobox', { name: '项目' })
					await expect(p).toHaveValue(path === '/calendar' ? String(fixture.project) : '0')
					await capture(path === '/calendar' ? 'default' : 'readonly')
					await btn(dialog, '关闭').first().click()
				}
			}
			assert.equal(art.length, before)
			await page.goto(base + '/projects/' + fixture.readonly + '/settings/background')
			await expect(panel).toContainText('当前仅可查看')
			await capture('protected')
			await expect(btn(panel, '本地图片')).toHaveCount(0)
		}
		if (test) {
			// No upstream contact. Inject capability and replies at the browser boundary.
			const picture = {
				id: 'PX_1',
				url: 'photo-12345',
				blur_hash: '',
				info: { unsplash_id: 'PX_1', author: 'example', author_name: '示例' },
			}
			let sent,
				lookups = 0,
				images = 0
			await page.route(base + '/api/v2/info', async (r) => {
				const upstream = await r.fetch({ maxRedirects: 0 })
				return r.fulfill({
					response: upstream,
					json: { ...(await upstream.json()), enabled_background_providers: ['upload', 'unsplash'] },
				})
			})
			await page.route(base + '/api/v2/backgrounds/unsplash/**', async (r) => {
				const u = new URL(r.request().url())
				if (u.pathname.endsWith('/search')) {
					if (u.searchParams.get('q') === '冰原') lookups++
					return r.fulfill({ json: { items: [picture], page: 1, total: 1, per_page: 1, total_pages: 1 } })
				}
				if (u.pathname.includes('/images/PX_1')) images++
				return r.fulfill({ body: poster, contentType: 'image/png' })
			})
			await page.route(base + '/api/v2' + project + '/backgrounds/unsplash', async (r) => {
				const req = r.request()
				if (req.method() === 'PUT' && tag.test(req.headers()['if-match'])) sent = req.postDataJSON()
				return r.fulfill({ status: 412, json: { detail: 'stale' } })
			})
			await page.goto(base + project + '/settings/background')
			await panel.getByLabel('搜索 Unsplash').fill('冰原')
			assert.equal(lookups, 0)
			await btn(panel, '搜索').click()
			await btn(panel, '预览 示例').click()
			await expect(confirm).toBeEnabled()
			await expect(panel.locator('.live a')).toHaveAttribute('href', /^https:\/\/unsplash\.com\/@example\?/)
			await capture('attribution')
			await confirm.click()
			await expect(panel).toContainText('本次没有覆盖')
			assert.deepEqual(sent, picture)
			assert.equal(lookups, 1)
			assert.equal(images, 2)
		}
		storageState = await context.storageState()
		assert.deepEqual(errors, [])
		assert.deepEqual(attempts, [])
	} catch (e) {
		await page.screenshot({ path: out + '/background-' + w + '-error.png' })
		console.log('failure', w, errors, attempts, requests, checks.slice(-6))
		throw e
	} finally {
		await context.close()
	}
}
try {
	const other = {
		username: 'profile' + randomBytes(5).toString('hex'),
		password: randomBytes(20).toString('hex'),
	}
	for (const user of [login, other])
		execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(user) })
	token = (await (await api('/login', other)).json()).token
	assert.ok(token)
	const readonly = await (await api('/projects', { title: '勘探只读' })).json()
	assert.ok((await api('/projects/' + readonly.id + '/users', { username: who, permission: 0 })).ok)
	token = (await (await api('/login', login)).json()).token
	assert.ok(token)
	const p = await (await api('/projects', { title: '极夜勘探' })).json()
	const detail = await api('/projects/' + p.id)
	assert.match(detail.headers.get('x-astering-background-etag') ?? '', tag)
	const kinds = Object.fromEntries((await detail.json()).views.map((v) => [v.view_kind, v.id]))
	fixture = { project: p.id, readonly: readonly.id, ...kinds }
	assert.ok(p.id && kinds.kanban)
	assert.ok(
		(
			await api(
				'/user/settings/general',
				{ frontend_settings: { default_view: 'kanban', background_brightness: 65 } },
				'PATCH',
			)
		).ok,
	)
	const tasks = ['潮位传感器安装', '近海灯塔测绘', '测向设备装箱', '地形标记及巡检', '安排雪线补给'].map(
		(title, i) => ({ title, priority: i + 1 }),
	)
	assert.ok((await api('/projects/' + p.id + '/tasks/bulk', { tasks })).ok)
	for (const [w, h] of [
		[1366, 720],
		[320, 640],
		[390, 844],
		[768, 915],
		[900, 845],
		[2048, 1070],
	])
		await run(w, h)
	console.log('Background checks passed')
} finally {
	await browser.close()
}
