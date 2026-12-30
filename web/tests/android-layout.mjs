// Touch layout parity on an HTTPS origin with the Android message bridge.
// The OS keyboard, notches and WebView version still require a physical device.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'

const expect = baseExpect.configure({ timeout: 6500 })

// A visible DOM node can still be scrolled behind the app header on touch.
async function exposed(target) {
	await expect(target).toBeVisible()
	await expect
		.poll(() =>
			target.evaluate((element) => {
				const box = element.getBoundingClientRect()
				const x = box.x + box.width / 2
				return [box.top + 2, box.y + box.height / 2, box.bottom - 2].every((y) =>
					element.contains(document.elementFromPoint(x, y)),
				)
			}),
		)
		.toBe(true)
}

async function checkSave(page) {
	const save = page
		.locator('.notebook .workspace .toolbar')
		.getByRole('button', { name: 'Save', exact: true })
	await exposed(save)
	return save
}

async function rotateDraft(page, article, capture, request) {
	const before = '第一段 · research\nReview alpha today'
	const from = before.indexOf('alpha')
	const after = before.replace('alpha', '项目 B')
	const path = new URL(page.url()).pathname
	assert.match(path, /^\/notes\/\d+$/)
	const original = await article.elementHandle()
	await article.tap()
	await page.keyboard.insertText(before)
	await article.evaluate((area, start) => area.setSelectionRange(start, start + 5), from)
	await page.setViewportSize({ width: 844, height: 390 })
	await expect(article).toBeFocused()
	await expect(article).toHaveValue(before)
	assert.deepEqual(await article.evaluate((el) => [el.selectionStart, el.selectionEnd]), [from, from + 5])
	await page.keyboard.insertText('项目 B')
	await expect(article).toHaveValue(after)
	await capture('article-rotated-input')
	const save = await checkSave(page)
	await expect(save).toBeEnabled()
	await save.tap()
	await expect(page.locator('.notebook .workspace .toolbar [role=status]')).toHaveText('Saved')
	assert.equal((await request(path)).content, after)
	await page.setViewportSize({ width: 390, height: 844 })
	await expect(article).toHaveValue(after)
	assert.ok(await article.evaluate((el, node) => el === node, original))
	await checkSave(page)
	await page.reload()
	await expect(article).toHaveValue(after)
	for (const size of [
		{ width: 568, height: 320 },
		{ width: 667, height: 375 },
		{ width: 390, height: 844 },
	]) {
		await page.setViewportSize(size)
		await article.tap()
		await expect(article).toBeFocused()
		await expect(article).toHaveValue(after)
		await checkSave(page)
	}
	console.log(
		'PASS touch editor preserved focus, selection, text, visible save, and server read after rotation',
	)
}

export async function androidLayout(
	{ context, page, call, errors, network },
	{ width, home, legacy, output },
) {
	const version = legacy ? 'legacy' : 'candidate'
	let phase = 'settings'
	const capture = async (name) => page.screenshot({ path: join(output, name + '.png') })
	const node = (selector) => page.locator(selector)
	const viewport = async (target) => {
		await expect(target).toBeVisible()
		await expect
			.poll(
				() =>
					target.evaluate((element) => {
						const { left, right, width } = element.getBoundingClientRect()
						return {
							visible: left >= -1 && right <= innerWidth + 1 && width >= 40,
							scrollX,
							overflow: document.documentElement.scrollWidth - innerWidth,
						}
					}),
				{ message: phase + ' ' + String(target) },
			)
			.toEqual({ visible: true, scrollX: 0, overflow: 0 })
	}
	const gap = async (a, b, limit) => {
		let pixels
		await expect
			.poll(
				async () => {
					const [first, second] = await Promise.all([a.boundingBox(), b.boundingBox()])
					pixels = first && second ? Math.round(second.y - first.y - first.height) : null
					return pixels !== null && pixels >= 0 && pixels <= limit ? 'aligned' : pixels
				},
				{ message: phase + ' ' + String(b) + ' gap' },
			)
			.toBe('aligned')
		return pixels
	}
	const shell = async (selector) => {
		const header = node(legacy ? '.navbar' : '.mast'),
			target = node(selector)
		await viewport(header)
		// Android supplies the available WebView rectangle after native insets.
		// The website header should start at its top edge on a fresh page.
		await expect.poll(async () => Math.round((await header.boundingBox())?.y ?? Infinity)).toBe(0)
		await viewport(target)
		const offset = await gap(header, target, 24)
		await expect(node('.add-to-home-screen,[data-home-install=home]')).toHaveCount(0)
		await page.waitForFunction(() => typeof window.AsteringNative?.onmessage === 'function')
		console.log(version, width, phase, 'header gap', offset)
	}
	const request = async (path, body) => {
		const response = await call(path, body)
		assert.ok(response.ok(), path + ' ' + response.status())
		return response.json()
	}
	try {
		const settings = '/user/settings/'
		await page.goto(home + settings + 'general')
		for (const section of ['general', 'email-update', 'sessions', 'ai', 'storage']) {
			phase = section
			const dest = settings + section
			if (section !== 'general') {
				if (!legacy && section === 'storage') {
					await page.goBack()
					await expect(page).toHaveURL(home + settings + 'sessions')
				}
				const toggle = node(legacy ? '.side-nav__toggle' : '.profile-page .more-toggle')
				const link = node((legacy ? '.side-nav__groups' : '.profile-page') + ' a[href="' + dest + '"]')
				if (!(await link.isVisible()) && (await toggle.isVisible())) await toggle.tap()
				await link.tap()
			}
			await expect(page).toHaveURL(home + dest)
			if (legacy) {
				await expect(node('.side-nav-shell .view .page-header__title')).toBeVisible()
				await shell('.side-nav-shell')
				await viewport(node('.side-nav-shell .view'))
				await viewport(node('.side-nav-shell .view .page-header'))
			} else if (section === 'ai' || section === 'storage') {
				const scope = section === 'ai' ? '.ar-settings' : '.storage-ui'
				await viewport(node(section === 'ai' ? '.ar-settings .ar-setup' : '.storage-ui h1'))
				await shell(scope)
			} else {
				await expect(node('.profile-content :is(h1,h2,h3,input,form)').first()).toBeVisible()
				await shell('.profile-page')
				await viewport(node('.profile-content'))
			}
			await capture(section)
			if (!legacy && width === 844) {
				if (section === 'general') await exposed(node('.profile-content input[autocomplete=name]'))
				if (section === 'email-update') await exposed(node('.profile-content input[type=email]'))
			}
		}
		phase = 'notes'
		await page.goto(home + '/notes')
		const notebook = legacy ? '.notes-page' : 'section.notebook'
		await shell(notebook)
		await node(legacy ? '.notes-page__header' : '.notebook .library header')
			.getByRole('button', { name: 'New note', exact: true })
			.tap()
		if (!legacy) {
			await node('#new-note input[type=text]').fill('Android alignment')
			await node('button[type=submit][form=new-note]').tap()
		}
		const article = page.getByRole('textbox', {
			name: legacy ? 'Article in Markdown' : 'Article',
			exact: true,
		})
		await viewport(article)
		phase = 'writing'
		await shell(notebook)
		await article.tap()
		await expect(article).toBeFocused()
		await article.blur()
		await viewport(article)
		await capture('article')
		if (!legacy) await checkSave(page)
		if (width === 390) {
			phase = 'rotation'
			const original = await article.elementHandle()
			const address = page.url()
			for (const size of [
				{ width: 844, height: 390 },
				{ width: 390, height: 844 },
			]) {
				await page.setViewportSize(size)
				// Measure the top of the page, independently of the editor's scroll on focus.
				await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
				await shell(notebook)
				await viewport(article)
				await expect(page).toHaveURL(address)
				assert.ok(await article.evaluate((element, before) => element === before, original))
				await article.tap()
				await expect(article).toBeFocused()
				await article.blur()
				await capture('article-after-resize-' + size.width)
			}
			if (!legacy) await rotateDraft(page, article, capture, request)
		}
		phase = 'board'
		const project = await request('/projects', { title: 'NORTH / Viewport study' })
		const path = '/projects/' + project.id
		const task = await request(path + '/tasks', {
			title: 'Align the survey markers',
			description: '<p>Follow the first contour line.</p>',
		})
		const board = (await request(path)).views.find((x) => x.view_kind === 'kanban')
		assert.ok(board.id && task.id)
		const boardURL = home + path + '/' + board.id,
			area = legacy ? '.project-view-shell' : '[data-board]'
		await page.goto(boardURL)
		const open = node(legacy ? '.kanban-card__title-link' : '[data-card] [data-open]').first()
		await expect(open).toBeVisible()
		await shell(area)
		await open.tap()
		phase = 'task'
		const taskView = node(legacy ? '.task-view' : 'dialog.detail[open] .inside')
		await viewport(taskView)
		await expect(taskView).toContainText('Follow the first contour line.')
		if (width <= 768)
			await expect.poll(async () => (await taskView.boundingBox())?.y ?? Infinity).toBeLessThanOrEqual(20)
		await capture('task')
		await page.goBack()
		await expect(page).toHaveURL(boardURL)
		await expect(taskView).toHaveCount(0)
		await shell(area)
		phase = 'copy'
		if (legacy) {
			await node('.project-title-dropdown .project-title-button').tap()
			await page.getByRole('link', { name: 'Duplicate', exact: true }).tap()
		} else {
			await page.getByRole('button', { name: 'Project actions', exact: true }).tap()
			await node('[data-copy-project]').tap()
		}
		const dialog = page.getByRole('dialog', {
			name: legacy ? 'Duplicate this project' : 'Duplicate project',
			exact: true,
		})
		const box = legacy ? dialog.locator('.modal-content > .card') : dialog
		await viewport(box)
		await gap(
			box.locator(legacy ? ':scope > .card-header' : ':scope > header'),
			box.locator(legacy ? ':scope > .card-content' : ':scope > .inner'),
			2,
		)
		await capture('duplicate')
		if (!legacy && width === 844) {
			const audience = dialog.locator('.copy-panel .audience')
			await expect(audience).toContainText('additional storage')
			await exposed(audience)
			const shares = dialog.getByRole('checkbox')
			const destination = dialog.getByRole('combobox')
			const height = (await destination.boundingBox()).height
			await shares.tap()
			await expect(audience).toContainText('Existing share links get new addresses')
			await expect(audience.locator('.share-counts')).toBeVisible()
			assert.equal((await destination.boundingBox()).height, height)
			const capacity = audience.getByText('Copied files use additional storage.', { exact: false })
			await capacity.scrollIntoViewIfNeeded()
			await exposed(capacity)
			await capture('duplicate-sharing')
			await shares.tap()
			await expect(audience).toContainText('Only you will have access')
		}
		if (legacy) await dialog.getByRole('button', { name: 'Cancel', exact: true }).tap()
		else await dialog.locator('footer').getByRole('button', { name: 'Close', exact: true }).tap()
		await expect(page).toHaveURL(boardURL)
		await expect(dialog).toHaveCount(0)
		phase = 'return'
		await shell(area)
		await capture('back')
		assert.deepEqual(errors, [])
		assert.deepEqual(
			network.filter((x) => x !== 'net::ERR_ABORTED'),
			[],
		)
		console.log(version, width, 'PASS settings, keyboard focus, task, back, duplicate and cancel')
	} catch (error) {
		console.error(version, width, phase, new URL(page.url()).pathname, errors, network)
		await capture('failure-' + phase).catch(() => {})
		throw error
	} finally {
		await context.close()
	}
}
