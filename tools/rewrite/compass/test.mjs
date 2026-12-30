import { randomBytes } from 'node:crypto'
import { chromium, expect as baseExpect } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: backend } = process.env
const login = {
	username: 'studio' + randomBytes(5).toString('hex'),
	password: randomBytes(20).toString('hex'),
}
assert.ok(process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(backend))
const expect = baseExpect.configure({ timeout: 15000 })
const base = backend
const out = process.env.COMPASS_EVIDENCE ?? mkdtempSync('/tmp/astering-compass-')
mkdirSync(out, { recursive: true })
const browser = await chromium.launch({
	args: ['--enable-unsafe-swiftshader'],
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

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
const labels = [
	'每一次抉择，先看方向',
	'十年后仍在发光的工作',
	'让想法拥有第一步',
	'雪线以北，一段远行',
	'在天色将明时写下',
]
const intro = [
	'保持好奇，也记得求证。',
	'创造属于自己的选择。',
	'行动比愿望更接近理想。',
	'风掠过山谷。',
	'抬头看星空，低头看手中的事。',
]
const kinds = ['principle', 'vision', 'action', 'memory', 'note']
const stamp = String(Date.now()).slice(-8)
async function fixtures() {
	execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(login) })
	token = (await call('/login', login)).token
	const image = execFileSync('python3', [
		'-B',
		'-c',
		"import runpy,sys;sys.stdout.buffer.write(runpy.run_path('../server/crates/app/src/drive/interop.py')['png']())",
	])
	const body = new FormData()
	body.append('file', new Blob([image], { type: 'image/png' }), 'map-' + stamp + '.png')
	const uploaded = await fetch(backend + '/api/v2/drive/files', {
		method: 'POST',
		headers: { Authorization: 'Bearer ' + token },
		body,
	})
	assert.equal(uploaded.status, 200)
	const { file_id } = await uploaded.json()
	const space = await call('/compass/spaces', {
		title: '夜航手册',
		theme: 'aurora',
		motto: '记录行动，让一路走来的点滴渐成星群。',
		introduction: '<p>写给现在和未来的自己。</p>',
	})
	const key = '/compass/spaces/' + space.id
	let first
	for (let i = 0; i < 11; i++) {
		const j = i % 5
		const created = await call(key + '/entries', {
			title: labels[j] + (i >= 5 ? ' · ' + (i + 1) : ''),
			pinned: i === 0,
			kind: kinds[j],
			theme: i < 5 ? 'inherit' : ['aurora', 'solar', 'nebula', 'ink'][i % 4],
			state: 'active',
			category: '天文观察',
			quote: intro[j],
			tags: ['复盘', '出发点'],
			content:
				'<h2>怎样看清远处的路</h2><p>从最容易弄错的地方开始，把已知的证据一一列在面前。远方再清楚，也需要先找到脚下的那一步。</p><h3>今天可以做的事</h3><ul><li>记录观察时的天气。</li><li>把结论和猜测写在不同的地方。</li></ul><p><a href="https://example.org">阅读资料</a></p><img src="https://invalid.invalid/track">' +
				(i === 0 ? '<img data-compass-image="' + file_id + '" alt="星轨参考图">' : ''),
		})
		if (i === 0) first = created
	}
	return { id: space.id, key, file: file_id, first }
}
async function check(width, height, seed) {
	const page = await (width < 580 ? phone : desktop).newPage()
	await page.setViewportSize({ width, height })
	if (width !== 1366 || process.env.CS_STATIC) await page.emulateMedia({ reducedMotion: 'reduce' })
	page.setDefaultTimeout(20000)
	const { id, key, first } = seed
	const root = page.locator('.cs'),
		button = (name) => root.getByRole('button', { name, exact: true })
	const dialog = page.locator('dialog[open]').last(),
		command = (name) => dialog.getByRole('button', { name, exact: true })
	const field = (name) => page.getByLabel(name, { exact: true })
	let external = 0,
		stale = 0,
		gets = 0
	page.on('pageerror', (err) => {
		errors.push(err.message)
		console.log('client fault', err.message)
	})
	page.on('response', (r) => {
		if (r.status() >= 400 && !r.url().endsWith('/token/refresh'))
			console.log('HTTP', r.status(), new URL(r.url()).pathname)
	})
	await page.route('**/*', (route) => {
		const url = new URL(route.request().url())
		if (url.origin !== base) {
			external++
			return route.abort()
		}
		if (url.pathname.endsWith(key + '/entries') && route.request().method() === 'GET') gets++
		return route.continue()
	})
	const capture = async (name) => {
		await page.evaluate(() => document.fonts.ready)
		await page.waitForTimeout(140)
		await page.screenshot({ path: out + '/cs-' + width + '-' + name + '.png' })
		const score = await page.evaluate(() => {
			const roots = [
				...document.querySelectorAll(
					'body,.cs,.cs header,.cs-page,.cs-inner,.cs-paper,.poster .type,.instrument,.cs .line,.cs .item,.cs article,dialog[open],dialog[open] .inner,dialog[open] footer',
				),
			].filter((el) => el.clientHeight)
			return roots
				.filter((e) => e.scrollWidth - e.clientWidth > 1)
				.map((e) => [e.tagName, e.className, e.scrollWidth - e.clientWidth])
		})
		console.log(width, name, score)
		assert.deepEqual(score, [])
		assert.deepEqual(errors, [])
		assert.equal(external, 0)
	}
	try {
		await page.goto(base + key)
		await page.locator('input[autocomplete=username],.cs').first().waitFor()
		if (await page.locator('input[autocomplete=username]').count()) {
			await page.locator('input[autocomplete=username]').fill(login.username)
			await page.locator('#password').fill(login.password)
			await page.locator('button[type=submit]').click()
			await root.waitFor()
			if (new URL(page.url()).pathname !== key) await page.goto(base + key)
		}
		const link = page.locator('[data-entry="' + first.id + '"]')
		await link.waitFor()
		await capture('library')
		const snapshots = gets
		const gallery = button('图册')
		const lines = button('列表')
		await gallery.click()
		await expect(gallery).toHaveAttribute('aria-pressed', 'true')
		await expect(root.locator('[data-print]')).toHaveCount(11)
		assert.equal(
			await root
				.locator('.plate use')
				.evaluateAll((nodes) => nodes.every((item) => item.getBBox().width > 0)),
			true,
		)
		await root.locator('.results').evaluate((node) => {
			const list = node.closest('.cs-page')
			list.scrollTop +=
				node.getBoundingClientRect().top -
				list.getBoundingClientRect().top -
				node.previousElementSibling.offsetHeight
		})
		await capture('plates')
		await lines.click()
		await expect(root.locator('[data-print]')).toHaveCount(0)
		await expect(root.locator('[data-entry]')).toHaveCount(11)
		assert.equal(gets, snapshots)
		await capture('lines')
		if (width === 1366 || width === 320) {
			await page.reload()
			await expect(lines).toHaveAttribute('aria-pressed', 'true')
			await expect(root.locator('[data-print]')).toHaveCount(0)
		}
		await gallery.focus()
		await page.keyboard.press('Enter')
		await expect(root.locator('[data-print]')).toHaveCount(11)

		await button('星图仪').click()
		const scope = page.locator('.instrument')
		await scope.waitFor()
		await scope.evaluate((node) => node.scrollIntoView({ block: 'center' }))
		if (width === 1366 && !process.env.CS_STATIC) {
			await expect(page.locator('canvas.ready')).toHaveCount(1)
			await button('拆解').click()
			await page.waitForTimeout(900)
			await capture('exploded')
			await button('复位').click()
		}
		await scope.getByRole('button', { name: /原则/ }).click()
		await expect(page.locator('[data-entry]')).toHaveCount(3)
		await page.waitForTimeout(550)
		await capture('atlas')
		if (width === 1366 && !process.env.CS_STATIC) {
			const track = page.locator('canvas.ready')
			const canvas = await track.elementHandle()
			await page.waitForTimeout(850)
			await page.evaluate(() => {
				const gl = document.querySelector('canvas.ready').getContext('webgl2')
				window.graphFrames = 0
				const original = gl.clear.bind(gl)
				gl.clear = (...args) => {
					window.graphFrames++
					return original(...args)
				}
			})
			await page.waitForTimeout(600)
			assert.equal(await page.evaluate(() => window.graphFrames), 0)
			await button('收起星图仪').click()
			assert.equal(await canvas.evaluate((c) => c.getContext('webgl2').isContextLost()), true)
			await canvas.dispose()
			if (process.env.CS_STRESS) {
				const style = await page.addStyleTag({
					content:
						'.instrument .scope {height:220px!important; min-height:220px!important;width:460px!important}',
				})
				for (let n = 1; n <= 100; n++) {
					await button('星图仪').click()
					await track.waitFor()
					const handle = await track.elementHandle()
					await button('收起星图仪').click()
					assert.equal(await handle.evaluate((c) => c.getContext('webgl2').isContextLost()), true)
					await handle.dispose()
					if (n % 10 === 0) console.log('Released WebGL', n)
				}
				await style.evaluate((el) => el.remove())
			}
		} else await button('收起星图仪').click()
		const cold = gets
		await page.locator('.kind button').last().click()
		await expect(page.locator('[data-entry]')).toHaveCount(2)
		await page.locator('.kind button').nth(1).click()
		await expect(page.locator('[data-entry]')).toHaveCount(3)
		await expect(page.locator('.cs .rail [role=status]')).toHaveCount(0)
		assert.ok(gets === cold + 1 || gets === cold + 2)
		const hot = gets
		await page.locator('.kind button').last().click()
		await expect(page.locator('[data-entry]')).toHaveCount(2)
		await page.locator('.kind button').nth(1).click()
		await expect(page.locator('[data-entry]')).toHaveCount(3)
		assert.equal(gets, hot)
		await capture('switch')
		await button('筛选').click()
		await command('应用').waitFor()
		await capture('filters')
		await command('应用').click()
		await link.click()
		await button('编辑').waitFor()
		const entry = '/compass/entries/' + first.id
		await capture('read')
		await root.locator('article .expand').first().scrollIntoViewIfNeeded()
		await expect(root.locator('article img[src^="blob:"]')).toHaveCount(1)
		await expect(root.locator('article img:not([src^="blob:"])')).toHaveCount(0)
		await capture('photo')
		await button('阅读偏好').click()
		await command('保存偏好').click()
		await button('书库').click()
		await link.waitFor()
		assert.equal(new URL(page.url()).searchParams.get('kind'), 'principle')
		await link.click()
		await button('条目操作').click()
		await command('导出条目').click()
		const zip = dialog.getByRole('checkbox')
		await zip.check()
		await capture('export')
		const download = page.waitForEvent('download')
		await dialog.locator('button.solid').click()
		const file = await download
		assert.match(file.suggestedFilename(), /[.]zip$/)
		const data = readFileSync(await file.path())
		assert.equal(data.subarray(0, 2).toString(), 'PK')
		assert.ok(data.includes(Buffer.from('.png')))
		if (await dialog.count()) await command('关闭窗口').click()
		await button('编辑').click()
		await field('条目标题').waitFor()
		await capture('edit')
		await root.locator('.cs-photo').first().scrollIntoViewIfNeeded()
		await expect(root.locator('[contenteditable=true] img[src^="blob:"]')).toHaveCount(1)
		await capture('edit-photo')
		if (width === 1366) {
			await field('条目标题').fill('改变 · ' + first.title)
			await page.waitForTimeout(950)
			await page.reload()
			await expect(field('条目标题')).toHaveValue('改变 · ' + first.title)
			await button('保存').click()
			await expect(root.getByRole('status')).toContainText('已保存 · 修订 2')
			await expect(field('条目标题')).toHaveValue('改变 · ' + first.title)
			assert.equal((await call(entry)).title, '改变 · ' + first.title)
			await button('阅读条目').click()
			await button('编辑').waitFor()
			await root.getByRole('link', { name: '版本历史', exact: true }).click()
			await root.locator('.version').filter({ hasText: 'REV 1 ' }).click()
			await button('恢复这一版').waitFor()
			await capture('history')
			await button('恢复这一版').click()
			await command('确认恢复').click()
			await button('编辑').waitFor()
			const restored = await call(entry)
			assert.equal(restored.title, first.title)
			assert.equal(restored.revision, 3)
			await button('编辑').click()
			await field('条目标题').fill('本地草稿')
			await call(entry, { revision: restored.revision, title: '远端修订' }, 'PATCH')
			await button('保存').click()
			await button('放弃草稿，使用新版本').waitFor()
			await capture('conflict')
			await button('放弃草稿，使用新版本').click()
			await expect(field('条目标题')).toHaveValue('远端修订')
		}
		await page.goto(base + key + '/settings')
		await button('从网盘选择').waitFor()
		await capture('settings')
	} catch (e) {
		await page.screenshot({ path: out + '/cs-' + width + '-error.png' })
		console.log('Errors', errors, new URL(page.url()).pathname)
		console.log((await root.locator('article, .issue').allTextContents()).join(' ').slice(-150))
		throw e
	} finally {
		await page.close()
	}
}
try {
	console.log('Compass evidence', out)
	const fixture = await fixtures()
	for (const [w, h] of [
		[1366, 720],
		[320, 640],
		[390, 844],
		[768, 915],
		[900, 845],
		[2048, 1070],
	])
		await check(w, h, fixture)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
