/** Real entitlement gate plus local synthetic UI contract. Time entry calls never leave this browser. */
import { chromium, expect as baseExpect } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: base } = process.env
assert.ok(process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))
const expect = baseExpect.configure({ timeout: 15000 })
const out = process.env.TIME_EVIDENCE ?? mkdtempSync('/tmp/astering-time-')
mkdirSync(out, { recursive: true })
const account = async () => {
	const login = {
		username: 'profile' + randomBytes(5).toString('hex'),
		password: randomBytes(20).toString('hex'),
	}
	execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(login) })
	const request = async (path, body, method, credential) => {
		assert.ok(path.startsWith('/') && !path.includes('/bark/test'))
		const res = await fetch(base + '/api/v2' + path, {
			method: method ?? (body ? 'POST' : 'GET'),
			redirect: 'error',
			headers: {
				'Content-Type': 'application/json',
				...(credential ? { Authorization: 'Bearer ' + credential } : {}),
			},
			body: body ? JSON.stringify(body) : undefined,
		})
		assert.ok(res.ok, 'HTTP ' + res.status + ' for ' + path)
		return res.status === 204 ? undefined : res.json()
	}
	const token = (await request('/login', login)).token
	assert.ok(token)
	const api = (path, body, method) => request(path, body, method, token)
	return { login, api, user: await api('/user') }
}
const actor = await account()
const project = await actor.api('/projects', { title: '勘测记录' })
const browser = await chromium.launch()
const btn = (loc, name) => loc.getByRole('button', { name, exact: true })
const failures = [],
	external = []
const realGate = (await actor.api('/info')).enabled_pro_features
assert.ok(!realGate?.includes('time_tracking'), 'Only use a disabled, isolated candidate for this test.')
let memory
async function trial(width, height, simulate) {
	const context = await browser.newContext({
		locale: 'zh-CN',
		viewport: { width, height },
		storageState: memory,
		isMobile: width < 600,
		hasTouch: width < 600,
	})
	const p = await context.newPage()
	const popup = p.locator('dialog[open]').last()
	p.setDefaultTimeout(15000)
	let attempts = 0
	const clock = Date.now()
	const baseRow = {
		id: 1,
		user_id: actor.user.id + 1,
		project_id: project.id,
		task_id: 0,
		comment: '团队成员的记录',
		start_time: new Date(clock - 7200000).toISOString(),
		end_time: new Date(clock - 3600000).toISOString(),
	}
	let records = [baseRow]
	const live = () => records.find((item) => item.user_id === actor.user.id && !item.end_time)
	p.on('pageerror', (e) => failures.push(e.name))
	await p.route('**/*', async (r) => {
		const url = new URL(r.request().url()),
			path = url.pathname
		if (url.origin !== base) {
			external.push(url.protocol)
			return r.abort()
		}
		if (simulate && path === '/api/v2/info') {
			const res = await r.fetch()
			return r.fulfill({
				response: res,
				json: { ...(await res.json()), enabled_pro_features: ['time_tracking'] },
			})
		}
		const root = '/api/v2/time-entries'
		if (!path.startsWith(root)) return r.continue()
		attempts++
		if (!simulate) return r.abort()
		const method = r.request().method()
		if (path === root && method === 'GET') {
			const filter = url.searchParams.get('filter')
			const items = filter.includes('end_time = null') ? records.filter((e) => e === live()) : records
			return r.fulfill({ json: { items, total: items.length, total_pages: 1 } })
		}
		if (path === root + '/timer/stop') {
			const current = live()
			assert.ok(current)
			current.end_time = new Date().toISOString()
			return r.fulfill({ json: current })
		}
		if (path === root && method === 'POST') {
			const body = r.request().postDataJSON()
			assert.equal(body.project_id, project.id)
			assert.ok(!body.task_id)
			if (!body.end_time && live()) live().end_time = new Date().toISOString()
			const row = { ...body, user_id: actor.user.id, id: records.length + 1, task_id: 0 }
			records.push(row)
			return r.fulfill({ status: 201, json: row })
		}
		const id = Number(path.split('/').at(-1))
		const row = records.find((r) => r.id === id)
		assert.equal(row?.user_id, actor.user.id)
		if (method === 'GET') return r.fulfill({ headers: { etag: '"v1"' }, json: row })
		assert.equal(r.request().headers()['if-match'], '"v1"')
		if (method === 'DELETE') {
			records = records.filter((e) => e.id !== id)
			return r.fulfill({ status: 204 })
		}
		if (method === 'PUT') {
			Object.assign(row, r.request().postDataJSON())
			return r.fulfill({ json: row })
		}
		throw Error('Unsupported request ' + method)
	})
	async function capture(label) {
		await p.evaluate(() => document.fonts.ready)
		await p.waitForTimeout(140)
		await p.screenshot({ path: out + '/time-' + width + '-' + label + '.png' })
		const wide = await p.evaluate(() =>
			['html', '.integration', '.integral', '.integral section', 'dialog[open]', 'dialog .inner'].filter(
				(s) => {
					const el = document.querySelector(s)
					return el && el.scrollWidth > el.clientWidth + 1
				},
			),
		)
		assert.deepEqual(wide, [])
		assert.deepEqual(external, [])
		assert.deepEqual(failures, [])
		console.log(width, label)
	}
	try {
		await p.goto(base + '/time-tracking')
		if (!memory) {
			await p.locator('input[autocomplete=username]:visible').fill(actor.login.username)
			await p.locator('#password').fill(actor.login.password)
			await p.locator('button[type=submit]').click()
			await p.locator('input[autocomplete=username]').waitFor({ state: 'hidden' })
			if (!p.url().includes('/time-tracking')) await p.goto(base + '/time-tracking')
		}

		if (!simulate) {
			await expect(p.getByText('此站点未开放工时追踪。')).toBeVisible()
			await expect(p.locator('a[href="/time-tracking"]')).toHaveCount(0)
			assert.equal(attempts, 0)
			await capture('disabled')
			return
		}
		const article = p.locator('.integral article')
		await expect(article).toHaveCount(1)
		await expect(btn(article, '编辑')).toHaveCount(0)
		await btn(p, '记录工时').click()
		await popup.locator('select').selectOption({ label: '#' + project.id + ' · ' + project.title })
		await popup.getByLabel('备注').fill('整理资料')
		await btn(popup, '补上到现在的工时').click()
		await capture('new')
		await btn(popup, '保存工时').click()
		await expect(article).toHaveCount(2)
		await expect(btn(p, '编辑')).toHaveCount(1)
		await capture('entries')
		await btn(p, '编辑').click()
		await popup.getByLabel('备注').fill('完成记录')
		await btn(popup, '保存工时').click()
		await expect(article.nth(1)).toContainText('完成记录')
		await btn(p, '删除').click()
		await btn(popup, '确认删除').click()
		await expect(article).toHaveCount(1)
		await btn(p, '筛选').click()
		await btn(popup, '近 7 天').click()
		await popup.locator('select').selectOption({ label: '#' + project.id + ' · ' + project.title })
		await capture('filters')
		await btn(popup, '应用筛选').click()
		await expect(p).toHaveURL(new RegExp('project=' + project.id))
		await btn(p, '记录工时').click()
		await popup.getByLabel('持续计时', { exact: false }).check()
		await btn(popup, '开始计时').click()
		await expect(btn(p, '停止计时')).toBeEnabled()
		await capture('active')
		await btn(p, '停止计时').click()
		await btn(popup, '确认停止').click()
		await expect(p.locator('.summary')).toContainText('当前没有运行中的计时器')
		assert.ok(!live())
	} catch (e) {
		await p.screenshot({ path: out + '/time-' + width + '-error.png' })
		console.log('failure', width, failures, external)
		throw e
	} finally {
		memory = await context.storageState()
		await context.close()
	}
}
try {
	for (const [w, h] of [
		[1366, 720],
		[320, 640],
	]) {
		await trial(w, h, false)
		await trial(w, h, true)
	}
	console.log('Real disabled gate and simulated client-only time contract passed.')
} finally {
	await browser.close()
}
