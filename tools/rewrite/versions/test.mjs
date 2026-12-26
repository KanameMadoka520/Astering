import { chromium, expect as baseExpect } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import assert from 'node:assert/strict'
const { LAB_LOGIN, LAB_ORIGIN: backend } = process.env
assert.ok(
	LAB_LOGIN &&
		process.env.DATABASE_URL?.endsWith('/candidate') &&
		/^http:\/\/127\.0\.0\.1:\d+$/.test(backend),
)
const expect = baseExpect.configure({ timeout: 15000 })
const base = backend
const out = process.env.VERSIONS_EVIDENCE ?? mkdtempSync('/tmp/astering-versions-')
mkdirSync(out, { recursive: true })
const browser = await chromium.launch({
	args: [],
})
const errors = []
const context = () => browser.newContext({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai' })
const desktop = await context()
const phone = await browser.newContext({
	locale: 'zh-CN',
	timezoneId: 'Asia/Shanghai',
	hasTouch: true,
	isMobile: true,
})
let token
const call = async (path, body, method) => {
	const response = await fetch(backend + '/api/v2' + path, {
		method: method || (body ? 'POST' : 'GET'),
		redirect: 'error',
		headers: {
			'content-type': 'application/json',
			...(token ? { Authorization: 'Bearer ' + token } : {}),
		},
		body: body ? JSON.stringify(body) : undefined,
	})
	assert.ok(response.ok, path + ' ' + response.status)
	return response.status === 204 ? null : response.json()
}

const btn = (loc, name) => loc.getByRole('button', { name, exact: true })
async function signIn(page, path, name = 'mapper') {
	await page.goto(base + path)
	await page.locator('input[autocomplete=username],.version-ui,.mast .identity').first().waitFor()
	if (await page.locator('input[autocomplete=username]').count()) {
		await page.locator('input[autocomplete=username]').fill(name)
		await page.locator('#password').fill(LAB_LOGIN)
		await page.locator('button[type=submit]').click()
		await page.locator('input[autocomplete=username]').waitFor({ state: 'hidden' })
		if (new URL(page.url()).pathname !== path) await page.goto(base + path)
	}
}
const stamp = '里程碑 ' + String(Date.now()).slice(-8)
const smoke = process.env.VERSIONS_SMOKE === '1'
async function seed(page, width) {
	const project = await call('/projects', { title: stamp + ' · 站台维护 ' + width })
	const current = '/projects/' + project.id
	const url = current + '/versions'
	const task = await call(current + '/tasks', { title: '归档巡检单' })
	const detail = '/tasks/' + task.id
	const png = await page.evaluate(() => {
		const canvas = document.createElement('canvas')
		canvas.width = 300
		canvas.height = 120
		const ctx = canvas.getContext('2d')
		ctx.fillStyle = '#ffde00'
		ctx.fillRect(0, 0, 300, 120)
		ctx.fillStyle = '#101010'
		ctx.font = 'bold 34px monospace'
		ctx.fillText('A / 01', 31, 72)
		return canvas.toDataURL('image/png').split(',')[1]
	})
	const binary = Buffer.from(png, 'base64')
	const body = new FormData()
	body.append('file', new Blob([binary], { type: 'image/png' }), 'checkpoint.png')
	const upload = await fetch(backend + '/api/v2/drive/files', {
		method: 'POST',
		headers: { Authorization: 'Bearer ' + token },
		body,
	})
	assert.equal(upload.status, 200)
	const file = (await upload.json()).file_id
	const linked = await call('/drive/files/' + file + '/attach', { task_id: task.id, revision: 1 })
	const src = '/api/v2' + detail + '/attachments/' + linked.id
	await call(
		detail,
		[{ op: 'replace', path: '/description', value: '<p>维护记录</p><img alt="归档照片" src="' + src + '">' }],
		'PATCH',
	)
	for (const [username, permission] of [
		['reader', 0],
		['editor', 1],
	])
		await call(current + '/users', { username, permission })
	return { project, current, url, detail, task, binary, file }
}
async function run(w, h) {
	const test = w === 1366
	const context = w < 600 ? phone : desktop
	const page = await context.newPage()
	await page.setViewportSize({ width: w, height: h })
	const { current, url, detail, task, binary } = await seed(page, w)
	const root = page.locator('.version-ui')
	const modal = page.locator('dialog[open]').last()
	const button = (name) => btn(root, name)
	const action = (name) => btn(modal, name)
	const aside = root.locator('.version-detail')
	const submit = btn(aside, '恢复到此版本')
	const saveIds = [],
		restoreIds = []
	let external = 0,
		stale = test,
		drop = test
	let writeCount = 0
	page.on('pageerror', (err) => errors.push(err.name))
	await page.route('**/*', async (r) => {
		const request = r.request(),
			u = new URL(request.url())
		if (u.origin !== base) {
			external++
			return r.abort()
		}
		const path = u.pathname
		if (path.includes('/versions') && !['GET', 'HEAD'].includes(request.method())) {
			assert.ok(path.startsWith('/api/v2' + url))
			writeCount++
			if (path === '/api/v2' + url) {
				saveIds.push(request.postDataJSON().request_id)
				if (test && saveIds.length === 1) {
					const result = await r.fetch()
					assert.equal(result.status(), 200)
					return r.abort('failed')
				}
			} else if (path.endsWith('/restore')) {
				restoreIds.push(request.postDataJSON().request_id)
				if (stale) {
					stale = false
					await call(detail, [{ op: 'replace', path: '/title', value: '并发修改的巡检单' }], 'PATCH')
				} else if (drop) {
					drop = false
					const result = await r.fetch()
					assert.equal(result.status(), 200)
					return r.abort('failed')
				}
			}
		}
		return r.continue()
	})
	async function capture(name, source = page) {
		await source.evaluate(() => document.fonts.ready)
		await source.waitForTimeout(120)
		await source.screenshot({ path: out + '/versions-' + w + '-' + name + '.png' })
		const overflow = await source.evaluate(() =>
			[
				...document.querySelectorAll(
					'body,.mast,.version-ui,.version-ui header,.version-ui .workspace,.version-ui .panel,.version-ui .actions,.version-ui .catalogue,.version-ui .fold,.version-ui .sides,dialog[open],dialog[open] .inner,dialog[open] footer,.impact',
				),
			]
				.filter((el) => el.clientHeight && el.scrollWidth > el.clientWidth + 1)
				.map((el) => [el.className, el.scrollWidth - el.clientWidth]),
		)
		console.log(w, name, overflow)
		assert.deepEqual(errors, [])
		assert.deepEqual(overflow, [])
		assert.equal(external, 0)
	}
	try {
		await signIn(page, current)
		await btn(page.locator('.mast'), '项目操作').click()
		await page.getByRole('link', { name: '历史版本' }).click()
		await button('保存版本').waitFor()
		await expect(root.locator('.label')).toContainText('保存点')
		await root.locator('.daily summary').click()
		await button('开启每日保存').click()
		await button('关闭每日保存').waitFor()
		assert.equal((await call(url + '/schedule')).enabled, true)
		await capture('daily')
		await button('关闭每日保存').click()
		await button('开启每日保存').waitFor()
		await root.locator('.daily summary').click()
		await button('保存版本').click()
		await expect(action('保存版本')).toBeDisabled()
		await modal.getByRole('textbox').fill(stamp)
		await capture('new')
		await action('保存版本').click()
		if (test) {
			await expect(modal.getByRole('alert')).toContainText('请求编号')
			await action('保存版本').click()
			assert.ok(saveIds[0] && saveIds[0] === saveIds[1])
		}
		await expect(aside).toContainText('无需恢复')
		await expect(submit).toBeDisabled()
		await capture('same')
		const history = await call(url)
		assert.equal(history.total, 1)
		const target = history.items[0].id
		const selected = url + '?version=' + target
		await btn(aside, '保存的内容').click()
		await aside.locator('select').selectOption('task')
		await aside.locator('.fold').filter({ hasText: task.title }).click()
		const image = aside.locator('.attachment')
		await btn(image, '预览图片').click()
		await expect(image.locator('img')).toBeVisible()
		await expect.poll(() => image.locator('img').evaluate((n) => n.naturalWidth)).toBe(300)
		await image.scrollIntoViewIfNeeded()
		await capture('image')
		if (test) {
			const downloaded = page.waitForEvent('download')
			await btn(image, '下载').click()
			const chunks = []
			for await (const chunk of await (await downloaded).createReadStream()) chunks.push(chunk)
			assert.ok(Buffer.concat(chunks).equals(binary))
		}
		await call(detail + '/comments', { comment: '保留这条事实记录' })
		await call(detail, [{ op: 'replace', path: '/title', value: '待核对的新巡检单' }], 'PATCH')
		await call(current + '/tasks', { title: '临时任务' })
		await page.goto(base + selected)
		await expect(submit).toBeEnabled()
		await expect(aside).toContainText('1 条评论')
		await capture('impact')
		await aside.locator('.fold').filter({ hasText: task.title }).first().click()
		const comparison = aside.locator('.comparison')
		await expect(comparison).toContainText('待核对的新巡检单')
		await expect(comparison).toContainText(task.title)
		await comparison.scrollIntoViewIfNeeded()
		await capture('compare')
		if (test) {
			for (const username of ['reader', 'editor']) {
				const other = await browser.newContext({ locale: 'zh-CN' })
				const p = await other.newPage()
				await signIn(p, selected, username)
				const area = p.locator('.version-ui')
				await expect(area).toContainText('只有项目管理员')
				await expect(btn(area, '保存版本')).toHaveCount(username === 'reader' ? 0 : 1)
				await expect(area.locator('.daily')).toHaveCount(0)
				await expect(btn(area, '恢复到此版本')).toHaveCount(0)
				await expect(btn(area, '删除保存点')).toHaveCount(0)
				await capture(username, p)
				await other.close()
			}
			await page.bringToFront()
		}
		await submit.click()
		await expect(modal).toContainText('1 条评论')
		await capture('confirm')
		await action('确认恢复').click()
		if (test) {
			await expect(modal.getByRole('alert')).toContainText('变化')
			await expect(action('确认恢复')).toHaveCount(0)
			await capture('stale')
			assert.equal((await call(url)).total, 1)
			await action('关闭并核对').click()
			await expect(submit).toBeEnabled()
			await submit.click()
			await action('确认恢复').click()
			await expect(modal.getByRole('alert')).toContainText('请求编号')
			await action('确认恢复').click()
		}
		const link = root.getByRole('link', { name: '查看恢复前的保存点' })
		await link.waitFor()
		await expect(aside).toContainText('无需恢复')
		if (test) {
			assert.equal(restoreIds.length, 3)
			assert.ok(restoreIds[1] && restoreIds[1] !== restoreIds[0] && restoreIds[2] === restoreIds[1])
		}
		assert.equal((await call(detail)).title, task.title)
		assert.equal((await call(url)).total, 3)
		assert.equal((await call(detail + '/comments')).total, 1)
		await capture('restored')
		await link.click()
		await expect(submit).toBeEnabled()
		await submit.click()
		await action('确认恢复').click()
		await expect(aside).toContainText('无需恢复')
		assert.equal((await call(detail)).title, test ? '并发修改的巡检单' : '待核对的新巡检单')
		assert.equal((await call(url)).total, 5)
		await page.goto(base + selected)
		await btn(aside, '删除保存点').click()
		await expect(modal).toContainText('30 天')
		await expect(action('永久删除')).toBeDisabled()
		await modal.getByRole('textbox').fill(stamp)
		await capture('delete')
		await action('永久删除').click()
		await expect(root).toContainText('已删除此保存点')
		assert.equal((await call(url)).total, 4)
		assert.equal((await call(detail + '/comments')).total, 1)
		await capture('timeline')
		assert.ok(writeCount >= 6)
	} catch (e) {
		await page.screenshot({ path: out + '/versions-' + w + '-error.png' })
		console.log('Errors', errors, new URL(page.url()).pathname)
		throw e
	} finally {
		await page.close()
	}
}
try {
	token = (await call('/login', { username: 'mapper', password: LAB_LOGIN })).token
	for (const [w, h] of smoke
		? [
				[1366, 720],
				[320, 640],
			]
		: [
				[1366, 720],
				[320, 640],
				[390, 844],
				[768, 915],
				[900, 845],
				[2048, 1070],
			])
		await run(w, h)
	console.log('Project history checks passed')
} finally {
	await browser.close()
}
