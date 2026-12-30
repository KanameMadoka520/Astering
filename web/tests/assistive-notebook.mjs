import assert from 'node:assert/strict'
import { expect as playwrightExpect } from '@playwright/test'

const expect = playwrightExpect.configure({ timeout: 30_000 })

async function fitNotebook(page, notebook, target, height) {
	// The navigation rail takes space on wider screens. Measure the actual
	// notebook and adjust the viewport rather than assuming a rail width.
	let viewportWidth = target
	for (let attempt = 0; attempt < 6; attempt++) {
		await page.setViewportSize({ width: viewportWidth, height })
		const actual = await notebook.evaluate((node) => node.clientWidth)
		if (actual === target) return
		viewportWidth += target - actual
	}
	assert.fail(`Could not reach an actual notebook width of ${target}px`)
}

async function checkForm(page, trigger, voice, touch) {
	const dialog = page.getByRole('dialog', { name: '新建笔记', exact: true })
	if (touch) await trigger.tap()
	else await trigger.click()
	await expect(dialog).toBeVisible()
	const input = dialog.getByRole('textbox', { name: '标题', exact: true })
	await expect(input).toHaveValue(voice ? '录音笔记' : '未命名笔记')
	await expect(input).toBeFocused()
	const transcript = dialog.getByRole('checkbox', { name: /创建后打开转录页/ })
	await expect(transcript).toBeChecked({ checked: voice })
	await expect(dialog.getByText('点击开始后才会使用麦克风。', { exact: true })).toBeVisible()
	const create = dialog.locator('button[type="submit"][form="new-note"]')
	const cancel = dialog.getByRole('button', { name: '取消', exact: true })
	await expect(create).toBeInViewport()
	await expect(create).toBeEnabled()
	await expect(cancel).toBeInViewport()
	assert.ok(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth <= 1))
	if (touch) await cancel.tap()
	else await cancel.click()
	await expect(dialog).toBeHidden()
	await expect(trigger).toBeFocused()
}

// Reuse the caller's signed-in zh-CN document and never submit either form.
export async function probeNotebookWidths({ page, width, height, title, trace }) {
	await expect(page).toHaveURL((url) => url.pathname === '/notes')
	const notebook = page.getByRole('region', { name: '笔记与协作', exact: true })
	const library = notebook.locator('.library')
	const cover = notebook.getByRole('region', { name: '笔记首页', exact: true })
	const note = library.locator('a[data-note]').filter({ hasText: title })
	const newNote = library.getByRole('button', { name: '新建笔记', exact: true })
	const mobileVoice = library.locator('button.voice')
	await expect(notebook).not.toHaveClass(/\bhas-note\b/)
	await expect(note).toBeVisible()
	const documentStart = await page.evaluate(() => performance.timeOrigin)
	const canTap = await page.evaluate(() => navigator.maxTouchPoints > 0)
	const restoreMic = await page.evaluateHandle(() => {
		const devices = navigator.mediaDevices
		const original = devices && Object.getOwnPropertyDescriptor(devices, 'getUserMedia')
		let attempts = 0
		if (devices?.getUserMedia) {
			Object.defineProperty(devices, 'getUserMedia', {
				configurable: true,
				value: async () => {
					attempts++
					throw new DOMException('Unexpected microphone request', 'NotAllowedError')
				},
			})
		}
		return () => {
			if (original) Object.defineProperty(devices, 'getUserMedia', original)
			else if (devices) delete devices.getUserMedia
			return attempts
		}
	})
	const writes = []
	let recordingSockets = 0
	const watchWrite = (request) => {
		const method = request.method()
		if (
			!['GET', 'HEAD', 'OPTIONS'].includes(method) &&
			/^\/api\/v2\/notes(?:\/|$)/.test(new URL(request.url()).pathname)
		)
			writes.push(method)
	}
	const watchSocket = (socket) => {
		if (new URL(socket.url()).pathname === '/api/v2/notes/live') recordingSockets++
	}
	trace.notebookWidths = []
	page.on('request', watchWrite)
	page.on('websocket', watchSocket)
	let micRequests
	try {
		for (const profile of [
			{ viewport: 320, height: 672 },
			{ viewport: 390, height: 844 },
			{ target: 860, height: 900 },
			{ target: 861, height: 900 },
			{ viewport: 1366, height: 900 },
		]) {
			if (profile.target) await fitNotebook(page, notebook, profile.target, profile.height)
			else await page.setViewportSize({ width: profile.viewport, height: profile.height })
			const wide = (profile.target ?? profile.viewport) >= 861
			await expect(newNote).toBeVisible()
			if (wide) {
				await expect(cover).toBeVisible()
				await expect(mobileVoice).toBeHidden()
				await expect(cover.getByRole('link', { name: title, exact: true })).toBeVisible()
			} else {
				await expect(notebook.locator('.cover')).toHaveCount(0)
				await expect(mobileVoice).toBeVisible()
				await expect(mobileVoice).toHaveAccessibleName(/录音笔记.*新建后，再点开始录音/)
			}
			const layout = await notebook.evaluate((node) => {
				const parts = [document.documentElement, node, ...node.querySelectorAll('.library, .desk, .cover')]
				return {
					viewport: innerWidth,
					height: innerHeight,
					clientWidth: node.clientWidth,
					cover: !!node.querySelector('.cover'),
					overflow: Math.max(
						...parts.filter((part) => part.clientWidth).map((part) => part.scrollWidth - part.clientWidth),
					),
				}
			})
			trace.notebookWidths.push(layout)
			if (profile.target || !wide) assert.equal(layout.clientWidth, profile.target ?? profile.viewport)
			assert.equal(layout.clientWidth >= 861, wide, JSON.stringify(layout))
			assert.ok(layout.overflow <= 1, JSON.stringify(layout))
			const write = wide ? cover.getByRole('button', { name: '写笔记', exact: true }) : newNote
			const dictate = wide ? cover.getByRole('button', { name: '录音笔记', exact: true }) : mobileVoice
			const touch = layout.viewport <= 390 && canTap
			await checkForm(page, write, false, touch)
			await checkForm(page, dictate, true, touch)
			await expect(page).toHaveURL((url) => url.pathname === '/notes')
			await expect(note).toBeVisible()
		}
	} finally {
		page.off('request', watchWrite)
		page.off('websocket', watchSocket)
		try {
			micRequests = await restoreMic.evaluate((restore) => restore())
		} finally {
			try {
				await restoreMic.dispose()
			} finally {
				await page.setViewportSize({ width, height })
			}
		}
	}
	await expect(page).toHaveURL((url) => url.pathname === '/notes')
	await expect(note).toBeVisible()
	assert.equal(await page.evaluate(() => performance.timeOrigin), documentStart)
	assert.deepEqual(writes, [], 'opening and cancelling notebook forms must send no note writes')
	assert.equal(recordingSockets, 0, 'opening notebook forms must not connect the recorder')
	assert.equal(micRequests, 0, 'opening notebook forms must not ask for the microphone')
}
