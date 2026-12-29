import assert from 'node:assert/strict'

// Repeat .81's draft scenarios using native requests for the note, the
// session and the chat. The .81 helper needs its opt-in flag, no model.
export async function voiceDraft({ page, api, base, width, zh, legacy, expect, inside, shot }) {
	const note = await api('/notes', { title: 'Private title', content: 'Do not copy this body' })
	const path = '/notes/' + note.id
	const panel = page.locator(legacy ? '[data-navigation-panel]' : 'dialog.voice-unit')
	const field = legacy
		? page.locator('[data-navigation-input]')
		: panel.getByRole('textbox', { name: zh ? '输入指令' : 'Type a command' })
	const trigger = legacy
		? page.locator('[data-navigation-trigger]:visible').first()
		: page.getByRole('button', { name: zh ? '语音控制' : 'Voice control', exact: true })
	const composer = page
		.locator(legacy ? '[data-tour="ai-prompt"]:visible' : '#main-content .ar-composer textarea:visible')
		.first()
	const plain = page.locator('[data-navigation-draft]')
	const linked = page.locator('[data-navigation-draft-link]')
	const writes = []
	let documents = 0
	if (legacy)
		await page.route('**/api/v2/ai/navigation', (route) => route.fulfill({ json: { assistant: true } }))
	page.on('request', (req) => {
		if (req.resourceType() === 'document') documents++
		const u = new URL(req.url())
		if (
			req.method() !== 'GET' &&
			(/^\/api\/v2\/(tasks|projects|ai|notes)(\/|$)/.test(u.pathname) || req.postData()?.includes('蓝色讲义'))
		)
			writes.push(req.method() + ' ' + u.pathname)
	})
	page.on('websocket', (socket) => {
		if (socket.url().includes('/speech/')) writes.push('microphone')
	})
	async function open() {
		if (await panel.isVisible()) return
		if (!legacy && new URL(page.url()).pathname === '/ai' && !(await trigger.isVisible())) {
			await page.evaluate(() => document.activeElement?.blur())
			await page.keyboard.press('Alt+j')
		} else await trigger.tap()
		await expect(panel).toBeVisible()
		if (!legacy && !(await field.isVisible())) {
			const expand = panel.getByRole('button', { name: zh ? '展开' : 'Expand', exact: true })
			if (await expand.isVisible()) await expand.tap()
		}
		await inside(field, width, 'Voice entry')
	}
	async function command(words) {
		await open()
		await field.fill(words)
		await field.press('Enter')
	}
	const words = '帮我创建任务，明天带蓝色讲义'
	if (!zh) {
		await page.goto(base + path + '?q=private#inline')
		if (legacy) await expect(page.locator('.note-editor__body')).toHaveValue('Do not copy this body')
		else await expect(page.locator('[data-voice-reference="' + path + '"]')).toBeVisible()
		const initial = documents
		await command(words)
		await expect(plain).toBeVisible()
		await expect(linked).toHaveCount(0)
		const instruction = '帮我整理这篇笔记'
		await command(instruction)
		await expect(linked).toContainText('Note #' + note.id)
		await expect(linked).toBeInViewport()
		await expect(plain).toBeInViewport()
		await linked.tap({ trial: true })
		const [linkBox, plainBox] = await Promise.all(
			[linked, plain].map((b) =>
				b.evaluate((el) => ({
					x: el.querySelector('span').getBoundingClientRect().left,
					height: el.getBoundingClientRect().height,
				})),
			),
		)
		assert(Math.abs(linkBox.x - plainBox.x) < 1, JSON.stringify([linkBox, plainBox]))
		assert(Math.min(linkBox.height, plainBox.height) >= 44)
		await shot('draft-reference')
		await linked.tap()
		await expect(panel).toHaveCount(0)
		await expect(composer).toHaveValue(instruction + '\n\n[Note #' + note.id + '](' + path + ')')
		assert(!page.url().includes('private'))
		assert.equal(documents, initial)
		await shot('draft-composer')
	} else {
		await page.goto(base + '/ai')
		await composer.fill('已有的草稿')
		// Repeat the original E057:315 hard navigation, including the browser's
		// native confirmation. Confirming should not turn text into a sent turn.
		page.on('dialog', async (dialog) => {
			assert.equal(dialog.type(), 'beforeunload')
			await dialog.accept()
		})
		const privateText = () =>
			page.evaluate(() =>
				[localStorage, sessionStorage].some((store) =>
					Object.values(store).some((value) => /已有的草稿|蓝色讲义/.test(String(value))),
				),
			)
		if (!legacy) assert.equal(await privateText(), false)
		await page.goto(base + '/')
		await expect(trigger).toBeVisible()
		if (!legacy) assert.equal(await privateText(), false)
		const initial = documents
		await command('创建一个任务，密码是例子')
		await expect(panel.locator(legacy ? '.nav-problem' : '[role=alert]').first()).toBeVisible()
		await expect(plain).toHaveCount(0)
		if (!legacy) {
			await expect(panel).not.toContainText('密码是例子')
			await expect(panel.locator('[title*="密码是例子"]')).toHaveCount(0)
		}
		await command(words)
		await expect(plain).toBeVisible()
		await shot('draft-text')
		await plain.tap()
		await expect(composer).toHaveValue('已有的草稿\n\n' + words)
		assert(!decodeURIComponent(page.url()).includes('蓝色讲义'))
		const follow = '把任务改到下个星期一'
		await command(follow)
		await plain.tap()
		const combined = ['已有的草稿', words, follow].join('\n\n')
		await expect(composer).toHaveValue(combined)
		await shot('draft-appended')
		assert.equal(documents, initial)
		if (!legacy) assert.equal(await privateText(), false)
		await page.reload()
		await expect(composer).toHaveValue(combined)
		if (!legacy) {
			await expect(page.locator('[data-restored-text]')).toBeVisible()
			assert.equal(await privateText(), false)
			await shot('draft-recovered')
			await composer.fill('')
			await page.reload()
			await expect(composer).toHaveValue('')
			await expect(page.locator('[data-restored-text]')).toHaveCount(0)
			// A browser can finish restoring a previous document after the
			// user has typed and erased a new draft. Simulate only its timing.
			await composer.fill('Earlier test')
			await expect(composer).toHaveAttribute('data-text-recovery', 'true')
			await page.addInitScript(() => {
				const source = crypto.subtle
				const decrypt = source.decrypt.bind(source)
				source.decrypt = async (...args) => {
					const result = await decrypt(...args)
					if (new TextDecoder().decode(result) === 'Earlier test') {
						await new Promise((resolve) => (window.finishRecovery = resolve))
					}
					return result
				}
			})
			await page.reload()
			await page.waitForFunction(() => typeof window.finishRecovery === 'function')
			await composer.fill('New words')
			await composer.fill('')
			await page.evaluate(async () => {
				window.finishRecovery()
				await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
			})
			await expect(composer).toHaveValue('')
			await expect(page.locator('[data-restored-text]')).toHaveCount(0)
			console.log('PASS current edits win when earlier text arrives late')
		}
	}
	assert.deepEqual(writes, [])
}
