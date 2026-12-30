import { grants } from './delegate-journey.mjs'
import { tape } from './tape-journey.mjs'
import { steering } from './steering-journey.mjs'
import { legacyDraft } from './legacy-draft-journey.mjs'
import { accountCertificates, isolate } from './isolation-journey.mjs'
import { boardReview } from './board-journey.mjs'
import { recovery } from './recovery-journey.mjs'
import { displays } from './display-journey.mjs'
import { uploadJourney } from './transfer-journey.mjs'
import { tidyJourney } from '../speech/tidy-journey.mjs'
import assert from 'node:assert/strict'
import { freshDraft, welcome, savedReceipts } from './welcome-journey.mjs'
import { dockJourney } from './companion-journey.mjs'
import { dictate, navigate, voiceFixture } from '../speech/journey.mjs'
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
const accounts = process.env.ASTERING_ACCOUNT_ONLY === '1'
if (accounts) assert.ok(simulator && process.env.ASTERING_TEST_GATE)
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
		https: accounts ? accountCertificates() : undefined,
		strictPort: true,
		proxy: simulator
			? { '/api/v2/ai/': simulator, '/api/v2/user/settings/tcy-ai/mcp': simulator, '/api/': api }
			: { '/api/': api },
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
async function compactFailureReading(p, name) {
	// The native dialog makes the transcript inert while it remains measurable.
	const viewport = p.locator('.ar-viewport')
	const failure = p.locator('[data-compact-failure]')
	const status = failure.getByRole('status')
	const retry = failure.getByRole('button', { name: 'Retry summary', exact: true })
	const diagnostics = failure.getByRole('button', { name: 'Compaction diagnostics', exact: true })
	const report = p.getByRole('dialog', { name: 'Compaction diagnostics', exact: true })
	const details = report.locator('[data-report-summary]')
	const measure = () =>
		viewport.evaluate((view) => {
			const bounds = view.getBoundingClientRect()
			const rows = Array.from(view.querySelectorAll('article[data-index]'))
			const anchor = rows.find((row) => {
				const rect = row.getBoundingClientRect()
				return rect.top < bounds.bottom - 16 && rect.bottom > bounds.top + 16
			})
			const last = rows.find((row) => row.dataset.index === '999')
			const compact = document.querySelector('[data-compact-failure]')
			return {
				height: Math.round(Math.min(bounds.bottom, innerHeight) - Math.max(bounds.top, 0)),
				items: rows.length,
				top: view.scrollTop,
				gap: last ? bounds.bottom - last.getBoundingClientRect().bottom : null,
				anchor: anchor?.dataset.index,
				offset: anchor?.getBoundingClientRect().top,
				overflow: Math.max(
					view.scrollWidth - view.clientWidth,
					compact.scrollWidth - compact.clientWidth,
					document.documentElement.scrollWidth - innerWidth,
				),
			}
		})
	const settled = () =>
		viewport.evaluate(
			(view) =>
				new Promise((resolve, reject) => {
					let top = view.scrollTop
					let frames = 0
					const deadline = performance.now() + 2000
					function sample() {
						frames = view.scrollTop === top ? frames + 1 : 0
						top = view.scrollTop
						if (frames >= 8) resolve()
						else if (performance.now() > deadline) reject(new Error('Transcript scroll did not settle'))
						else requestAnimationFrame(sample)
					}
					requestAnimationFrame(sample)
				}),
		)
	function readable(position) {
		assert.ok(
			position.height >= 480 && position.items < 20 && position.anchor !== undefined,
			JSON.stringify(position),
		)
		assert.equal(position.overflow, 0)
	}
	function latest(position) {
		readable(position)
		assert.ok(position.gap !== null && Math.abs(position.gap) < 5, JSON.stringify(position))
	}
	function sameText(before, after) {
		readable(after)
		assert.equal(after.anchor, before.anchor)
		assert.ok(Math.abs(after.offset - before.offset) < 5, JSON.stringify({ before, after }))
	}
	async function inspect(before, screenshot) {
		await diagnostics.press('Enter')
		await expect(report).toBeVisible()
		await expect(details).toContainText('Input Not reported · Output Not reported')
		await expect(details).toContainText('Stop reason · Not reported')
		assert.equal(await report.evaluate((node) => node.scrollWidth - node.clientWidth), 0)
		await settled()
		sameText(before, await measure())
		if (screenshot) await shot(p, screenshot)
		await p.keyboard.press('Escape')
		await expect(report).toBeHidden()
		await expect(diagnostics).toBeFocused()
		await settled()
		const after = await measure()
		sameText(before, after)
		return after
	}
	await expect(status).toContainText('The last summary failed.')
	await expect(status).toContainText('Conversation history is preserved.')
	await expect(status).toBeInViewport({ ratio: 1 })
	await expect(failure).not.toContainText('Not reported')
	await expect(retry).toBeEnabled()
	await expect(retry).toBeInViewport({ ratio: 1 })
	assert.ok(
		await retry.evaluate((button) => {
			const rect = button.getBoundingClientRect()
			const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
			return rect.height >= 44 && button.contains(hit)
		}),
		'The retry action should be directly tappable',
	)
	await expect(diagnostics).toBeInViewport({ ratio: 1 })
	await settled()
	const bottom = await measure()
	latest(bottom)
	await shot(p, name + '-compact-failure')
	latest(await inspect(bottom))
	await viewport.focus()
	await p.keyboard.press('PageUp')
	await expect.poll(async () => bottom.top - (await measure()).top).toBeGreaterThan(150)
	await settled()
	const reading = await measure()
	readable(reading)
	const after = await inspect(reading, name + '-compact-diagnostics')
	console.log(
		'320 summary failure',
		JSON.stringify({
			height: bottom.height,
			gap: bottom.gap,
			manualMovement: bottom.top - reading.top,
			drift: after.offset - reading.offset,
		}),
	)
	await p.getByRole('button', { name: 'Latest turn', exact: true }).click()
	await p.locator('.ar-viewport article[data-index="999"]').waitFor()
	await settled()
	latest(await measure())
}
async function check(width, lang = 'zh-CN') {
	const mobile = width <= 760
	const name = width + '-' + lang
	const options = {
		ignoreHTTPSErrors: accounts,
		// WebKit routes requests from active service workers outside Playwright
		// interception. Keep synthetic project and voice routes inside the intercepted page.
		serviceWorkers:
			accounts ||
			process.env.ASTERING_BOARD_REVIEW_ONLY === '1' ||
			(ENGINE === 'webkit' && process.env.ASTERING_VOICE_ONLY === '1')
				? 'block'
				: 'allow',
		viewport: { width, height: mobile ? 800 : 885 },
		hasTouch: mobile,
		locale: lang,
		timezoneId: 'Asia/Shanghai',
	}
	const p = accounts ? await (await browser.newContext(options)).newPage() : await browser.newPage(options)
	p.setDefaultTimeout(accounts ? 20000 : 12000)
	const voice = await voiceFixture(p)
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
	p.on('requestfailed', (req) => {
		const route = new URL(req.url()).pathname
		if (
			/^\/assets\/[a-zA-Z0-9._-]+$/.test(route) ||
			['/api/v2/user', '/api/v2/user/token/refresh'].includes(route)
		)
			console.log('transport', route, req.failure()?.errorText?.slice(0, 72))
	})
	p.on('response', (res) => {
		if (res.status() >= 400 && !res.url().includes('token/refresh'))
			console.log(
				'status',
				res.status(),
				res.request().method(),
				new URL(res.url()).pathname.replace(/[0-9a-f]{8}[0-9a-f-]{28}/g, '{uuid}').slice(0, 70),
			)
	})
	if (width === 430) await p.addInitScript(() => localStorage.setItem('astering.ui.theme', 'dark'))
	try {
		await p.goto(base + 'ai?chat=' + long)
		await p.locator('input[autocomplete=username]').fill('synthetic-reader')
		await p.locator('#password').fill(password)
		await p.locator('button[type=submit]').click()
		await p.locator('.ar-viewport article[data-index="999"]').waitFor()
		if (accounts) {
			await isolate({ p, base, browser, options, shot, name, password, voice })
			return
		}
		if (simulator && process.env.ASTERING_DELEGATE_ONLY === '1') {
			await grants(p, base, shot, name, short)
			return
		}
		if (simulator && process.env.ASTERING_COMPACT_ONLY === '1') {
			await interact(p, name, width, mobile)
			return
		}
		if (simulator && process.env.ASTERING_TAPE_ONLY === '1') {
			await tape(p, shot, name)
			return
		}
		if (simulator && process.env.ASTERING_STEERING_ONLY === '1') {
			await steering(p, shot, name)
			return
		}
		if (simulator && process.env.ASTERING_LEGACY_DRAFT_ONLY === '1') {
			await legacyDraft(p, base, name, short)
			await profile(p, name)
			return
		}
		if (simulator && process.env.ASTERING_BOARD_REVIEW_ONLY === '1') {
			await boardReview(p, base, shot, name, short)
			return
		}
		if (simulator && process.env.ASTERING_RECOVERY_ONLY === '1') {
			await recovery(p, base, shot, name, width === 320 ? 47 : 44)
			return
		}
		if (simulator && process.env.ASTERING_DISPLAY_ONLY === '1') {
			await displays(p, base, shot, name)
			await configure(p, name)
			return
		}
		if (simulator && process.env.ASTERING_TRANSFER_ONLY === '1') {
			await uploadJourney(p, base, shot, name)
			return
		}
		if (simulator && process.env.ASTERING_TIDY_ONLY === '1') {
			await tidyJourney(p, voice, base, shot, name)
			return
		}
		if (simulator && process.env.ASTERING_WELCOME_ONLY === '1') {
			await savedReceipts(p, base, shot, name)
			await welcome(p, base, shot, name)
			return
		}
		if (process.env.ASTERING_VOICE_ONLY === '1' || process.env.ASTERING_DOCK_ONLY === '1') {
			await navigate(p, voice, base, shot, name, false)
			if (simulator && process.env.ASTERING_DOCK_ONLY === '1') await dockJourney(p, shot, name, mobile, base)
			return
		}
		const last = p.locator('[data-index="999"]')
		await expect(last.locator(':scope > .ar-user')).toContainText('还需复核的事项')
		await expect(last.locator(':scope > .ar-content')).toContainText('近岸测线')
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
		if (width === 320 && lang === 'en') await compactFailureReading(p, name)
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
				.locator('.ar-draft input[type="file"]')
				.setInputFiles({ name: 'observations.txt', mimeType: 'text/plain', buffer: Buffer.from('synthetic') })
			await p.getByRole('button', { name: '上传原件' }).click()
			await p.locator('.ar-draft .ar-file').waitFor()
			await p.locator('.ar-draft .ar-file button').last().click()
			await expect(p.locator('.ar-draft .ar-file')).toHaveCount(0)
			await p.getByRole('button', { name: '添加附件' }).click()
			await p.getByRole('menuitem', { name: '从网盘选择' }).click()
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
		if (simulator) {
			await savedReceipts(p, base, shot, name)
			await welcome(p, base, shot, name)
			await interact(p, name, width, mobile)
			await profile(p, name)
			if (ENGINE === 'chromium') await dictate(p, voice, shot, name)
			await configure(p, name)
			await navigate(p, voice, base, shot, name, ENGINE === 'chromium')
			await dockJourney(p, shot, name, mobile, base)
		}
	} catch (error) {
		await p.screenshot({ path: out + '/' + name + '-failed.png' }).catch(() => {})
		throw error
	} finally {
		await p.close()
	}
}
async function interact(p, name, width, mobile) {
	await freshDraft(p)
	const send = p.locator('.ar-send')
	const box = p.locator('.ar-composer textarea')
	await box.fill('simulate_wait')
	await send.click()
	await p.waitForURL(/chat=/)
	await p.locator('.ar-stop').waitFor()
	await expect(p.locator('.ar-title')).toContainText('simulate_wait')
	await expect(p.locator('.ar-content').last()).toContainText('模拟结果')
	await box.fill('补充 ' + width)
	await send.click()
	await expect(p.locator('.ar-steer')).toContainText('补充 ' + width)
	await expect(p.locator('article[data-index="0"] > .ar-content')).toContainText('模拟结果 · 补充 ' + width)
	await shot(p, name + '-running')
	await box.fill('simulate_stop')
	await send.click()
	await p.locator('.ar-stop').click()
	await p.locator('.ar-profile').waitFor()
	await box.fill('simulate_clarify')
	await send.click()
	const pick = p.locator('.ar-choices button').last()
	await pick.click()
	await expect(box).toHaveValue('十一点')
	await box.fill('十一点十分')
	await p.locator('.ar-composer .action.solid').click()
	await expect(p.locator('.ar-clarified').last()).toContainText('十一点十分')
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
	await menu.locator('[data-search-mode]').selectOption('required')
	await menu.locator('button.solid').click()
	await box.fill('simulate_web')
	await send.click()
	const sources = p.locator('.ar-sources').last()
	await expect(sources).toContainText('Library')
	await expect(sources).not.toHaveAttribute('open', '')
	await sources.locator('summary').click()
	await expect(sources.locator('a')).toHaveAttribute('target', '_blank')
	await expect(sources.locator('small')).toContainText('<b>plain text</b>')
	await shot(p, name + '-sources')
	await p.locator('.ar-profile').click()
	await expect(menu.locator('[data-search-mode]')).toHaveValue('auto')
	await menu.locator('[data-delegate]').check()
	await menu.locator('button.solid').click()
	await box.fill('simulate_group')
	await send.click()
	const group = p.locator('[data-group]').last()
	await expect(group.locator('summary').first()).toContainText('2 / 2')
	await group.locator('summary').first().click()
	await group.locator('details').first().locator('summary').click()
	await expect(group).toContainText('核实完成')
	await shot(p, name + '-group')
	await p.locator('.ar-profile').click()
	await expect(menu.locator('[data-delegate]')).not.toBeChecked()
	await menu.locator('details > summary').click()
	await menu.locator('button.ar-compact').click()
	await expect(p.locator('.ar-waiting')).toContainText('1/1')
	await p.locator('.ar-profile').waitFor()
	await p.locator('.ar-title').click()
	const summary = p.locator('.ar-modal[open] [data-compaction]').first()
	await summary.locator('summary').click()
	await expect(summary).toContainText('合成摘要')
	const warning = summary.locator('[data-compaction-outcome]')
	await expect(warning).toContainText(/(未完成回合|Incomplete turns)\s+1\b/)
	await expect(warning).toContainText(/(操作成功|Succeeded)\s+1\b/)
	await warning.scrollIntoViewIfNeeded()
	assert.ok(await summary.evaluate((el) => el.scrollWidth - el.clientWidth <= 1))
	await shot(p, name + '-compact-evidence')
	await warning.locator('button').click()
	await expect(p.locator('.ar-modal[open]')).toHaveCount(0)
	await expect(p.locator('.ar-viewport article[data-index="1"] .ar-user')).toBeInViewport()
	console.log('agent events, steer, stop, preview, edit, approve and compact OK', name)
}
try {
	if (accounts) await check(Number(process.env.ASTERING_ACCOUNT_WIDTH ?? 1440))
	else {
		await check(1440)
		if (!process.env.ASTERING_CONVERSATIONS_SMOKE) await check(390)
		await check(320, 'en')
		if (!process.env.ASTERING_CONVERSATIONS_SMOKE) await check(430, 'en')
	}
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
	await server.close()
}

async function configure(p, name) {
	await p.goto(base + 'user/settings/ai')
	const panel = p.locator('.ar-settings')
	const row = panel.locator('[data-arona-connection=only]')
	const box = panel.locator('dialog[open]')
	await row.waitFor()
	await shot(p, name + '-connections')
	await row.locator('[data-test-connection]').click()
	await box.locator('[data-test-now]').click()
	await expect(box.locator('[data-check-result]')).toContainText('模拟结果')
	await shot(p, name + '-check')
	await p.keyboard.press('Escape')
	await row.locator('[data-copy]').click()
	await expect(box.locator('input[name=api_key]')).toHaveValue('')
	// The catalog is simulated in this browser. Provider pagination is separately
	// exercised by the Rust loopback integration test.
	let fetches = 0
	const catalog = '**/api/v2/ai/models'
	await p.route(catalog, async (route) => {
		const req = route.request().postDataJSON()
		assert.equal(req.id, 'only')
		assert.ok(!req.api_key)
		fetches++
		await route.fulfill({
			json: {
				endpoint: 'https://synthetic.example/v1/models',
				truncated: true,
				details: [
					...Array.from({ length: 44 }, (_, i) => ({ id: 'lab-' + i })),
					{
						id: 'artemis-lab',
						name: 'Artemis',
						context_window: 32000,
						max_output_tokens: 16000,
						input_types: ['text', 'image'],
					},
				],
			},
		})
	})
	await box.locator('[data-list-models]').click()
	await expect(box.locator('[data-listed-model]')).toHaveCount(30)
	await box.locator('[data-model-search]').fill('Artemis')
	await expect(box.locator('[data-listed-model]')).toHaveCount(1)
	await shot(p, name + '-models')
	await box.locator('[data-listed-model]').click()
	await expect(box.locator('input[name=model]')).toHaveValue('artemis-lab')
	const capability = box.locator('[data-model-hints] button')
	await expect(capability).toBeEnabled()
	await expect(box.locator('[data-model-context]')).not.toHaveValue('32000')
	await capability.click()
	await expect(box.locator('[data-model-context]')).toHaveValue('32000')
	await expect(box.locator('[data-model-output]')).toHaveValue('16000')
	await expect(box.locator('[data-model-input]')).toHaveValue('image')
	await expect(capability).toBeDisabled()
	await box.locator('input[name=api_key]').fill('temporary')
	await expect(capability).toHaveCount(0)
	await box.locator('input[name=api_key]').fill('')
	assert.equal(fetches, 1)
	await p.unroute(catalog)
	await box.locator('[data-search-config]').click()
	await box.locator('[data-probe-search]').click()
	await expect(box.locator('[data-probe-result]')).toBeVisible()
	await shot(p, name + '-probe')
	await box.locator('[data-connection-save]').click()
	const copy = panel.locator('[data-arona-connection]').filter({ hasText: 'artemis-lab' })
	await copy.waitFor()
	await copy.locator('[data-share]').click()
	await box.locator('.ar-recipient input').check()
	await box.locator('select').selectOption({ index: 4 })
	await p.waitForTimeout(210)
	await shot(p, name + '-share')
	await box.locator('[data-review-share]').click()
	await box.locator('[data-confirm-share]').click()
	await expect(box.locator('[data-revoke]')).toBeVisible()
	await box.locator('[data-revoke]').click()
	await box.locator('[data-confirm-share]').click()
	await expect(box.locator('[data-revoke]')).toHaveCount(0)
	await expect(box.locator('.ar-saved')).toHaveCount(1)
	await p.keyboard.press('Escape')
	await copy.locator('[data-remove]').click()
	await box.locator('[data-remove-confirm]').click()
	await expect(copy).toHaveCount(0)
	await p.locator('[data-tab=transcription]').click()
	await panel.locator('[data-connection-add]').click()
	await expect(box.locator('select[data-preset] option')).toHaveCount(14)
	await box.locator('select[data-preset]').selectOption({ index: 8 })
	await box.locator('input[name=name]').fill('asr-test')
	await p.waitForTimeout(210)
	await shot(p, name + '-speech')
	await box.locator('[data-connection-save]').click()
	const asr = panel.locator('[data-arona-connection]').filter({ hasText: 'asr-test' })
	await asr.waitFor()
	const id = await asr.getAttribute('data-arona-connection')
	const selection = panel.locator('[data-default-role=transcription]')
	await selection.selectOption(id)
	await expect(selection).toHaveValue(id)
	await asr.locator('[data-remove]').click()
	await box.locator('[data-remove-confirm]').click()
	await expect(asr).toHaveCount(0)
	await expect(selection).toHaveValue('')
	await panel.locator('[data-mcp-tab]').click()
	await p.locator('[data-mcp-add]').click()
	await box.locator('[data-mcp-name]').fill('Lab tool')
	await box.locator('[data-mcp-url]').fill('https://remote.invalid/mcp')
	await box.locator('[data-mcp-key]').fill('lab-key')
	await box.locator('[data-mcp-reads]').fill('inspect')
	await box.locator('input[type=checkbox]').first().check()
	await box.locator('[data-mcp-test]').click()
	await expect(box.locator('[data-mcp-evidence]')).toContainText('inspect')
	await box.locator('[data-mcp-key]').fill('')
	await expect(box.locator('[data-mcp-evidence]')).toHaveCount(0)
	await box.locator('[data-mcp-key]').fill('lab-key')
	await box.locator('[data-mcp-save]').click()
	const saved = panel.locator('article').filter({ hasText: 'Lab tool' })
	await saved.locator('button').first().click()
	await expect(box.locator('[data-mcp-key]')).toHaveValue('')
	await box.locator('[data-mcp-url]').fill('https://other.invalid/mcp')
	await expect(box.locator('[data-mcp-test]')).toBeDisabled()
	// A changed destination may only be saved as a disabled connection.
	await expect(box.locator('[data-mcp-key]')).toBeEmpty()
	await expect(box.locator('[data-mcp-reads]')).toBeEmpty()
	await expect(box.locator('[data-mcp-reads]')).toBeDisabled()
	for (const label of [
		/允许在对话中选择此连接|Enable for conversation selection/,
		/^允许写入$|^Allow writes$/,
	]) {
		const control = box.getByRole('checkbox', { name: label })
		await expect(control).not.toBeChecked()
		await expect(control).toBeDisabled()
	}
	await expect(box.locator('[data-mcp-save]')).toBeEnabled()
	await shot(p, name + '-mcp')
	p.once('dialog', (dialog) => dialog.accept())
	await p.keyboard.press('Escape')
	await saved.locator('button').last().click()
	await box.locator('footer button').last().click()
	await expect(saved).toHaveCount(0)
	console.log('MCP catalog, destination change, save, redaction and delete OK', name)
	assert.equal(await panel.evaluate((el) => el.scrollWidth > el.clientWidth), false, name)
	console.log('settings copy, grant, revoke, speech presets, role and delete OK', name)
}

async function profile(p, name) {
	const modal = p.locator('.ar-scenarios[open]')
	const settings = p.locator('.ar-config[open]')
	const open = async () => {
		await p.locator('.ar-profile').click()
		await settings.locator('[data-scenarios]').click()
		await modal.locator('[data-scenario]').waitFor()
	}
	const apply = async () => {
		await modal.locator('[data-apply]').click()
		await expect(settings.locator('[data-scenarios]')).toBeFocused()
		await settings.locator('header .icon-key').click()
		await expect(p.locator('.ar-profile')).toBeFocused()
	}
	await open()
	const choose = modal.locator('[data-scenario]')
	await choose.selectOption('ask')
	await modal.locator('[data-module=notes]').selectOption('read')
	await modal.locator('[data-budget=max_rounds]').fill('41')
	await modal.locator('[data-profile-name]').fill('轻量查询')
	await expect(modal.locator('[data-create]')).toBeDisabled()
	await modal.locator('[data-budget=max_rounds]').fill('8')
	await modal.locator('[data-create]').click()
	await expect(choose).toHaveValue(/^custom-/)
	const key = await choose.inputValue()
	await modal.locator('[data-default]').click()
	await expect(modal.locator('[data-default]')).toBeDisabled()
	await expect(modal.locator('[data-profile-name]')).toBeEnabled()
	await modal.locator('[data-profile-name]').fill('轻量查询更新')
	await modal.locator('[data-update]').click()
	await expect(modal.locator('[data-profile-name]')).toBeEnabled()
	await expect(modal.locator('[data-update]')).toBeDisabled()
	await modal.locator('[data-prompt] summary').click()
	await expect(modal.locator('pre').first()).toContainText('find_tools')
	await modal.locator('[data-scenario]').scrollIntoViewIfNeeded()
	await modal.locator('.ap-editor').evaluate((el) => (el.scrollTop = 0))
	await shot(p, name + '-scenarios')
	assert.equal(await modal.locator('.ap-editor').evaluate((el) => el.scrollWidth > el.clientWidth), false)
	await apply()
	await expect(p.locator('.ar-profile')).toContainText('轻量查询更新')
	const before = await p.locator('.ar-composer textarea').inputValue()
	await open()
	await expect(choose).toHaveValue(key)
	await expect(modal.locator('[data-module=notes]')).toHaveValue('read')
	await modal.locator('[data-remove]').click()
	await modal.locator('[data-confirm-remove]').click()
	await expect(choose).toHaveValue('full')
	await expect(p.locator('[data-profile-restricted] button')).toHaveText(/重新选择模板|Choose a profile/)
	await expect(p.locator('.ar-profile strong')).toHaveText(/选择模板|Choose profile/)
	await expect(p.locator('.ar-composer textarea')).toHaveValue(before)
	await expect(p.locator('.ar-send')).toBeDisabled()
	await choose.selectOption('ask')
	await apply()
	await expect(p.locator('.ar-profile strong')).toHaveText(/查询与建议|Ask/)
	await expect(p.locator('[data-profile-restricted]')).toHaveCount(0)
	await expect(p.locator('.ar-composer textarea')).toHaveValue(before)
	if (before) await expect(p.locator('.ar-send')).toBeEnabled()
	await expect(modal).toHaveCount(0)
	console.log('scenario create, validate, default, update, inspect, apply and delete OK', name)
}
