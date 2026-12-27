import { chromium, expect as baseExpect } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
const { LAB_ORIGIN: backend } = process.env
const who = 'studio' + randomBytes(5).toString('hex')
const login = { username: who, password: randomBytes(20).toString('hex') }
assert.ok(process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(backend))
const expect = baseExpect.configure({ timeout: 15000 })
const base = backend
const out = process.env.NOTES_EVIDENCE ?? mkdtempSync('/tmp/astering-notes-')
mkdirSync(out, { recursive: true })
const browser = await chromium.launch({
	args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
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
		headers: { 'content-type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
		body: body ? JSON.stringify(body) : undefined,
	})
	assert.ok(response.ok, path + ' ' + response.status)
	return response.status === 204 ? null : response.json()
}

const title = '河谷研究 · 现场记录'
const initial =
	'## 观测安排\n\n出发前请复查北坡传感器，确认采样精度。\n\n- 整理本周数据\n- 与团队复核边界\n\n[项目](/projects) / [资料](https://example.org)\n\n<img src="https://invalid.invalid/track">\n\n[测试](javascript:alert(0))'
const stamp = String(Date.now()).slice(-8)
async function fixtures() {
	execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(login) })
	token = (await call('/login', login)).token
	for (const [title, content] of [
		['野外日志 · 光照与风向', '早上的风从山谷向北吹，林线附近的积雪刚开始消退。'],
		['值守交接', '换班前要检查备用电源和机柜，返程前记得把标定用的卡尺留给晚班。'],
		['下周读书会', '以海上灯塔的脉冲规律为例，讨论怎样标记一段时间。'],
		['冬日航线 · 草图', '太阳落山前沿南岸再走一遍，找出两座测站都能看见的地方。'],
	])
		await call('/notes', { title, content })

	const note = await call('/notes', { title, content: initial, pinned: true })
	const key = '/notes/' + note.id
	const other = await call('/notes', {
		title: '回声峡谷研究站 · 研究计划与摘要',
		content: '星光和海岸线交汇。在本周的实验前整理此前的调研记录。',
	})
	let match = 0
	for (let i = 1; i <= 101; i++) {
		const segment = await call(key + '/segments', {
			client_id: crypto.randomUUID(),
			text:
				i === 38
					? '观测记录唯一词 ' + stamp
					: '第 ' + i + ' 段。低温区域的日照时间很短，采样间隔需要重新确认。',
			start_ms: i * 2000,
			end_ms: i * 2000 + 1900,
			captured_at: '2031-06-16T08:10:00Z',
			timezone: 'UTC',
			timing_estimated: i % 2 === 1,
		})
		if (i === 38) match = segment.id
	}
	return { id: note.id, match, other: other.id, key }
}
async function check(width, height, seed) {
	const page = await (width < 580 ? phone : desktop).newPage()
	await page.setViewportSize({ width, height })

	page.setDefaultTimeout(30000)

	let gets = 0,
		readConnections = 0
	await page.addInitScript(() => {
		window.__events = []
		if (!globalThis.AudioWorklet) return
		const load = AudioWorklet.prototype.addModule
		AudioWorklet.prototype.addModule = function (url, ...args) {
			const path = new URL(url, location.href).pathname
			window.__events.push('worklet ' + path)
			return load.call(this, url, ...args).then(
				() => window.__events.push('ready'),
				(e) => {
					window.__events.push(e.name)
					throw e
				},
			)
		}
	})
	page.on('requestfailed', (r) => {
		if (r.url().includes('Pcm')) console.log('PCM failed', r.failure()?.errorText)
	})
	const { id, key, match, other } = seed
	const root = page.locator('.notebook')
	const button = (name) => root.getByRole('button', { name, exact: true })
	const dialog = page.locator('dialog[open]')
	const command = (name) => dialog.getByRole('button', { name, exact: true })
	const field = (name) => page.getByLabel(name, { exact: true })
	const article = field('笔记正文')
	let external = 0
	const art = new Set()
	page.on('pageerror', (err) => errors.push(err.message))
	page.on('response', (response) => {
		if (new URL(response.url()).pathname.includes('/field-recorder-') && response.status() === 200)
			art.add(response.url().includes('field-recorder-sm-') ? 'compact' : 'desktop')
		if (new URL(response.url()).pathname.endsWith('/notes/live-connections') && response.status() === 200)
			readConnections++
		if (response.status() >= 400 && !response.url().endsWith('/token/refresh'))
			console.log('HTTP', response.status(), new URL(response.url()).pathname)
	})
	await page.route('**/*', async (route) => {
		const url = new URL(route.request().url())
		if (url.origin !== base) {
			external++
			return route.abort()
		}
		if (url.pathname.startsWith('/api/')) {
			if (url.pathname.endsWith('/notes/live-connections') && width === 1366)
				return route.fulfill({
					json: [
						{
							id: 'speech-1',
							name: '本地隔离协议夹具',
							model: 'test-only-asr',
							sample_rate: 16000,
							default: true,
							endpoint: 'wss://example.test/speech',
							protocol: 'dashscope-asr',
						},
					],
				})
			if (url.pathname.endsWith(key)) gets++
			return route.continue()
		}
		return route.continue()
	})
	const capture = async (name) => {
		await page.evaluate(() => document.fonts.ready)
		await page.waitForTimeout(200)
		await page.screenshot({ path: out + '/note-' + width + '-' + name + '.png' })
		const score = await page.evaluate(() => {
			const roots = [
				...document.querySelectorAll(
					'body,.notebook,.library,.cover,.press,.voice,.resume,.workspace,.toolbar,.sheet,.tabs,.panels,.transcript,.article,.tools,.recorder,.deck,.actions,.directory,.row,.rows,dialog[open],dialog[open] .inner,dialog[open] footer',
				),
			].filter((e) => e.clientHeight)
			return {
				overflow: Math.max(...roots.map((el) => el.scrollWidth - el.clientWidth)),
				rows: document.querySelectorAll('[data-segment]').length,
			}
		})
		console.log(width, name, score)
		assert.ok(score.overflow <= 1)
		assert.deepEqual(errors, [])
		assert.equal(external, 0)
	}
	let started = 0,
		stopped = 0,
		frames = 0,
		recording,
		matched = false
	await page.routeWebSocket('**/api/v2/notes/live', (socket) => {
		assert.equal(new URL(socket.url()).search, '')
		socket.onMessage(async (data) => {
			if (typeof data === 'string') {
				const message = JSON.parse(data)
				if (message.action === 'start') {
					assert.ok(message.note_id === id && message.token && message.connection_id === 'speech-1')
					started++
					if (started === 1) {
						recording = message.recording_id
						socket.send(JSON.stringify({ type: 'error', code: 'network' }))
						return
					}
					matched = recording === message.recording_id && message.offset_ms === 0
					socket.send(
						JSON.stringify({
							type: 'ready',
							sample_rate: 16000,
							offset_ms: 0,
							rotate_seconds: 420,
							model: 'fake',
							endpoint: 'example.test',
							request_id: 'demo-1',
						}),
					)
				} else if (message.action === 'stop') {
					stopped++
					socket.send(JSON.stringify({ type: 'done' }))
				}
				return
			}
			frames++
			assert.ok(data.length <= 3200)
			if (frames === 1) socket.send(JSON.stringify({ type: 'partial', id: 's', text: '示例临时字幕' }))
		})
	})
	try {
		await page.goto(base + '/notes')
		await page.locator('input[autocomplete=username],.notebook').first().waitFor()
		if (await page.locator('input[autocomplete=username]').count()) {
			await page.locator('input[autocomplete=username]').fill(who)
			await page.locator('#password').fill(login.password)
			await page.locator('button[type=submit]').click()
		}
		const link = page.locator('[data-note="' + id + '"]')
		await link.waitFor()
		await capture('library')
		const wide = await root.locator('.cover').isVisible()
		assert.deepEqual([...art], [wide ? 'desktop' : 'compact'])
		if (wide) {
			const read = root.locator('.resume a[href*="section=preview"]')
			const recent = new URL(await read.getAttribute('href'), base)
			await read.click()
			await expect(page.locator('.read')).toBeVisible()
			assert.equal(new URL(page.url()).pathname, recent.pathname)
			await page.goBack()
			await expect(read).toBeVisible()
		}
		await (wide ? button('录音笔记') : root.locator('button.voice')).click()
		await expect(dialog.locator('input[type=checkbox]')).toBeChecked()
		await capture('voice')
		await command('取消').click()
		assert.equal(started, 0)
		await link.click()
		await article.waitFor()
		await capture('article')
		if (wide) {
			await button('收起笔记目录').click()
			await expect(root.locator('.library')).toBeHidden()
			await expect(article).toHaveValue((await call(key)).content)
			await capture('focus')
			await button('显示笔记目录').click()
			await expect(root.locator('.library')).toBeVisible()
		}
		await button('整理').click()
		await command('开始整理').waitFor()
		await capture('organize')
		await command('关闭').click()

		await button('预览').click()
		await page.locator('.read h2').waitFor()
		await expect(page.locator('.read img,.read script,.read a[href^="javascript:"]')).toHaveCount(0)
		assert.equal(await page.locator('.read a[href^="https:"]').first().getAttribute('target'), '_blank')
		await capture('read')
		await button('正文').click()
		await root.locator('.tabs button').last().click()
		await expect(root.locator('[data-segment]')).toHaveCount(100)
		await capture('transcript')
		if (width === 320 || width === 900) {
			await button('展开录音仪').click()
			await capture('tape')
			await button('收起录音仪').click()
		}
		await button('录音选项与连接详情').click()
		await capture('settings')
		await expect.poll(() => readConnections).toBeGreaterThan(0)
		if (width === 1366) {
			const keep = field('录音时尽量保持屏幕常亮')
			const read = async () =>
				!!(await call('/user/settings/general')).frontend_settings?.live_notes_keep_awake
			const oldValue = await read()
			assert.equal(await keep.isChecked(), oldValue)
			for (const expected of [!oldValue, oldValue]) {
				const response = page.waitForResponse(
					(r) => r.request().method() === 'PATCH' && r.url().endsWith('/user/settings/general'),
				)
				await keep.click()
				assert.equal((await response).status(), 200)
				await expect(keep).toBeEnabled()
				assert.equal(await keep.isChecked(), expected)
				assert.equal(await read(), expected)
			}
		}
		await command('完成').click()
		if (width === 1366) {
			await button('开始听写').click()
			await root.getByText('示例临时字幕', { exact: false }).first().waitFor()
			await button('展开录音仪').click()
			await page.waitForTimeout(1400)
			await capture('live')
			await button('收起录音仪').click()

			await button('结束').click()
			await button('开始听写').waitFor()
			assert.ok(started === 2 && matched && stopped === 1 && frames > 1)
			console.log('captured', frames, 'audio frames, including a retry')
			assert.equal((await call(key)).segment_count, 101)
		}
		await button('从头').click()
		await button('下一页').click()
		await expect(root.locator('[data-segment]')).toHaveCount(width === 1366 ? 1 : 2)
		await button('上一页').click()
		await expect(root.locator('[data-segment]')).toHaveCount(100)
		await root.locator('[data-segment] input').first().check()
		await button('交给阿罗娜').click()
		await capture('handoff')
		assert.ok((await field('对话草稿').inputValue()).includes('第 1 段'))
		await command('关闭').click()
		if (width === 1366) {
			await button('加入正文').click()
			await expect(article).toHaveValue(/第 1 段/)
			await button('保存').click()
			await expect(root.locator('.status')).toHaveText('已保存')
			const stored = await call(key)
			assert.ok(stored.content.includes('第 1 段'))
			let guarded = false
			page.once('dialog', async (d) => {
				guarded = d.type() === 'confirm'
				await d.dismiss()
			})
			await article.fill(initial + '\n\n本地草稿')
			await page.locator('[data-note="' + other + '"]').click()
			assert.ok(guarded)
			assert.equal(new URL(page.url()).pathname, key)
			await expect(article).toHaveValue(/本地草稿/)
			await call(
				key,
				{ ...stored, content: initial + '\n\n其他设备', expected_revision: stored.revision },
				'PUT',
			)
			await button('保存').click()
			await button('比较版本').click()
			await capture('compare')
			await expect(field('服务器正文')).toHaveValue(/其他设备/)
			await command('保留草稿').click()
			await expect(article).toHaveValue(/本地草稿/)
			await page.waitForTimeout(1520)
			assert.ok((await call(key)).content.includes('其他设备'))
			await button('保存').click()
			await expect(root.locator('.status')).toHaveText('已保存')
			assert.ok((await call(key)).content.includes('本地草稿'))
			await root.locator('.tabs button').last().click()
		}
		await button('手动添加分段').click()
		await capture('manual')
		if (width === 1366) {
			await field('分段内容').fill('脚本补录的额外一句。')
			await field('同时追加到正文').check()
			await command('保存分段').click()
			await expect(dialog).toHaveCount(0)
			const result = await call(key)
			assert.ok(result.content.includes('额外一句。') && result.segment_count === 102)
		} else await command('取消').click()
		await page.goto(base + key + '?section=transcript&segment=' + match)
		await expect(root.locator('[data-segment]').first()).toHaveAttribute('data-segment', String(match))
		await capture('deep')
		if (width === 1366 || width === 320) {
			await page.goto(base + '/notes')
			await button('筛选日期和录音').click()
			await field('最后一天（含当天）').fill('2031-06-16')
			await field('第一天').fill('2031-06-16')
			await field('分段包含的原话').fill('唯一词 ' + stamp)
			await capture('filter')
			await command('应用').click()
			await expect(root.locator('[data-note]')).toHaveCount(1)
			await link.click()
			await expect(root.locator('[data-segment]').first()).toHaveAttribute('data-segment', String(match))
			await button('更多操作').click()
			await capture('export')
			const download = page.waitForEvent('download')
			await command('导出 MD').click()
			assert.ok((await download).suggestedFilename().endsWith('.md'))
			await page.goto(base + '/notes')
			if (width === 320) await root.locator('button.voice').click()
			else await root.locator('.library').getByRole('button', { name: '新建笔记' }).click()
			await field('标题').fill('删除验收 ' + stamp)
			await command('创建').click()
			if (width === 320) {
				await expect(button('手动添加分段')).toBeVisible()
				assert.equal(new URL(page.url()).searchParams.get('section'), 'transcript')
				assert.equal(started, 0)
				await button('正文').click()
			}
			await article.waitFor()
			const fresh = new URL(page.url()).pathname
			assert.ok(![key, '/notes', '/notes/' + other].includes(fresh))
			if (width === 1366) {
				let ready, release
				const gate = new Promise((done) => {
					release = done
				})
				const started = new Promise((done) => {
					ready = done
				})
				const path = '**/api/v2' + fresh
				await page.route(
					path,
					async (route) => {
						ready()
						await gate
						return route.continue()
					},
					{ times: 1 },
				)
				await article.fill('第一次保存')
				await button('保存').click()
				await started
				await article.fill('这是自动保存的测试段落。')
				release()
			} else await article.fill('这是自动保存的测试段落。')
			await expect(root.locator('.status')).toHaveText('已保存')
			assert.ok((await call(fresh)).content.includes('自动保存'))
			await button('更多操作').click()
			await command('删除笔记').click()
			await capture('delete')
			await command('永久删除').click()
			await page.waitForURL((u) => u.pathname === '/notes')
			if (width === 1366) {
				await page.goto(base + key + '?section=transcript&segment=' + match)
				await root.locator('[data-segment] input').first().check()
				await button('交给阿罗娜').click()
				await command('打开对话草稿').click()
				await expect(page.locator('.ar-composer textarea')).toHaveValue(/观测记录唯一词/, { timeout: 35000 })
				assert.equal(new URL(page.url()).pathname, '/ai')
				assert.ok(!page.url().includes(stamp))
			}
		}
	} catch (e) {
		console.log('Errors', errors, await page.evaluate(() => window.__events), { started, stopped, frames })
		await page.screenshot({ path: out + '/note-' + width + '-error.png' })
		throw e
	} finally {
		await page.close()
	}
}
try {
	console.log('Notes evidence', out)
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
	for (const id of [fixture.id, fixture.other]) {
		const saved = await call('/notes/' + id)
		assert.ok(saved.id === id)
		await call('/notes/' + id + '?expected_revision=' + saved.revision, undefined, 'DELETE')
	}
} finally {
	await browser.close()
}
