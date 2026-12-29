import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect, firefox, webkit } from '@playwright/test'

const { origin, password, output, record } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert(!process.env.DATABASE_URL)
const browser = await { chromium, firefox, webkit }[process.env.ENGINE].launch({
	executablePath: process.env.BROWSER_PATH,
})
const results = []
const errors = []
const failures = []
const taskBody = {
	en: 'Inspect the north intake and photograph the gauge before handoff.',
	'zh-CN': '完成北侧进水口巡检，交接前拍摄压力表。',
}
const widths = [
	{ width: 320, height: 720, language: 'en', zoom: 100 },
	{ width: 390, height: 844, language: 'zh-CN', zoom: 100 },
	{ width: 430, height: 932, language: 'en', zoom: 100 },
	{ width: 320, height: 720, language: 'en', zoom: 200 },
	{ width: 1366, height: 900, language: 'en', zoom: 100 },
]

function watch(page) {
	page.setDefaultTimeout(10000)
	page.on('pageerror', (error) => errors.push(error.name))
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (url.origin !== origin && !['data:', 'blob:'].includes(url.protocol)) errors.push('external')
	})
}

async function login(context, username = 'reader') {
	const response = await context.request.post(origin + '/api/v2/login', {
		data: { username, password },
	})
	assert.equal(response.status(), 200)
	const { token } = await response.json()
	return async function api(path, data, method = data ? 'POST' : 'GET', statuses = [200, 201]) {
		const reply = await context.request.fetch(origin + '/api/v2' + path, {
			headers: { Authorization: 'Bearer ' + token },
			data,
			method,
			maxRedirects: 0,
		})
		assert(statuses.includes(reply.status()), method + ' ' + path + ' · ' + reply.status())
		return reply.status() === 304 ? undefined : reply.json()
	}
}

function measure(node, body) {
	const dialog = node.getBoundingClientRect()
	const scroll = node.querySelector('.content')
	const description = [...node.querySelectorAll('p')].find((item) => item.textContent.trim() === body)
	const relationship = node.querySelector(
		'progress[aria-label*="ubtasks"], progress[aria-label="已完成子任务"]',
	)
	const geometry = (element) => {
		if (!element) return null
		const bounds = element.getBoundingClientRect()
		return { top: Math.round(bounds.top), bottom: Math.round(bounds.bottom) }
	}
	return {
		viewportWidth: innerWidth,
		viewportHeight: innerHeight,
		dialog: geometry(node),
		header: geometry(node.querySelector('.inside > header')),
		headerText: geometry(node.querySelector('.inside > header > h2')),
		title: geometry(node.querySelector('h3')),
		description: geometry(description),
		relationship: geometry(relationship),
		progress: geometry([...node.querySelectorAll('dd')].find((item) => item.textContent.trim() === '60%')),
		scrollTop: scroll.scrollTop,
		overflow: scroll.scrollWidth - scroll.clientWidth,
		mainActions: [
			...node.querySelectorAll(
				'.navigation button, .tools button, .column-picker :is(button, select), dd button, .inside > header > button, .assignment-fields button',
			),
		]
			.map((button) => {
				const bounds = button.getBoundingClientRect()
				return {
					name: (button.getAttribute('aria-label') || button.textContent).trim().replace(/\s+/g, ' '),
					x: Math.round(bounds.left),
					y: Math.round(bounds.top),
					height: Math.round(bounds.height),
					width: Math.round(bounds.width),
				}
			})
			.filter(({ width, height }) => width && height),
	}
}

async function run({ width, height, language, zoom }) {
	const zh = language === 'zh-CN'
	const touch = width < 500
	const context = await browser.newContext({
		viewport: { width, height },
		locale: language,
		hasTouch: touch,
		isMobile: touch && process.env.ENGINE !== 'firefox',
		reducedMotion: 'reduce',
	})
	const page = await context.newPage()
	watch(page)
	const file = width + '-' + zoom + '-' + language
	try {
		const api = await login(context)
		await api('/user/settings/general', { language, timezone: 'Asia/Shanghai' }, 'PATCH', [200, 304])
		const project = await api('/projects', { title: zh ? '海岸巡检 · 港口交接' : 'Coastal survey · Handoff' })
		const path = '/projects/' + project.id
		const view = project.views.find(({ view_kind }) => view_kind === 'kanban')
		const buckets = path + '/views/' + view.id + '/buckets'
		const lane = (await api(buckets)).items[0]
		const other = await api(buckets, { title: zh ? '待交接' : 'Handoff' })
		const createTask = (fields) => api(path + '/tasks', { ...fields, bucket_id: lane.id })
		const parent = await createTask({ title: zh ? '设置巡检仪表' : 'Set up inspection equipment' })
		const task = await createTask({
			title: zh ? '北侧进水口巡检' : 'Inspect the north intake',
			description: '<p>' + taskBody[language] + '</p>',
			percent_done: 0.6,
		})
		const child = await createTask({ title: zh ? '仪表照片' : 'Photograph the gauge', done: true })
		const relate = (id, otherId) =>
			api('/tasks/' + id + '/relations', { other_task_id: otherId, relation_kind: 'subtask' })
		await relate(parent.id, task.id)
		await relate(task.id, child.id)
		const populated = await createTask({
			title: zh ? '码头巡检交接确认' : 'Pier inspection handoff',
			start_date: '2031-02-20T01:00:00Z',
			end_date: '2031-02-20T02:00:00Z',
			due_date: '2031-02-21T02:00:00Z',
			priority: 3,
			assignees: [{ id: (await api('/user')).id }],
			description: '<p>' + taskBody[language] + '</p>',
		})
		const label = await api('/labels', { title: zh ? '安全交接' : 'Safety handoff', hex_color: 'a26a24' })
		await api('/tasks/' + populated.id + '/labels', { label_id: label.id })
		await page.goto(origin + path + '/' + view.id)
		if (zoom !== 100) await page.addStyleTag({ content: `html {font-size:${zoom}% !important}` })
		const card = page.locator('[data-open="' + task.id + '"]')
		await expect(card).toBeVisible()
		if (touch) await card.tap()
		else {
			await card.focus()
			await page.keyboard.press('Enter')
		}
		const dialog = page.locator('dialog.detail[open]')
		await expect(dialog.getByText(taskBody[language], { exact: true })).toBeVisible()
		await expect(
			dialog.getByRole('progressbar', { name: zh ? '已完成子任务' : 'Subtasks completed' }),
		).toHaveAttribute('value', '1')
		await page.evaluate(() => document.fonts.ready)
		const baseline = await dialog.evaluate(measure, taskBody[language])
		results.push({ case: file, ...baseline })
		await page.screenshot({ path: join(output, file + '.png') })
		if (record) return

		assert.equal(baseline.overflow, 0)
		assert.equal(baseline.scrollTop, 0)
		assert(
			baseline.headerText.top >= baseline.header.top && baseline.headerText.bottom <= baseline.header.bottom,
			'Dialog header does not clip',
		)
		if (touch) {
			assert.equal(baseline.dialog.top, 0)
			assert.equal(baseline.dialog.bottom, height)
			for (const { name, width, height } of baseline.mainActions)
				assert(width >= 44 && height >= 44, name + ' touch target')
		}
		if (touch && zoom === 100) {
			assert(baseline.description.bottom < (width === 320 ? 660 : height * 0.66), 'Initial description')
			assert(baseline.relationship.bottom <= height, 'Subtask progress in initial view')
		} else if (zoom === 200) {
			const body = dialog.getByText(taskBody[language], { exact: true })
			await body.evaluate((node) =>
				node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }),
			)
			assert(
				await body.evaluate((node) => {
					const area = node.closest('.content').getBoundingClientRect()
					const range = document.createRange()
					range.selectNodeContents(node)
					const lines = [...range.getClientRects()].filter((rect) => rect.width && rect.height)
					return (
						lines.length > 0 &&
						lines.every(
							(rect) =>
								rect.top >= area.top &&
								rect.bottom <= area.bottom &&
								rect.left >= area.left &&
								rect.right <= area.right,
						)
					)
				}),
				'Every line of the enlarged description fits after scrolling',
			)
			await page.screenshot({ path: join(output, file + '-reading.png') })
			await dialog.locator('.content').evaluate((node) => (node.scrollTop = 0))
		}
		await verifyActions(page, dialog, card, { zh, touch, task, child, other, api, file })
		if (touch) await page.locator('[data-station="' + lane.id + '"]').tap()
		const secondCard = page.locator('[data-open="' + populated.id + '"]')
		await secondCard.click()
		await expect(dialog.getByText(label.title, { exact: true })).toBeVisible()
		await expect(dialog.locator('.assignment .assigned')).toHaveCount(1)
		for (const date of ['start_date', 'end_date', 'due_date']) {
			await expect(dialog.locator(`time[datetime="${populated[date]}"]`)).toBeVisible()
		}
		await expect(dialog.getByText('3', { exact: true }).filter({ visible: true }).first()).toBeVisible()
		await page.screenshot({ path: join(output, file + '-scheduled.png') })
		assert.equal((await dialog.evaluate(measure, taskBody[language])).overflow, 0)
		await dialog.locator('[data-detail-close]').click()
		await expect(secondCard).toBeFocused()
		if (width === 390) {
			await api(path + '/users', { username: 'mapper', permission: 0 })
			const reader = await browser.newContext({
				viewport: { width, height },
				hasTouch: true,
				reducedMotion: 'reduce',
			})
			try {
				await login(reader, 'mapper')
				const visitor = await reader.newPage()
				watch(visitor)
				await visitor.goto(origin + path + '/' + view.id + '?task=' + populated.id)
				const details = visitor.locator('dialog.detail[open]')
				await expect(details.getByText(taskBody[language], { exact: true })).toBeVisible()
				await expect(details.locator('.assignment .assigned')).toHaveCount(1)
				await expect(details.getByText(label.title, { exact: true })).toBeVisible()
				await expect(details.locator(`time[datetime="${populated.start_date}"]`)).toBeVisible()
				await expect(details.locator('.column-picker, [data-edit-description], .facts button')).toHaveCount(0)
				await visitor.screenshot({ path: join(output, file + '-reader.png') })
			} finally {
				await reader.close()
			}
		}
	} catch (error) {
		failures.push({ case: file, reason: error.message })
		await page.screenshot({ path: join(output, file + '-failure.png') }).catch(() => {})
	} finally {
		await context.close()
	}
}

async function verifyActions(page, dialog, card, { zh, touch, task, child, other, api, file }) {
	const close = dialog.locator('[data-detail-close]')
	const button = (name) => dialog.getByRole('button', { name, exact: true })
	const click = (node) => (touch ? node.tap() : node.click())
	await expect(close).toBeFocused()
	const locate = button(zh ? '定位任务' : 'Locate task')
	await expect(locate).toHaveCount(1)
	await click(locate)
	await expect(dialog).toHaveCount(0)
	await expect(card).toBeFocused()
	await click(card)
	await expect(close).toBeFocused()
	const start = button(zh ? '开始日期' : 'Start date')
	const end = button(zh ? '结束日期' : 'End date')
	for (const edge of [start, end]) {
		await click(edge)
		await expect(page.locator('dialog[open]')).toHaveCount(2)
		await page.keyboard.press('Escape')
		await expect(edge).toBeFocused()
	}
	const reminders = button(zh ? '设置提醒' : 'Set reminders')
	await click(reminders)
	const reminderPanel = page.getByRole('dialog', { name: zh ? '提醒' : 'Reminders', exact: true })
	await expect(reminderPanel).toBeVisible()
	await click(reminderPanel.getByRole('button', { name: zh ? '取消' : 'Cancel', exact: true }))
	await expect(reminders).toBeFocused()
	const people = button(zh ? '指派成员' : 'Assign people')
	const labels = button(zh ? '添加标签' : 'Add label')
	await expect(button(zh ? '周期打卡' : 'Periodic check-ins')).toBeVisible()
	await people.focus()
	await page.keyboard.press('Enter')
	await expect(
		dialog.getByRole('searchbox', { name: zh ? '搜索项目成员' : 'Search project members' }),
	).toBeFocused()
	await click(
		dialog.locator('.assignment-fields').getByRole('button', { name: zh ? '收起' : 'Close', exact: true }),
	)
	await click(labels)
	await expect(dialog.getByRole('searchbox', { name: zh ? '搜索标签' : 'Find labels' })).toBeFocused()
	await click(
		dialog.locator('.assignment-fields').getByRole('button', { name: zh ? '收起' : 'Close', exact: true }),
	)

	const edit = dialog.locator('[data-edit-description]')
	await click(edit)
	const draft = dialog.getByRole('textbox', { name: zh ? '任务描述' : 'Task description', exact: true })
	const amended = zh ? '已添补临时观察记录。' : 'An editable synthetic field note.'
	await draft.fill(amended)
	if (touch) {
		const larger = await page.addStyleTag({ content: 'html {font-size:175% !important}' })
		await expect(draft).toContainText(amended)
		assert.equal(await dialog.locator('.content').evaluate((node) => node.scrollWidth - node.clientWidth), 0)
		await larger.evaluate((node) => node.remove())
	}
	await click(button(zh ? '放弃' : 'Discard'))
	await expect(dialog.locator('[data-keep-description]')).toBeVisible()
	await page.screenshot({ path: join(output, file + '-draft.png') })
	await click(dialog.locator('[data-keep-description]'))
	await expect(draft).toBeFocused()
	await expect(draft).toContainText(amended)
	assert.equal((await api('/tasks/' + task.id)).description, '<p>' + taskBody[zh ? 'zh-CN' : 'en'] + '</p>')
	const path = '/tasks/' + task.id
	const written = page.waitForResponse(
		(response) =>
			new URL(response.url()).pathname === '/api/v2' + path && response.request().method() === 'PATCH',
	)
	await click(button(child.title))
	assert.equal((await written).status(), 200)
	await expect(dialog.getByRole('heading', { name: child.title, exact: true })).toBeVisible()
	await click(dialog.locator('.links').getByRole('button', { name: task.title, exact: true }))
	await expect(dialog.getByText(amended, { exact: true })).toBeVisible()
	assert((await api(path)).description.includes(amended))
	await expect(edit).toBeVisible()

	const column = dialog.locator('.column-picker select')
	await column.selectOption(String(other.id))
	await click(button(zh ? '移动任务' : 'Move task'))
	await expect(dialog.locator('.navigation .where')).toHaveText(other.title)
	await click(close)
	await expect(dialog).toHaveCount(0)
	await expect(card).toBeFocused()
}

try {
	for (const options of widths) await run(options)
} finally {
	await writeFile(join(output, 'layout.json'), JSON.stringify({ results, failures, errors }, null, 2) + '\n')
	await browser.close()
}
assert.deepEqual(errors, [])
assert.deepEqual(failures, [])
console.log(
	'PASS board detail',
	process.env.ENGINE,
	record ? 'baseline' : 'regression',
	results.map(({ case: label, description, relationship }) => ({ label, description, relationship })),
)
