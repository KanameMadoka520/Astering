import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium, expect } from '@playwright/test'

const { base, version, password, project, list, board, task, widths } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.ok(['legacy', 'candidate'].includes(version))
const legacy = version === 'legacy'
const browser = await chromium.launch()
const listPath = `/projects/${project.id}/${list.id}`
const listAPI = `/api/v2/projects/${project.id}/views/${list.id}/tasks`

async function exercise(width) {
	const touch = width === 390
	const context = await browser.newContext({
		locale: 'zh-CN', isMobile: touch, hasTouch: touch, viewport: { width, height: touch ? 844 : 720 },
		reducedMotion: 'reduce', serviceWorkers: 'block',
	})
	const records = []
	const violations = []
	let page
	let stage = 'initial list'
	try {
		const login = await context.request.post(base + '/api/v2/login', { data: { username: 'mapper', password } })
		assert.ok(login.ok(), `login ${login.status()}`)
		const { token } = await login.json()
		page = await context.newPage()
		page.setDefaultTimeout(25000)
		if (legacy) await page.addInitScript(({ base, token }) => {
			localStorage.setItem('API_URL', base)
			localStorage.setItem('token', token)
		}, { base, token })
		await page.route('**/*', (route) => {
			const request = route.request()
			const url = new URL(request.url())
			if (['blob:', 'data:'].includes(url.protocol)) return route.continue()
			if (url.origin === base && (['GET', 'HEAD'].includes(request.method()) ||
				(request.method() === 'POST' && url.pathname === '/api/v2/user/token/refresh'))) return route.continue()
			violations.push([request.method(), url.origin === base ? url.pathname : 'external'])
			return route.abort()
		})
		page.on('pageerror', (error) => violations.push(['pageerror', error.name]))
		const isListRead = (url) => new URL(url).pathname === listAPI
		page.on('response', (response) => {
			if (!isListRead(response.url())) return
			const request = response.request()
			const params = new URL(request.url()).searchParams
			const { responseStart, requestStart } = request.timing()
			records.push({ stage, status: response.status(), ms: Math.round(responseStart - requestStart),
				params: [...params.keys()].filter((name, i, keys) => keys.indexOf(name) === i).map((name) =>
					[name, ['q', 's'].includes(name) ? (params.get(name) ? 'present' : 'empty') : params.getAll(name)]),
			})
		})
		page.on('requestfailed', (request) => {
			if (isListRead(request.url())) records.push({ stage, failure: request.failure()?.errorText })
		})
		const press = (locator) => touch ? locator.tap() : locator.click()
		const boardRows = page.locator(legacy ? '.kanban-view .task' : '[data-board] [data-card] [data-open]')
		const listRows = page.locator(legacy ? '.list-view .tasks [data-task-id] .task-link' : '[data-view="list"] [data-row] [data-open]')
		const result = legacy
			? page.locator(`.list-view [data-task-id="${task.id}"] .task-link`)
			: page.locator(`[data-view="list"] [data-open="${task.id}"]`)
		async function switchTo(view) {
			if (!legacy) return page.getByRole('combobox', { name: /^(项目视图|Project view)$/ }).selectOption(String(view.id))
			const nav = page.locator('nav.switch-view-nav')
			const target = nav.getByRole('link', { name: view.id === list.id ? /^(列表|List)$/ : /^(看板|Kanban)$/ })
			const menu = nav.locator('.switch-view-dropdown-trigger')
			await expect(target.first().or(menu)).toBeVisible({ timeout: 25000 })
			if (await menu.isVisible()) await menu.press('Enter')
			await target.first().press('Enter')
		}
		await page.goto(base + listPath)
		await expect(listRows.first()).toBeVisible({ timeout: 30000 })
		stage = 'initial list to board'
		await switchTo(board)
		await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/${board.id}(?:[?#]|$)`))
		await expect(boardRows.first()).toBeVisible({ timeout: 30000 })
		stage = 'board to list'
		await switchTo(list)
		await expect(listRows.first()).toBeVisible({ timeout: 30000 })
		if (!legacy) await expect(page.getByRole('heading', { level: 1, name: project.title, exact: true })).toBeVisible()
		const initialCount = await listRows.count()
		assert.ok(initialCount >= 1 && initialCount <= 250)
		await expect(result).toHaveCount(0)
		stage = 'find task'
		if (legacy) {
			// Use the old shareable search parameter to test the same server-side title search.
			await page.goto(base + listPath + '?s=' + encodeURIComponent(task.title))
		} else {
			const search = page.getByRole('searchbox', { name: /^(搜索任务|Search tasks)$/ })
			await search.fill(task.title)
			await search.press('Enter')
		}
		await expect(result).toHaveText(task.title, { timeout: 25000 })
		assert.equal(await listRows.count(), 1)
		if (!legacy) {
			const row = page.locator(`[data-view="list"] [data-row="${task.id}"]`)
			for (const control of ['button.state', 'button.favorite'])
				await expect(row.locator(control)).toHaveAccessibleDescription(task.title)
		}
		stage = 'open and close task'
		const detail = legacy ? page.locator('.task-view') : page.getByRole('dialog', { name: /^(任务详情|Task details)$/ })
		await press(result)
		await expect(detail.getByText(task.title, { exact: true }).first()).toBeVisible({ timeout: 25000 })
		if (legacy) {
			const close = detail.getByRole('button', { name: /^(关闭任务详情|Close task detail)$/ })
			const back = detail.locator('.back-button')
			await press(close.or(back).first())
		} else await page.keyboard.press('Escape')
		await expect(detail).toBeHidden({ timeout: 10000 })
		await expect(result).toBeVisible()
		if (!legacy) await expect(result).toBeFocused()
		stage = 'list to board'
		await switchTo(board)
		await expect(boardRows.first()).toBeVisible({ timeout: 30000 })
		stage = 'return to filtered list'
		await switchTo(list)
		await expect(result).toHaveText(task.title, { timeout: 25000 })
		assert.equal(await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - innerWidth)), 0)
		assert.deepEqual(violations, [])
		console.log(JSON.stringify({ version, width, initialCount, passed: true }))
	} catch (error) {
		if (page) {
			const path = new URL(page.url()).pathname
			const alerts = await page.locator('main [role="alert"], .load-error, .list-view__load-error').allTextContents()
			console.log(JSON.stringify({ version, width, stage, path, alerts: alerts.map((text) => text.trim()) }))
		}
		throw error
	} finally {
		console.log(JSON.stringify({ version, width, stage, records, violations }))
		await context.close()
	}
}

let failures = 0
try {
	for (const width of widths) {
		try { await exercise(width) }
		catch (error) {
			failures++
			console.error(String(error).split('\n').slice(0, 12).join('\n'))
		}
	}
} finally {
	await browser.close()
}
process.exitCode = failures > 0 ? 1 : 0
