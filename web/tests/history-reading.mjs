import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { actor, button, expect, report, step, visit, witness } from './history-journey-fixture.mjs'

const output = process.env.HISTORY_EVIDENCE
const mode = process.env.HISTORY_READING_MODE
const marker = '轨道综合维护验收'
const long = '高低压仪器交接顺序与跨年度检修验收记录'
const projectTitle = marker + ' · ' + long.repeat(3)
const snapshotName = '更换阀门前的手动保存点 · ' + long.repeat(3)
const taskSaved = '外环压力检查 · ' + long.repeat(3)
const taskCurrent = '当前压力检查 · ' + long.repeat(3)
const tails = ['当前内容末尾：核对蓝色压力表。', '保存点正文末尾：交接旧校准表。']
const year = 2025
const archiveYear = new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Asia/Shanghai' }).format()
const stamp = (date) => `${date}T04:00:00Z`
const issues = []
const measurements = []

function observe(ok, name, detail) {
	if (ok) return
	issues.push({ name, detail })
	report(`${name}: ${JSON.stringify(detail)}`)
}

const pathFor = (values = {}) => `/projects/history?${new URLSearchParams({ year, q: marker, ...values })}`
const snapshotPath = ({ project, snapshot }) => `/projects/${project.id}/versions?version=${snapshot.id}`
const capture = async (page, name) => {
	await page.evaluate(() => document.fonts.ready)
	await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
}

async function fixture({ json }) {
	const project = await json('/projects', { title: projectTitle })
	const archived = await json('/projects', { title: marker + ' · 已归档的末期交付项目' })
	const make = (id, fields) => json(`/projects/${id}/tasks`, fields)
	const body = (lines, tail) =>
		Array.from({ length: lines }, (_, index) => `<p>${index + 1} ${long}。</p>`).join('') + `<p>${tail}</p>`
	const task = await make(project.id, {
		title: taskSaved,
		description: body(35, tails[1]),
		priority: 5,
		start_date: stamp('2024-12-29'),
		end_date: stamp('2025-01-03'),
	})
	await make(project.id, {
		title: '第二段检修',
		start_date: stamp('2025-10-13'),
		end_date: stamp('2025-10-17'),
	})
	await make(project.id, { title: '只有结束日，不应成为截止点', end_date: stamp('2025-10-28') })
	await make(project.id, { title: '尚未安排日期的讨论' })
	const deadlineTask = await make(archived.id, { title: '独立年底截止', due_date: stamp('2025-12-31') })
	const archivedSnapshot = await json(`/projects/${archived.id}/versions`, {
		name: '归档前保存点',
		request_id: randomUUID(),
	})
	await json(`/tasks/${deadlineTask.id}`, { title: '归档前更名的独立年底截止' }, 'PATCH')
	await json(`/projects/${archived.id}`, { is_archived: true }, 'PATCH')
	const snapshot = await json(`/projects/${project.id}/versions`, {
		name: snapshotName,
		request_id: randomUUID(),
	})
	await json(
		`/tasks/${task.id}`,
		{ title: taskCurrent, description: body(14, tails[0]), priority: 1 },
		'PATCH',
	)
	await json(`/tasks/${task.id}/comments`, { comment: '<p>保存点之后留下的合成巡检记录。</p>' })
	const timeline = await json(
		`/projects/timeline?${new URLSearchParams({ year, q: marker, timezone: 'Asia/Shanghai' })}`,
	)
	const range = timeline.items.find((row) => row.id === project.id)
	const deadline = timeline.items.find((row) => row.id === archived.id)
	assert.equal(timeline.total, 2)
	assert.equal(timeline.incomplete_tasks, 1)
	assert.equal(timeline.undated_tasks, 1)
	assert.equal(range.scheduled_days, 8)
	assert.equal(range.elapsed_days, 8)
	assert.deepEqual(range.scheduled_spans, [
		{ start: '2025-01-01', end: '2025-01-03' },
		{ start: '2025-10-13', end: '2025-10-17' },
	])
	assert.deepEqual(range.deadline_days ?? [], [])
	assert.equal(deadline.scheduled_days, 0)
	assert.deepEqual(deadline.deadline_days, [{ date: '2025-12-31', count: 1, open: 1, done: 0 }])
	const milestone = await json(
		`/projects/history?${new URLSearchParams({ year: archiveYear, q: marker, timezone: 'Asia/Shanghai' })}`,
	)
	assert.ok(
		milestone.items.some(
			(row) => row.project_id === archived.id && row.kind === 'archived' && row.occurred_at,
		),
	)
	const plan = await json(`/projects/${project.id}/versions/${snapshot.id}/preview`)
	assert.equal(plan.can_restore, true)
	assert.equal(plan.preserved.comments, 1)
	assert.equal(plan.preserved.permissions, true)
	const archivedPlan = await json(`/projects/${archived.id}/versions/${archivedSnapshot.id}/preview`)
	assert.equal(archivedPlan.can_restore, false)
	return { project, archived, archivedSnapshot, snapshot, task }
}

async function fonts(page, scale) {
	await page.evaluate(async (scale) => {
		document.documentElement.style.fontSize = scale + '%'
		await document.fonts.ready
		await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
	}, scale)
}

async function labelLayout(track) {
	return track.evaluate((node) => {
		const frame = node.getBoundingClientRect()
		const labels = [...node.querySelectorAll('.tick')].flatMap((mark) => {
			const label = mark.querySelector('span') ?? mark
			if (getComputedStyle(label).display === 'none') return []
			const range = new Range()
			range.selectNodeContents(label)
			const glyphs = range.getBoundingClientRect()
			return glyphs.width
				? [
						{
							text: label.textContent.trim(),
							left: glyphs.left - frame.left,
							right: glyphs.right - frame.left,
							bottom: glyphs.bottom - frame.top,
						},
					]
				: []
		})
		const plotTop = Number.parseFloat(getComputedStyle(node, '::before').top)
		const tickTop = Number.parseFloat(getComputedStyle(node.querySelector('.tick'), '::after').top)
		return {
			labels,
			width: frame.width,
			plotTop,
			tickTop,
			overlaps: labels
				.slice(1)
				.filter((label, index) => label.left < labels[index].right - 1)
				.map((label) => label.text),
			dips: labels.filter((label) => label.bottom > plotTop + 1).map((label) => label.text),
			outside: labels
				.filter((label) => label.left < -1 || label.right > frame.width + 1)
				.map((label) => label.text),
		}
	})
}

async function timeline(person, data, name, scale) {
	const { page } = person
	const history = page.locator('.history')
	const row = history.locator('article').filter({ hasText: projectTitle })
	const archived = history.locator('article').filter({ hasText: data.archived.title })
	await visit(page, pathFor(), row)
	await fonts(page, scale)
	await expect(history.locator('article')).toHaveCount(2)
	await expect(row.locator('.bar.scheduled')).toHaveCount(2)
	await expect(row.locator('.bar.elapsed')).toHaveCount(2)
	await expect(row.locator('.track .mark')).toHaveCount(0)
	await expect(archived.locator('.bar')).toHaveCount(0)
	await expect(archived.locator('.track .mark')).toHaveCount(1)
	await expect(history).toContainText('个任务无日期，未纳入')
	await expect(history).toContainText('个缺开始或结束且无截止日期，未纳入')
	await row.evaluate((node) => node.scrollIntoView({ block: 'center' }))
	await capture(page, name + '-year')
	const annual = await labelLayout(row.locator('.track'))
	observe(
		annual.labels.length >= 4 &&
			!annual.overlaps.length &&
			!annual.dips.length &&
			!annual.outside.length &&
			annual.tickTop >= annual.plotTop,
		name + ' annual labels',
		annual,
	)
	await history.getByRole('button', { name: '10月', exact: true }).click()
	await expect(page).toHaveURL(/[?&]month=10/)
	await expect(row.locator('.bar.scheduled')).toHaveCount(1)
	await expect(archived.locator('.track .mark')).toHaveCount(0)
	const month = await labelLayout(row.locator('.track'))
	observe(
		month.labels.length >= 4 &&
			!month.overlaps.length &&
			!month.dips.length &&
			!month.outside.length &&
			month.tickTop >= month.plotTop,
		name + ' month labels',
		month,
	)
	await row.locator('summary').click()
	await expect(row.locator('dd')).toContainText(['2025-01-01 – 2025-01-03', '2025-10-13 – 2025-10-17'])
	const date = history.locator('[data-day="2025-10-13"]')
	await date.press('Enter')
	await expect(page).toHaveURL(/day=2025-10-13/)
	await expect(history.locator('article')).toHaveCount(1)
	await capture(page, name + '-filtered')
	await visit(
		page,
		pathFor({ tab: 'lifecycle', year: archiveYear }),
		history.getByRole('link', { name: data.archived.title, exact: true }),
	)
	await fonts(page, scale)
	const event = history.locator('li').filter({ hasText: data.archived.title })
	await expect(event).toContainText('归档')
	await expect(event.locator('time')).toContainText(archiveYear)
	await event.evaluate((node) => node.scrollIntoView({ block: 'center' }))
	await capture(page, name + '-archive')
	measurements.push({ name, annual, month })
}

async function version(person, data, name, scale) {
	const { page } = person
	const detail = page.locator('.version-detail')
	await visit(page, snapshotPath(data), detail.getByRole('heading', { name: snapshotName, exact: true }))
	await fonts(page, scale)
	await expect(button(detail, '恢复到此版本')).toBeEnabled()
	const fold = detail.locator('.fold').filter({ hasText: taskSaved })
	const titleRoom = await fold.evaluate((node) => ({
		fold: node.clientWidth,
		title: node.querySelector('.entity-name').clientWidth,
	}))
	if (titleRoom.fold < 400)
		observe(titleRoom.title >= titleRoom.fold * 0.8, name + ' narrow task title is squeezed', titleRoom)
	if (name.startsWith('320-')) {
		await fold.evaluate((node) => node.scrollIntoView({ block: 'center' }))
		await capture(page, name + '-changed-task')
	}
	await fold.click()
	const comparison = detail.locator('.comparison')
	await expect(comparison.locator('dd').filter({ hasText: taskCurrent })).toBeVisible()
	await expect(comparison.locator('dd').filter({ hasText: taskSaved })).toBeVisible()
	const dateField = comparison.locator('dt').filter({ hasText: /^开始时间$/ })
	await expect(dateField).toHaveCount(0)
	await button(comparison, '查看全部字段').click()
	await expect(dateField.first()).toBeVisible()
	await button(comparison, '仅显示差异').click()
	await expect(dateField).toHaveCount(0)
	await comparison.evaluate((node) => node.scrollIntoView({ block: 'start' }))
	await capture(page, name + '-comparison')
	const bodies = []
	for (const text of tails) {
		const tail = comparison.getByText(text, { exact: true })
		await expect(tail).toBeAttached()
		const body = await tail.evaluate((node) => {
			const field = node.closest('dd')
			return {
				innerScroll: field.scrollHeight - field.clientHeight,
				tabIndex: field.tabIndex,
				overflow: getComputedStyle(field).overflowY,
			}
		})
		bodies.push({ text, ...body })
		observe(body.innerScroll <= 1, name + ' body uses a separate scrolling area', body)
		await tail.evaluate((node) => node.scrollIntoView({ block: 'center' }))
		await capture(page, `${name}-body-end-${bodies.length}`)
	}
	const priorities = await comparison
		.locator('dt')
		.filter({ hasText: /^优先级$/ })
		.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().top))
	const layout = await comparison.evaluate((node) => node.clientWidth)
	observe(
		layout < 500 || priorities.length === 1 || Math.abs(priorities[0] - priorities[1]) < 4,
		name + ' priority values do not have a shared row',
		{ priorities, layout },
	)
	let pair
	if (priorities.length === 1) {
		const field = comparison
			.locator('dt')
			.filter({ hasText: /^优先级$/ })
			.locator('xpath=..')
		const current = await field.locator('dd').nth(0).boundingBox()
		const saved = await field.locator('dd').nth(1).boundingBox()
		pair = { current, saved }
		if (layout < 500)
			observe(saved.y >= current.y + current.height, name + ' narrow version values are not stacked', pair)
		else if (layout >= 650)
			observe(
				saved.x > current.x && Math.abs(saved.y - current.y) < 1,
				name + ' wide version values are not paired',
				pair,
			)
	}
	observe(
		await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
		name + ' page overflow',
		{ layout },
	)
	await button(detail, '恢复到此版本').click()
	const dialog = page.getByRole('dialog', { name: '确认恢复项目内容' })
	await expect(dialog).toContainText('条评论')
	await expect(dialog).toContainText('当前权限')
	await expect(button(dialog, '确认恢复')).toBeEnabled()
	await capture(page, name + '-restore-review')
	const change = await dialog.getByRole('columnheader', { name: '将更新' }).boundingBox()
	const footer = await dialog.locator('footer').boundingBox()
	observe(
		change && footer && change.y + change.height <= footer.y + 1,
		name + ' restore impact hidden below the confirmation buttons',
		{ change, footer },
	)
	const target = dialog.locator('details.restore-target')
	if (await target.count()) {
		const disclosure = target.locator('summary')
		await disclosure.press('Enter')
		await expect(target.locator('p')).toHaveText(snapshotName)
		await expect(target).toHaveAttribute('open', '')
		await disclosure.press('Enter')
		await expect(target).not.toHaveAttribute('open', '')
	}
	await button(dialog, '取消').click()
	await expect(dialog).toHaveCount(0)
	assert.equal((await person.json(`/tasks/${data.task.id}`)).title, taskCurrent)
	measurements.push({ name, bodies, priorities, layout, pair, titleRoom, restoreReview: { change, footer } })
	if (name.startsWith('390-')) {
		await visit(
			page,
			snapshotPath({ project: data.archived, snapshot: data.archivedSnapshot }),
			detail.getByRole('heading', { name: data.archivedSnapshot.name }),
		)
		await fonts(page, scale)
		await expect(button(detail, '恢复到此版本')).toBeDisabled()
		await expect(detail).toContainText(/取消(?:项目)?归档/)
		await capture(page, name + '-archived-snapshot')
	}
}

await witness(async () => {
	const desktop = await actor('mapper', { width: 1440, language: 'zh-CN', zone: 'Asia/Shanghai' })
	const touch = await actor('mapper', { width: 320, language: 'zh-CN', zone: 'Asia/Shanghai' })
	const writes = []
	try {
		step('synthetic ranges, archive event and snapshot without restore')
		const data = await fixture(desktop)
		for (const person of [desktop, touch]) {
			await person.page.route('**/api/v2/projects/**/restore', (route) => route.abort())
			person.page.on('request', (request) => {
				if (/\/api\/v2\/(tasks|projects)(?:\/|\?)/.test(request.url()) && request.method() !== 'GET')
					writes.push(request.method())
			})
		}
		for (const [person, width, height, scale] of [
			[touch, 320, 640, 200],
			[touch, 390, 844, 150],
			[desktop, 1440, 900, 125],
			[desktop, 2048, 1070, 100],
		]) {
			const name = `${width}-${scale}`
			await person.page.setViewportSize({ width, height })
			step(name + ' timeline')
			await timeline(person, data, name, scale)
			step(name + ' versions')
			await version(person, data, name, scale)
		}
		assert.deepEqual(writes, [])
		if (mode === 'verify') assert.deepEqual(issues, [])
	} catch (error) {
		console.error(error.message)
		await capture(touch.page, 'failure-touch').catch(() => {})
		await capture(desktop.page, 'failure-desktop').catch(() => {})
		throw error
	} finally {
		const version = desktop.context.browser()?.version()
		await writeFile(
			join(output, 'summary.json'),
			JSON.stringify({ engine: process.env.ENGINE, version, issues, measurements, writes }, null, 2),
		)
		report(
			`${process.env.ENGINE} ${version} · ${measurements.length} checks · ${issues.length} layout observations`,
		)
		await desktop.context.close()
		await touch.context.close()
	}
})
