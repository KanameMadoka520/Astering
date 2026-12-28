import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { base, expect, launch, account, session, shot, connections } from './notebook-fixture.mjs'

const browser = await launch()
const profiles = [
	{
		width: 320,
		height: 640,
		language: 'zh-CN',
		reduced: true,
		mode: 'fine',
		detail: 'static',
		theme: 'light',
	},
	{ width: 390, height: 844, language: 'en', limited: true, mode: 'auto', detail: 'static', theme: 'stars' },
	{ width: 768, height: 915, language: 'zh-CN', mode: 'eco', detail: 'eco', theme: 'light' },
	{ width: 1366, height: 820, language: 'en', mode: 'fine', detail: 'fine', theme: 'dark' },
	{ width: 2048, height: 990, language: 'en', mode: 'fine', detail: 'fine', theme: 'stars' },
]
async function check(profile) {
	const person = await account(profile.language)
	const zh = profile.language === 'zh-CN'
	const title = zh ? '海岸观测 · 带时间戳的现场记录' : 'Coastal survey · instrument field notes'
	const content = zh
		? '## 巡查记录\n\n设备已校准。确认下一段文字与收音时间。'
		: '## Survey notes\n\nEquipment was calibrated. Check the next captured sentence and timestamp.'
	const note = await person.call('/notes', { title, content }, { status: 201 })
	const path = '/notes/' + note.id
	await person.call(
		path + '/segments',
		{
			client_id: randomUUID(),
			text: zh ? '第一条现场观测记录。' : 'First confirmed observation.',
			start_ms: 4100,
			end_ms: 4610,
			captured_at: '2026-11-09T07:08:09.123Z',
			timezone: 'Asia/Shanghai',
		},
		{ status: 201 },
	)
	const { context, page, errors } = await session(browser, profile, person.credentials)
	try {
		await page.addInitScript(({ limited, mode }) => {
			localStorage.setItem('astering.ui.notes.instrument', mode)
			if (limited) {
				const network = new EventTarget()
				network.saveData = true
				network.effectiveType = '2g'
				Object.defineProperty(navigator, 'connection', { value: network })
			}
			window.notebookFrames = 0
			const frame = window.requestAnimationFrame.bind(window)
			window.requestAnimationFrame = (callback) =>
				frame((stamp) => {
					window.notebookFrames++
					callback(stamp)
				})
			window.notebookPermissionRequests = 0
			const input = navigator.mediaDevices?.getUserMedia.bind(navigator.mediaDevices)
			if (input)
				navigator.mediaDevices.getUserMedia = (constraints) => {
					window.notebookPermissionRequests++
					return input(constraints)
				}
		}, profile)
		const files = new Set()
		let socket = 0
		page.on('response', (res) => {
			if (res.url().includes('/field-recorder-') && res.status() === 200)
				files.add(new URL(res.url()).pathname)
		})
		page.on('websocket', (wire) => {
			if (wire.url().includes('/notes/live')) socket++
		})
		await page.route('**/api/v2/notes/live-connections', (route) => connections(route))
		await page.goto(base + '/notes')
		await expect(page.locator('[data-note="' + note.id + '"]')).toBeVisible()
		if (profile.theme !== 'light') {
			await page.locator('.identity').click()
			await page.locator('dialog[open] select').selectOption(profile.theme)
			await page.keyboard.press('Escape')
			await expect(page.locator('dialog[open]')).toHaveCount(0)
			await expect(page.locator('html')).toHaveAttribute('data-tone', profile.theme)
		}
		await shot(page, profile.width + '-cover')
		await expect.poll(() => files.size).toBe(1)
		if (profile.limited || profile.width === 320) assert.ok([...files][0].includes('recorder-sm'))
		await page.goto(base + path + '?section=transcript')
		await expect(page.locator('[data-segment]')).toContainText('00:04.100–00:04.610')
		const recorder = page.locator('.recorder')
		await expect(recorder).toHaveAttribute('data-detail', profile.detail)
		await expect(recorder.locator('figure')).toHaveCount(0)
		await shot(page, profile.width + '-collapsed')
		await page.getByRole('button', { name: zh ? '展开录音仪' : 'Expand meters' }).click()
		await expect(recorder.locator('figure')).toBeVisible()
		await shot(page, profile.width + '-' + profile.detail)
		await page.waitForTimeout(300)
		const cdp = process.env.ENGINE === 'chromium' ? await context.newCDPSession(page) : undefined
		await cdp?.send('Performance.enable')
		const taskDuration = async () => {
			const result = await cdp?.send('Performance.getMetrics')
			return result?.metrics.find((metric) => metric.name === 'TaskDuration')?.value ?? null
		}
		const first = await taskDuration()
		await page.evaluate(() => {
			window.notebookFrames = 0
			window.notebookMutations = 0
			window.notebookWatch = new MutationObserver((batch) => (window.notebookMutations += batch.length))
			window.notebookWatch.observe(document.querySelector('.recorder'), {
				subtree: true,
				attributes: true,
				characterData: true,
				childList: true,
			})
		})
		await page.waitForTimeout(2300)
		const last = await taskDuration()
		const idle = await page.evaluate(() => {
			window.notebookWatch.disconnect()
			return {
				animationCallbacks: window.notebookFrames,
				mutations: window.notebookMutations,
				runningAnimations: document
					.querySelector('.recorder')
					.getAnimations({ subtree: true })
					.filter((animation) => animation.playState === 'running').length,
				permissionRequests: window.notebookPermissionRequests,
			}
		})
		assert.deepEqual(idle, {
			animationCallbacks: 0,
			mutations: 0,
			runningAnimations: 0,
			permissionRequests: 0,
		})
		assert.equal(socket, 0)
		console.log(
			JSON.stringify({
				width: profile.width,
				theme: profile.theme,
				detail: profile.detail,
				...idle,
				pageTaskMs: last === null ? null : Number(((last - first) * 1000).toFixed(2)),
			}),
		)
		await page.getByRole('button', { name: zh ? '收起录音仪' : 'Collapse meters' }).click()
		await expect(recorder.locator('figure')).toHaveCount(0)
		assert.deepEqual(errors, [])
	} catch (error) {
		await shot(page, profile.width + '-failure').catch(() => {})
		throw error
	} finally {
		await context.close()
	}
}

try {
	// Each profile signs in twice. Keep every disposable service within its sign-in budget.
	const widths = { portable: [320, 390, 768], wide: [1366, 2048], compatibility: [320, 390, 1366] }
	const selected = widths[process.env.NOTEBOOK_LAYOUT_GROUP]
	assert.ok(selected)
	const targets = profiles.filter((profile) => selected.includes(profile.width))
	for (const profile of targets) await check(profile)
	console.log('Idle measurement window: 2300 ms per profile.')
} finally {
	await browser.close()
}
