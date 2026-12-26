import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { build, preview } from 'vite'
import { chromium, firefox, webkit, expect } from '@playwright/test'

const {
	ASTERING_FIXTURE_PASSWORD: password,
	ASTERING_FIXTURE_API: api,
	ASTERING_FIXTURE_MODEL: simulator,
	ASTERING_FIXTURE_LONG: long,
	ASTERING_FIXTURE_SHORT: short,
	ENGINE = 'chromium',
} = process.env
assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(api) && long && short && password)
if (simulator) assert.match(simulator, /^http:\/\/127\.0\.0\.1:\d+$/)
const out = '../server/target/conversations-browser/' + ENGINE
mkdirSync(out, { recursive: true })
const testBuild = {
	build: { outDir: '../server/target/conversations-browser/build', emptyOutDir: true },
	cacheDir: '../server/target/conversations-vite',
	logLevel: 'error',
}
await build(testBuild)
const server = await preview({
	...testBuild,
	preview: {
		host: '127.0.0.1',
		port: 13786,
		strictPort: true,
		proxy: simulator ? { '/api/v2/ai/': simulator, '/api/': api } : { '/api/': api },
	},
})
const base = server.resolvedUrls.local[0]
assert.equal(server.config.preview.proxy['/api/'], api)
if (simulator) assert.equal(Object.keys(server.config.preview.proxy)[0], '/api/v2/ai/')
const browser = await { chromium, webkit, firefox }[ENGINE].launch({
	executablePath: process.env.BROWSER_PATH,
})
const errors = []
async function shot(page, name) {
	await page.evaluate(() => document.fonts.ready)
	await page.screenshot({ path: out + '/' + name + '.png' })
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, name)
}
async function check(width, lang = 'zh-CN') {
	const mobile = width <= 760
	const name = width + '-' + lang
	const p = await browser.newPage({
		viewport: { width, height: mobile ? 800 : 885 },
		hasTouch: mobile,
		locale: lang,
		timezoneId: 'Asia/Shanghai',
	})
	p.setDefaultTimeout(12000)
	const reads = []
	await p.addInitScript(() => {
		if (window === window.top) {
			// Inspect the exact, pre-print document without opening OS dialogs.
			const original = HTMLBodyElement.prototype.append
			HTMLBodyElement.prototype.append = function (...nodes) {
				original.apply(this, nodes)
				for (const node of nodes)
					if (node instanceof HTMLIFrameElement) {
						const frame = node.contentWindow
						frame.print = () => {
							const doc = node.contentDocument
							window.printSnapshot = {
								turns: doc.querySelectorAll('h2').length,
								images: doc.images.length,
								decoded: doc.images[0]?.naturalWidth,
								missing: doc.body.textContent.includes('不可用 · missing.png'),
								relative: doc.querySelector('img')?.previousElementSibling?.textContent,
							}
							frame.dispatchEvent(new Event('afterprint'))
						}
					}
			}
		}
	})
	p.on('request', (req) => {
		if (req.url().endsWith('/read')) reads.push(new URL(req.url()).pathname)
	})
	p.on('pageerror', (err) => {
		errors.push(err.message.slice(0, 150))
		console.log('page error', errors.at(-1))
	})
	p.on('request', (req) => {
		if (new URL(req.url()).hostname === 'example.test') errors.push('external media requested')
	})
	p.on('response', (res) => {
		if (res.status() >= 400 && !res.url().includes('token/refresh'))
			console.log('status', res.status(), new URL(res.url()).pathname.slice(0, 40))
	})
	if (width === 430) await p.addInitScript(() => localStorage.setItem('astering.ui.theme', 'dark'))
	try {
		await p.goto(base + 'ai?chat=' + long)
		await p.locator('input[autocomplete=username]').fill('synthetic-reader')
		await p.locator('#password').fill(password)
		await p.locator('button[type=submit]').click()
		await p.locator('.ar-viewport article[data-index="999"]').waitFor()
		const last = p.locator('[data-index="999"]')
		await expect(last.locator('.ar-content')).toContainText('近岸测线')
		await expect(last.locator('a[href^="https://example.test"]')).toHaveAttribute('target', '_blank')
		await p.waitForTimeout(330)
		await shot(p, name)
		const dims = await p.evaluate(() => {
			const reader = document.querySelector('.ar-viewport')
			const last = reader.querySelector('[data-index="999"]')
			const r = reader.getBoundingClientRect()
			return {
				dom: document.querySelectorAll('*').length,
				items: reader.querySelectorAll('article').length,
				visibleHeight: Math.round(r.height),
				gap: Math.round(r.bottom - last.getBoundingClientRect().bottom),
				overflow: reader.scrollWidth - reader.clientWidth,
			}
		})
		console.log('viewport', name, JSON.stringify(dims))
		assert.ok(dims.items < 20 && Math.abs(dims.gap) < 5 && dims.overflow === 0)
		if (!mobile) {
			await expect.poll(() => reads.some((url) => url.includes(long))).toEqual(true)
			await expect(p.locator('.ar-entry.here .ar-unread')).toHaveCount(0)
			await p.locator('.ar-jump .digits').click()
			await p.locator('.ar-jump input').fill('501')
			await p.locator('.ar-jump input').press('Enter')
			await p.locator('.ar-viewport [data-index="500"]').waitFor()
		}
		await p.locator('.ar-jump .icon-key').first().click()
		await p.locator('.ar-viewport [data-index="0"]').waitFor()
		await p.locator('.ar-jump .icon-key').last().click()
		await last.waitFor()
		if (mobile) {
			await p.locator('.ar-bar button').first().click()
			await p.locator('.ar-history[open]').waitFor()
			await p.waitForTimeout(210)
			await shot(p, name + '-history')
		}
		const list = p.locator('.ar-directory:visible')
		await list.locator('.ar-search input').fill('接下来')
		await expect(list.locator('.ar-entry')).toHaveCount(1)
		await list.locator('.ar-entry a').click()
		await p.waitForURL(/chat=/)
		await expect(p.locator('.ar-title')).toContainText('接下来')
		assert.equal(new URL(p.url()).searchParams.get('chat'), short)
		if (!mobile) {
			await p.goBack()
			await last.waitFor()
			await p.goForward()
			await expect(p.locator('.ar-title')).toContainText('接下来')
			await p.locator('.ar-jump .icon-key').first().click()
			await p.locator('.ar-thumbnail').click()
			await expect(p.locator('.ar-preview[open] img')).toHaveCount(1)
			await p.keyboard.press('Escape')
			await p.locator('.ar-bar .ar-wide').click()
			await p.getByRole('button', { name: '打印或保存为 PDF' }).click()
			await p.waitForFunction(() => window.printSnapshot)
			assert.deepEqual(await p.evaluate(() => window.printSnapshot), {
				turns: 2,
				images: 1,
				decoded: 48,
				missing: true,
				relative: '定位 αΣ',
			})
			await p.locator('.ar-bar .ar-wide').click()
			const dl = p.waitForEvent('download')
			await p.getByRole('button', { name: 'JSON', exact: true }).click()
			assert.match((await dl).suggestedFilename(), /\.json$/)
			await p
				.locator('.ar-draft input')
				.setInputFiles({ name: 'observations.txt', mimeType: 'text/plain', buffer: Buffer.from('synthetic') })
			await p.getByRole('button', { name: '上传原件' }).click()
			await p.locator('.ar-draft .ar-file').waitFor()
			await p.locator('.ar-draft .ar-file button').last().click()
			await expect(p.locator('.ar-draft .ar-file')).toHaveCount(0)
			await p.getByRole('button', { name: '从网盘选择' }).click()
			await p.locator('.library .record[title="observations.txt"]').click()
			await p.locator('.bulk button.highlight').click()
			await expect(p.locator('.ar-draft .ar-file')).toHaveCount(1)
			await p.locator('.ar-draft .ar-file button').last().click()
			await expect(p.locator('.ar-draft .ar-file')).toHaveCount(0)
			await p.locator('.ar-bar button').last().click()
			await p.getByRole('button', { name: '重命名' }).click()
			await p.locator('.ar-modal[open] input').fill('接下来一周的安排 02')
			await p.getByRole('button', { name: '保存' }).click()
			await expect(p.locator('.ar-title')).toContainText('02')
		}
		await shot(p, name + '-short')
		if (!mobile) {
			await p.locator('.ar-jump .icon-key').first().click()
			await p.locator('[data-index="0"] footer button').last().click()
			await expect(p.locator('.ar-title small')).toContainText('1 轮')
			const branch = new URL(p.url()).searchParams.get('chat')
			assert.ok(branch !== short && branch !== long)
			await p.locator('.ar-bar button').last().click()
			await p.getByRole('button', { name: '删除', exact: true }).click()
			await p.getByRole('button', { name: '永久删除' }).click()
			await expect(p.locator('.ar-landing')).toBeVisible()
			assert.equal(new URL(p.url()).searchParams.has('chat'), false)
		}
		if (simulator) await interact(p, name, width, mobile)
	} catch (error) {
		await p.screenshot({ path: out + '/' + name + '-failed.png' }).catch(() => {})
		throw error
	} finally {
		await p.close()
	}
}
async function interact(p, name, width, mobile) {
	await p
		.locator('.ar-bar button[title]')
		.filter({ has: p.locator('svg.lucide-plus') })
		.click()
	const chat = '模拟 ' + width
	await p.locator('.ar-modal[open] input').fill(chat)
	await p.locator('.ar-modal[open] form button').click()
	await expect(p.locator('.ar-title')).toContainText(chat)
	const send = p.locator('.ar-send')
	const box = p.locator('.ar-composer textarea')
	await box.fill('simulate_wait')
	await send.click()
	await p.locator('.ar-stop').waitFor()
	await expect(p.locator('.ar-content')).toContainText('模拟结果')
	await box.fill('补充 ' + width)
	await send.click()
	await expect(p.locator('.ar-steer')).toContainText('补充 ' + width)
	await expect(p.locator('.ar-content')).toContainText('模拟结果 · 补充 ' + width)
	await shot(p, name + '-running')
	await box.fill('simulate_stop')
	await send.click()
	await p.locator('.ar-stop').click()
	await p.locator('.ar-profile').waitFor()
	const menu = p.locator('.ar-config[open]')
	await p.locator('.ar-profile').click()
	await menu.locator('select').first().selectOption('plan')
	await menu.locator('button.solid').click()
	await box.fill('simulate_review')
	if (mobile) await send.click()
	else await box.press('Enter')
	await p.locator('.ar-waiting button.solid').click()
	await expect(menu.locator('pre').last()).toContainText('7')
	await shot(p, name + '-review')
	await menu.locator('textarea').fill('{"value":12}')
	await menu.locator('button.action').last().click()
	await p.locator('.ar-waiting button.solid').click()
	await expect(menu.locator('pre').last()).toContainText('12')
	await menu.locator('button.solid').click()
	await expect(p.locator('.ar-content').last()).toContainText('simulated')
	await shot(p, name + '-completed')
	await p.locator('.ar-profile').click()
	await menu.locator('details > summary').click()
	await menu.locator('button.ar-compact').click()
	await expect(p.locator('.ar-waiting')).toContainText('1/1')
	await p.locator('.ar-profile').waitFor()
	await p.locator('.ar-title').click()
	await expect(p.locator('.ar-modal[open] details')).toContainText('合成摘要')
	await p.keyboard.press('Escape')
	console.log('agent events, steer, stop, preview, edit, approve and compact OK', name)
}
try {
	await check(1440)
	await check(390)
	await check(320, 'en')
	await check(430, 'en')
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
	await server.close()
}
