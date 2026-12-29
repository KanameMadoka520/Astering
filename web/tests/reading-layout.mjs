import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect as baseExpect } from '@playwright/test'
import { account, base, folder, request } from './notebook-fixture.mjs'

const expect = baseExpect.configure({ timeout: 5000 })
const profiles = [
	{ key: 'tablet', width: 768, height: 900, font: 32, zh: false, touch: true },
	{ key: 'landscape', width: 667, height: 320, font: 32, zh: true, touch: true },
	{ key: 'desktop', width: 1366, height: 820, font: 16, zh: false, touch: false },
	{ key: 'empty', width: 667, height: 320, font: 32, zh: true, touch: true },
]
const requested = process.env.READING_LAYOUT_PROFILE
const observe = process.env.READING_LAYOUT_OBSERVE === '1'
const browser = await chromium.launch({
	executablePath: process.env.BROWSER_PATH,
	args: ['--enable-unsafe-swiftshader'],
})
const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const testLog = []
const failures = []

async function fixtures(zh) {
	const owner = await account(zh ? 'zh-CN' : 'en')
	const create = (path, data) => owner.call(path, data, { status: 201 })
	const project = await create('/projects', {
		title: zh ? '航空仪表校对与校准' : 'Aeronautical instruments and calibration',
	})
	const task = await create(`/projects/${project.id}/tasks`, {
		title: zh ? '审核下一次校准和安全检查清单' : 'Review the next calibration and safety checklist',
		due_date: new Date(Date.now() + 2 * 3600000).toISOString(),
	})
	const note = await create('/notes', {
		title: zh ? '航站楼维护时间与校准记录' : 'Instrument maintenance and calibration notes',
		content: '## Calibration\n\n' + 'Correction and verification of surface readings. '.repeat(60),
	})
	const space = await create('/compass/spaces', {
		title: zh ? '实验室仪器空间' : 'Laboratory equipment space',
		theme: 'aurora',
	})
	const part = zh ? '第二章：采取校准步骤' : 'Second section: take a reference reading'
	const entry = await create(`/compass/spaces/${space.id}/entries`, {
		kind: 'memory',
		theme: 'inherit',
		state: 'active',
		title: zh ? '仪表和读数的长期校准步骤' : 'Instruments and the long-term calibration procedure',
		content:
			'<h2>First section</h2><p>' +
			'Corrected readings and checks. '.repeat(180) +
			'</p><h2>' +
			part +
			'</h2><p>Final observation.</p>',
	})
	const { token } = await request('/login', owner.credentials)
	const fileName = 'station-calibration-notes-and-verification-reference-measurements-2026.txt'
	const payload = new FormData()
	payload.append('file', new Blob(['Synthetic headings and readings.'], { type: 'text/plain' }), fileName)
	const uploaded = await fetch(base + '/api/v2/drive/files', {
		method: 'POST',
		headers: { authorization: 'Bearer ' + token },
		body: payload,
		redirect: 'error',
	})
	assert.equal(uploaded.status, 200)
	return { owner, project, task, note, entry, space, part, fileName, file: await uploaded.json() }
}

async function layout(page, selectors) {
	return page.evaluate((selectors) => {
		const details = [...document.querySelectorAll(selectors)]
			.filter((element) => {
				const rect = element.getBoundingClientRect()
				return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility === 'visible'
			})
			.map((element) => {
				const { left, right, top, bottom } = element.getBoundingClientRect()
				return {
					element: [
						element.localName,
						...[...element.classList].filter((item) => !item.startsWith('svelte-')),
					].join('.'),
					overflow: Math.max(0, element.scrollWidth - element.clientWidth),
					horizontal: Math.round(Math.max(0, -left, right - innerWidth)),
					vertical: Math.round(Math.max(0, -top, bottom - innerHeight)),
				}
			})
		return {
			width: innerWidth,
			height: innerHeight,
			font: getComputedStyle(document.documentElement).fontSize,
			rootOverflow: document.documentElement.scrollWidth - innerWidth,
			details,
		}
	}, selectors)
}

async function journey(profile) {
	const { key, width, height, font, zh, touch } = profile
	const tr = (en, cn) => (zh ? cn : en)
	const data = key === 'empty' ? { owner: await account('zh-CN') } : await fixtures(zh)
	const context = await browser.newContext({
		viewport: { width, height },
		locale: tr('en', 'zh-CN'),
		hasTouch: touch,
		isMobile: touch,
		timezoneId: 'Asia/Shanghai',
		reducedMotion: touch ? 'reduce' : 'no-preference',
		serviceWorkers: 'block',
	})
	const appErrors = []
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		if (url.origin === base || ['data:', 'blob:'].includes(url.protocol)) return route.fallback()
		appErrors.push('off-origin HTTP request')
		return route.abort()
	})
	if (font !== 16)
		await context.addInitScript((size) => {
			function apply() {
				if (!document.documentElement) return false
				document.documentElement.style.fontSize = size + 'px'
				return true
			}
			if (apply()) return
			const observer = new MutationObserver(() => {
				if (apply()) observer.disconnect()
			})
			observer.observe(document, { childList: true })
		}, font)
	const login = await context.request.post(base + '/api/v2/login', { data: data.owner.credentials })
	assert.equal(login.status(), 200)
	const page = await context.newPage()
	page.setDefaultTimeout(5000)
	page.on('pageerror', (err) => appErrors.push(err.name))
	page.on('requestfailed', (req) => {
		if (req.failure()?.errorText === 'net::ERR_NETWORK_CHANGED') appErrors.push('ERR_NETWORK_CHANGED')
	})
	const open = (path) => page.goto(base + path)
	const exact = (name) =>
		page.locator('main').getByText(name, { exact: true }).filter({ visible: true }).first()
	const press = async (control) => {
		await control.focus()
		await control.press('Enter')
	}
	const activate = (control) => (touch ? control.tap() : press(control))
	const snapshot = async (name, selectors = 'main,dialog[open]') => {
		await page.evaluate(() => document.fonts.ready)
		const result = await layout(page, selectors)
		testLog.push({ profile: key, surface: name, ...result })
		await page.screenshot({ path: join(folder, `${key}-${name}.png`), animations: 'disabled', timeout: 5000 })
		assert.equal(result.font, font + 'px', 'root font')
		assert.equal(result.width, width, 'layout viewport width')
		assert.ok(result.rootOverflow <= 1, 'root horizontal overflow')
		assert.deepEqual(
			result.details.filter((item) => item.horizontal > 1 || item.overflow > 2),
			[],
			`${name} width`,
		)
		assert.deepEqual(
			result.details.filter((item) => item.element.startsWith('dialog') && item.vertical > 1),
			[],
			`${name} height`,
		)
	}
	async function check(name, run) {
		try {
			await run()
			console.log(key, name, 'OK')
		} catch (error) {
			const problem = String(error.message).split('\n').slice(0, 16).join('\n')
			failures.push({ profile: key, surface: name, problem })
			console.log(key, name, 'FAILED', problem)
			await page
				.screenshot({
					path: join(folder, `${key}-${name}-failure.png`),
					animations: 'disabled',
					timeout: 5000,
				})
				.catch(() => {})
		}
	}
	try {
		if (key === 'empty') {
			await check('first-run', async () => {
				await open('/')
				await expect(page.locator('.desk .summary')).toContainText('暂时没有待办任务')
				await snapshot('workspace', 'main,.desk,.date,.summary')
				await open('/notes')
				await expect(page.locator('.directory').getByText('还没有笔记。', { exact: false })).toBeInViewport({
					ratio: 0.9,
				})
				await snapshot('notes', 'main,.notebook,.directory')
				await activate(button(page, '新建笔记'))
				await expect(page.getByRole('dialog', { name: '新建笔记' })).toBeVisible()
				await page.keyboard.press('Escape')
				await expect(page.getByRole('dialog', { name: '新建笔记' })).toBeHidden()
				await open('/drive')
				await expect(page.getByRole('heading', { name: '还没有文件' })).toBeVisible()
				const choose = button(page, '选择文件')
				await choose.scrollIntoViewIfNeeded()
				await snapshot('drive', 'main,.browser,.browser .results')
				await Promise.all([page.waitForEvent('filechooser'), activate(choose)])
				await open('/compass')
				await expect(page.getByRole('heading', { name: '给未来的自己留一本书' })).toBeVisible()
				const customize = button(page, '自定义或团队空间')
				await customize.scrollIntoViewIfNeeded()
				await snapshot('compass', 'main,.cs-page')
				await activate(customize)
				await expect(page).toHaveURL(base + '/compass/new')
			})
			assert.deepEqual(appErrors, [])
			return
		}
		await check('workspace', async () => {
			await open('/')
			const next = page.locator('.desk .summary').getByRole('link', { name: data.task.title })
			await expect(next).toBeVisible()
			await expect(page.locator('.desk time[datetime]').first()).toBeVisible()
			await snapshot('workspace', 'main,.desk,.primary-block,.date,.agenda,.summary')
			if (key === 'landscape') await expect(next).toBeInViewport({ ratio: 0.85 })
			const mapSettings = button(page, tr('Map settings', '地图设置'))
			await press(mapSettings)
			const settings = page.getByRole('dialog', { name: tr('Map settings', '地图设置') })
			await expect(settings).toBeVisible()
			await snapshot('map-settings', 'dialog[open]')
			await press(button(settings, tr('Done', '完成')))
			await expect(settings).toBeHidden()
			await expect(mapSettings).toBeFocused()
			await activate(next)
			await expect(page.locator('dialog.detail[open]')).toBeVisible()
			await page.keyboard.press('Escape')
			await expect(page.locator('dialog.detail[open]')).toBeHidden()
		})
		await check('navigation', async () => {
			await open('/')
			const menu = page.locator('#mobile-menu')
			const trigger = page.locator('.mast [data-open-navigation]')
			const search = button(page, tr('Search and actions', '搜索与快速操作'))
			if (touch) {
				await press(trigger)
				await expect(menu).toBeVisible()
				await snapshot('navigation', 'dialog[open],#mobile-menu .expanded,#mobile-menu .shortcuts')
				await page.keyboard.press('Escape')
				await expect(menu).toBeHidden()
				await expect(trigger).toBeFocused()
				await press(trigger)
			}
			await press(search)
			const palette = page.getByRole('dialog', { name: tr('Search and actions', '搜索与快速操作') })
			await expect(palette).toBeVisible()
			const input = palette.getByRole('combobox')
			await expect(input).toBeFocused()
			await snapshot('quick-switch', 'dialog[open],dialog[open] .query,dialog[open] .results')
			await page.keyboard.press('Escape')
			await expect(palette).toBeHidden()
			await expect(touch ? trigger : search).toBeFocused()
			if (touch) await press(trigger)
			const link = (touch ? menu : page.locator('#rail')).locator('a[href="/notes"]')
			await activate(link)
			await expect(page).toHaveURL(base + '/notes')
			await expect(exact(data.note.title)).toBeVisible()
		})
		await check('note-directory', async () => {
			await open('/notes')
			const make = button(page, tr('New note', '新建笔记'))
			await expect(exact(data.note.title)).toBeVisible()
			await snapshot(
				'note-directory',
				'main,.notebook,.notebook .library,.notebook .directory,.notebook .toolbar',
			)
			await press(make)
			const modal = page.getByRole('dialog', { name: tr('New note', '新建笔记') })
			await expect(modal.getByRole('textbox', { name: tr('Title', '标题'), exact: true })).toBeFocused()
			await snapshot('new-note', 'dialog[open]')
			await page.keyboard.press('Escape')
			await expect(modal).toBeHidden()
			await expect(make).toBeFocused()
			const search = page.getByRole('searchbox', { name: tr('Search notes', '搜索笔记') })
			await search.fill('zzzz-test-empty')
			await expect(page.locator('.directory')).toContainText(tr('No matches.', '找不到符合条件的笔记。'))
		})
		await check('note-reader', async () => {
			await open(`/notes/${data.note.id}`)
			const sections = page.getByRole('navigation', { name: tr('Note sections', '笔记分区') })
			const edit = button(sections, tr('Edit', '正文'))
			const read = button(sections, tr('Read', '预览'))
			const article = page.getByRole('textbox', { name: tr('Article', '笔记正文'), exact: true })
			await expect(article).toBeVisible()
			await snapshot('note-editor', 'main,.notebook,.workspace,.workspace .toolbar,.sheet,.tabs,.panels')
			await edit.focus()
			await page.keyboard.press('ArrowRight')
			await expect(read).toBeFocused()
			await read.press('Enter')
			await expect(page.getByRole('heading', { name: 'Calibration', exact: true })).toBeVisible()
			await activate(sections.locator('[data-voice-section="transcript"]'))
			const expand = button(page, tr('Expand meters', '展开录音仪'))
			const collapse = button(page, tr('Collapse meters', '收起录音仪'))
			await expect(expand).toBeVisible()
			await activate(expand)
			await expect(collapse).toBeVisible()
			await collapse.scrollIntoViewIfNeeded()
			await expect(collapse).toBeInViewport({ ratio: 0.9 })
			await snapshot('note-recorder', 'main,.notebook,.workspace,.sheet,.tabs,.transcript,.recorder,.deck')
			await activate(collapse)
			await expect(expand).toBeVisible()
		})
		if (key === 'desktop')
			await check('note-fractional-width', async () => {
				await open(`/notes/${data.note.id}`)
				const heading = page.getByRole('heading', { name: data.note.title, exact: true })
				await expect(heading).toHaveCount(1)
				const notebook = page.locator('.notebook')
				for (const value of [859.5, 860, 860.5, 861, 861.5]) {
					const actual = await notebook.evaluate((node, size) => {
						node.style.flex = '0 0 auto'
						node.style.width = size + 'px'
						return node.getBoundingClientRect().width
					}, value)
					assert.equal(actual, value)
					const headings = await heading.evaluateAll((elements) => elements.map(({ tagName }) => tagName))
					testLog.push({ profile: key, surface: 'note-container', actual, headings })
					console.log(key, 'notebook container', actual, 'title headings', headings.join(','))
				}
				assert.deepEqual(
					testLog.filter((entry) => entry.surface === 'note-container').map((entry) => entry.headings),
					[['H1'], ['H1'], ['H1'], ['H2'], ['H2']],
					'exactly one heading appropriate to the layout at fractional container widths',
				)
			})
		await check('drive', async () => {
			await open('/drive')
			const card = button(page.locator('main'), data.fileName)
			await expect(card).toBeVisible()
			await snapshot('drive', 'main,.browser,.browser .tools,.browser .results,.browser .views')
			await activate(card)
			const details = page.locator('dialog[open]')
			await expect(details).toContainText('FILE / ' + String(data.file.file_id).padStart(6, '0'))
			await snapshot(
				'drive-detail',
				'dialog[open],dialog[open] .inner,dialog[open] header,dialog[open] footer',
			)
			await page.keyboard.press('Escape')
			await expect(details).toBeHidden()
			await expect(card).toBeFocused()
			await activate(button(page, tr('List view', '列表视图')))
			await expect(card).toBeVisible()
			await snapshot('drive-list', 'main,.browser,.browser .tools,.browser .results,.browser .views')
		})
		await check('drive-retry', async () => {
			const path = /\/api\/v2\/drive\/files(?:\?.*)?$/
			let denied = 0
			let allowed = 0
			let release = false
			await page.route(path, (route) => {
				assert.equal(route.request().method(), 'GET')
				if (release) {
					allowed++
					return route.fallback()
				}
				denied++
				return route.fulfill({ status: 503, json: { code: 0, message: 'Temporary test failure' } })
			})
			try {
				await open('/drive')
				const retry = button(page, tr('Retry', '重试'))
				await expect(retry).toBeVisible({ timeout: 11000 })
				await retry.scrollIntoViewIfNeeded()
				await snapshot('drive-retry', 'main,.browser,.browser .results')
				release = true
				await activate(retry)
				await expect(button(page.locator('main'), data.fileName)).toBeVisible()
				assert.ok(denied > 0)
				assert.equal(allowed, 1)
				console.log(key, 'drive GET failures/success after Retry', denied, allowed)
			} finally {
				await page.unroute(path)
			}
		})
		await check('compass', async () => {
			await open(`/compass/spaces/${data.space.id}`)
			await expect(exact(data.entry.title)).toBeVisible()
			await snapshot('compass-library', 'main,.cs-page,.cs-inner,.cs-page .find,#compass-results')
			await activate(page.locator(`[data-entry="${data.entry.id}"]`))
			await expect(page).toHaveURL(base + `/compass/entries/${data.entry.id}`)
			const title = page.getByRole('heading', { name: data.entry.title, exact: true })
			await expect(title).toBeVisible()
			await snapshot('compass-reader', 'main,.reader,.reader-layout,.contents-rail,article')
			const prefs = button(page, tr('Reading preferences', '阅读偏好'))
			await press(prefs)
			const dialog = page.getByRole('dialog', { name: tr('Reading preferences', '阅读偏好') })
			await expect(dialog).toBeVisible()
			await snapshot('reading-preferences', 'dialog[open],dialog[open] .inner')
			const size = dialog.getByRole('combobox', { name: new RegExp('^' + tr('Size', '字号')) })
			const article = page.locator('article[data-size]')
			await expect(article).toHaveAttribute('data-size', 'medium')
			await size.selectOption('large')
			await page.keyboard.press('Escape')
			await expect(dialog).toBeHidden()
			await expect(article).toHaveAttribute('data-size', 'medium')
			await expect(prefs).toBeFocused()
			await press(prefs)
			await expect(size).toHaveValue('medium')
			await size.selectOption('large')
			await activate(button(dialog, tr('Save preferences', '保存偏好')))
			await expect(dialog).toBeHidden()
			await expect(prefs).toBeFocused()
			await expect(article).toHaveAttribute('data-size', 'large')
			await page.reload()
			await expect(article).toHaveAttribute('data-size', 'large')
			const heading = page.getByRole('heading', { name: data.part, exact: true })
			const contents = button(page, tr('Contents', '目录'))
			if (await contents.isVisible()) {
				await press(contents)
				const toc = page.getByRole('dialog', { name: tr('Contents', '目录') })
				await expect(toc).toBeVisible()
				await page.keyboard.press('Escape')
				await expect(toc).toBeHidden()
				await expect(contents).toBeFocused()
				await press(contents)
			}
			await press(button(page, data.part))
			await expect(heading).toBeFocused()
			await expect(heading).toBeInViewport()
		})
		if (key === 'desktop')
			await check('desktop-degradation', async () => {
				await open('/')
				const settingsButton = button(page, 'Map settings')
				const settings = page.getByRole('dialog', { name: 'Map settings' })
				const map = page.locator('[data-terrain]')
				async function quality(value, state) {
					await press(settingsButton)
					await settings.getByRole('combobox', { name: /^Quality/ }).selectOption(value)
					await press(button(settings, 'Done'))
					await expect(map).toHaveAttribute('data-terrain', state, { timeout: 13000 })
					await expect(settingsButton).toBeFocused()
					await snapshot('map-' + value, 'main,.desk,.primary-block,[data-terrain]')
				}
				await quality('fine', '3d')
				await expect(map.locator('canvas')).toHaveCount(1)
				await quality('static', 'static')
				await expect(map.locator('canvas')).toHaveCount(0)
				const station = map.locator('[data-station-index]').first()
				await press(station)
				await expect(
					page.locator('.desk .summary').getByRole('link', { name: data.task.title }),
				).toBeVisible()
				await quality('eco', '3d')
				await page.reload()
				await expect(map).toHaveAttribute('data-terrain', '3d', { timeout: 13000 })
				await press(settingsButton)
				await expect(settings.getByRole('combobox', { name: /^Quality/ })).toHaveValue('eco')
				await page.keyboard.press('Escape')
				await expect(settingsButton).toBeFocused()
			})
		assert.deepEqual(appErrors, [])
	} finally {
		await context.close()
	}
}

try {
	for (const profile of profiles.filter(({ key }) => !requested || requested === key)) await journey(profile)
	assert.ok(observe || failures.length === 0, `${failures.length} layout checks failed`)
} finally {
	await writeFile(
		join(folder, 'measurements.json'),
		JSON.stringify({ observations: testLog, failures }, null, 2),
	)
	await browser.close()
}
