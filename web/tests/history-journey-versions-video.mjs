import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from '@playwright/test'
import { button, expect, response, shot, visit } from './history-journey-fixture.mjs'

const { LAB_ORIGIN: origin, HISTORY_EVIDENCE: output, SYNTHETIC_LAB_LOGIN: password } = process.env
const { widths, record, localizedNames } = JSON.parse(
	await readFile(join(output, '..', 'recording.json'), 'utf8'),
)
const projectTitle = '北岸巡检交接'
const savedName = '第一轮复核完成'
const savedTitle = '海岸测点复核与交接'
const currentTitle = '临时更新：潮位观测点清单'
const savedBody = ['沿蓝线复核北岸的三个固定测点。', '交接图例沿用第一轮巡检编号。']
const currentBody = ['现场先登记潮位观测点，固定测点留待下次。', '交接改用临时观测清单。']
const commentText = '当日交接留言：北岸测点已复核。'
const expectedFacts = {
	permissions: true,
	comments: 1,
	checkins: 1,
	progress: 1,
	time_entries: 1,
	comment_attachments: 0,
}

async function actor(browser, username, options = {}) {
	const context = await browser.newContext({
		locale: 'zh-CN',
		timezoneId: 'Asia/Shanghai',
		deviceScaleFactor: 1,
		serviceWorkers: 'block',
		...options,
	})
	let blocked = 0
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		if (url.origin === origin || ['blob:', 'data:'].includes(url.protocol)) return route.continue()
		blocked++
		return route.abort()
	})
	const api = origin + '/api/v2'
	const login = await context.request.post(api + '/login', {
		data: { username, password },
		maxRedirects: 0,
	})
	assert.equal(login.status(), 200, 'synthetic login')
	const { token } = await login.json()
	assert.ok(token)
	const request = (path, data, method = data === undefined ? 'GET' : 'POST') =>
		context.request.fetch(api + path, {
			method,
			data,
			maxRedirects: 0,
			headers: {
				Authorization: 'Bearer ' + token,
				...(method === 'PATCH' && { 'Content-Type': 'application/merge-patch+json' }),
			},
		})
	const settings = await request(
		'/user/settings/general',
		{ timezone: 'Asia/Shanghai', language: 'zh-CN' },
		'PATCH',
	)
	assert.ok(settings.ok() || settings.status() === 304, 'synthetic locale')
	return {
		context,
		blocked: () => blocked,
		async json(path, data, method) {
			const result = await request(path, data, method)
			assert.ok(result.ok(), `${method ?? 'Request'} ${path} HTTP ${result.status()}`)
			return result.status() === 204 ? undefined : result.json()
		},
	}
}

const html = (paragraphs) => paragraphs.map((text) => '<p>' + text + '</p>').join('')
const pathForTask = (id) => '/tasks/' + id

async function seed(owner, editor, reader) {
	const { id: project } = await owner.json('/projects', { title: projectTitle })
	const root = '/projects/' + project
	const log = root + '/versions'
	await owner.json(root + '/users', { username: 'editor', permission: 1 })
	const { id } = await owner.json(root + '/tasks', { title: savedTitle, description: html(savedBody) })
	const { id: progressTask } = await owner.json(root + '/tasks', { title: '登记巡检照片' })
	async function configure(taskId, options) {
		const path = pathForTask(taskId) + '/routine'
		const { revision } = await owner.json(path)
		return (await owner.json(path, { enabled: true, timezone: 'Asia/Shanghai', revision, ...options }, 'PUT'))
			.routine
	}
	const check = await configure(id)
	const progress = await configure(progressTask, { target: 4, unit: '处' })
	const saved = await owner.json(log, { name: savedName, request_id: randomUUID() })
	await owner.json(root + '/users', { username: 'reader', permission: 0 })
	const task = pathForTask(id)
	await editor.json(task, { title: currentTitle, description: html(currentBody) }, 'PATCH')
	await editor.json(task + '/comments', { comment: html([commentText]) })
	await editor.json(task + '/routine/check-in', {
		date: check.date,
		revision: check.revision,
		completed: true,
	})
	await editor.json(pathForTask(progressTask) + '/routine/progress', {
		date: progress.date,
		revision: progress.revision,
		amount: 2,
	})
	const now = Date.now()
	const timing = {
		task_id: id,
		start_time: new Date(now - 3_600_000).toISOString(),
		end_time: new Date(now - 2_400_000).toISOString(),
		comment: '现场复核用时',
	}
	const entry = await owner.json('/time-entries', timing)
	const endpoint = log + '/' + saved.id
	const plan = await owner.json(endpoint + '/preview')
	assert.equal(plan.can_restore, true)
	assert.deepEqual(plan.preserved, expectedFacts)
	assert.equal((await reader.json(root)).max_permission, 0)
	return { root, log, id, task, progressTask, saved, endpoint, timing, entry }
}

const exact = (scope, value) => scope.getByText(value, { exact: true })
const field = (scope, name) => scope.locator('.pair').filter({ has: exact(scope.page(), name) })
const versionLayout = '.version-ui, .version-detail, .comparison'
const viewportFor = (width) => ({ width, height: { 1366: 850, 390: 844, 320: 700 }[width] })

async function show(locator) {
	await locator.waitFor({ state: 'visible' })
	await expect(async () => {
		await locator.evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }))
		await expect(locator).toBeInViewport({ timeout: 500 })
	}).toPass({ timeout: 5_000 })
}

async function comparison(panel, name, left, right, activate) {
	const change = panel.locator('.entity .fold').filter({ hasText: name })
	await activate(change)
	const section = panel.locator('.comparison')
	await expect(section).toContainText(left)
	await expect(section).toContainText(right)
	return section
}

async function verifyFacts(owner, editor, reader, fixture) {
	const task = await owner.json(fixture.task)
	assert.equal(task.title, savedTitle)
	for (const text of savedBody) assert.ok(task.description.includes(text), 'saved paragraph restored')
	for (const text of currentBody) assert.ok(!task.description.includes(text), 'divergent paragraph replaced')
	const comments = await owner.json(fixture.task + '/comments')
	assert.equal(comments.total, 1)
	assert.ok(JSON.stringify(comments).includes(commentText), 'comment after snapshot retained')
	assert.equal((await editor.json(fixture.task + '/routine')).completed_period, true)
	assert.equal((await editor.json(pathForTask(fixture.progressTask) + '/routine')).current_amount, 2)
	assert.equal((await reader.json(fixture.root)).max_permission, 0)
	assert.equal((await editor.json(fixture.root)).max_permission, 1)
	const time = await owner.json('/time-entries/' + fixture.entry.id)
	assert.equal(time.task_id, fixture.id)
	assert.equal(time.comment, fixture.timing.comment)
	assert.equal(Date.parse(time.end_time) - Date.parse(time.start_time), 20 * 60 * 1000)
	return { comments: comments.total, check_in: true, progress: 2, minutes: 20, reader: 0, editor: 1 }
}

function timestamp(ms) {
	return new Date(ms).toISOString().slice(11, 23)
}

async function journey(browser, editor, reader, width) {
	const viewport = viewportFor(width)
	const owner = await actor(browser, 'mapper', {
		viewport,
		isMobile: width <= 390,
		hasTouch: width <= 390,
		...(record && { recordVideo: { dir: join(output, 'raw'), size: viewport } }),
	})
	let page
	let stage = 'fixture'
	let passed = false
	const chapters = []
	try {
		const fixture = await seed(owner, editor, reader)
		page = await owner.context.newPage()
		page.setDefaultTimeout(13_000)
		const started = performance.now()
		const title = (name) => page.getByRole('heading', { name, exact: true })
		const activate = (locator) => (width <= 390 ? locator.tap() : locator.click())
		const openTask = page.locator(`[data-open="${fixture.id}"]`)
		const panel = page.locator('.version-detail')
		let posts = 0
		page.on('request', (request) => {
			if (request.method() === 'POST' && request.url() === origin + '/api/v2' + fixture.endpoint + '/restore')
				posts++
		})
		async function scene(name, text, selector = versionLayout, hold = 2500) {
			stage = name
			chapters.push({ start: Math.round(performance.now() - started), text })
			await shot(page, width + '-' + name, selector)
			if (record) await new Promise((resolve) => setTimeout(resolve, hold))
		}

		stage = 'enter-project'
		await visit(page, fixture.root, openTask)
		await expect(openTask).toContainText(currentTitle)
		await scene('01-project', '在项目中查看当前任务，随后从「项目操作」进入历史版本。', '')
		await activate(button(page, '项目操作'))
		await activate(page.getByRole('link', { name: '历史版本', exact: true }))
		await expect(title('历史版本')).toBeVisible()
		await activate(page.locator('.catalogue .point').filter({ hasText: savedName }))
		await expect(title(savedName)).toBeVisible()
		const first = await comparison(panel, savedTitle, currentTitle, savedTitle, activate)
		await show(field(first, '标题'))
		await scene('02-title', '展开任务差异，对照当前标题和保存时的标题。')
		await show(field(first, '描述'))
		await scene('03-body', '对照两份正文，确认要恢复的是第一轮巡检记录。', versionLayout, 3500)
		await expect(first).toContainText(currentBody[1])
		await expect(first).toContainText(savedBody[1])

		stage = 'review-restore'
		const review = button(page, '恢复到此版本')
		const dialog = page.getByRole('dialog', { name: '确认恢复项目内容', exact: true })
		await activate(review)
		const facts = dialog.locator('.facts')
		for (const label of ['当前权限', '1 条评论', '1 次打卡', '1 条进度记录', '1 条计时记录']) {
			await expect(exact(facts, label)).toBeVisible()
		}
		await show(facts)
		await scene('04-facts', '确认页列出现有权限及会保留的评论、打卡、进度与计时记录。', 'dialog[open]', 3600)
		await activate(button(dialog, '取消'))
		await expect(dialog).toBeHidden()
		assert.equal(posts, 0)
		assert.equal((await owner.json(fixture.task)).title, currentTitle)
		await scene('05-cancel', '先取消一次，当前内容仍保持原样，也没有发起恢复。')
		await activate(review)
		const sent = response(page, fixture.endpoint + '/restore', 'POST')
		await activate(button(dialog, '确认恢复'))
		const result = await sent
		assert.equal(result.status(), 200)
		const receipt = await result.json()
		assert.equal(receipt.verified, true)
		assert.equal(receipt.restored_from_version_id, fixture.saved.id)
		assert.equal(receipt.version.kind, 'restored')
		assert.ok(receipt.before_version_id > 0)
		assert.equal(posts, 1)
		assert.equal((await owner.json(fixture.log)).total, 3)
		const suffix = ' · #' + fixture.saved.sequence + ' · ' + savedName
		const restoredHeading = '已恢复' + suffix
		const safetyHeading = '恢复前' + suffix
		if (localizedNames) {
			assert.equal(receipt.version.name, 'Restored' + suffix, 'restore receipt retains the original API name')
			await expect(panel.locator('h2')).toHaveText(restoredHeading)
		}
		const status = exact(page.locator('.version-ui'), '内容已恢复并核验。')
		await show(status)
		await scene(
			'06-receipt',
			'确认后等待服务器核验，页面给出恢复回执和恢复前保存点入口。',
			versionLayout,
			3200,
		)

		await activate(page.getByRole('link', { name: '查看恢复前的保存点' }))
		await expect(panel).toContainText('恢复前自动保存')
		assert.equal(new URL(page.url()).searchParams.get('version'), String(receipt.before_version_id))
		if (localizedNames) {
			const safety = await owner.json(fixture.log + '/' + receipt.before_version_id)
			assert.equal(safety.name, 'Before restore' + suffix, 'safety snapshot retains the original API name')
			const heading = panel.locator('h2')
			await expect(heading).toHaveText(safetyHeading)
			await show(heading)
			await scene('07-safety-title', '恢复前自动保存的版本使用中文标题。')
		}
		const before = await comparison(panel, currentTitle, savedBody[0], currentBody[0], activate)
		await show(field(before, '描述'))
		await scene('07-safety-copy', '打开自动保存点，能找回恢复前的临时清单正文。', versionLayout, 3500)

		stage = 'verify-restored-task'
		const snapshots = button(panel, '全部保存点')
		if (await snapshots.isVisible()) await activate(snapshots)
		if (localizedNames) {
			const catalogue = page.locator('.catalogue')
			await expect(exact(catalogue, restoredHeading)).toBeVisible()
			await expect(exact(catalogue, safetyHeading)).toBeVisible()
		}
		await activate(button(page.locator('.version-ui'), projectTitle))
		await expect(openTask).toContainText(savedTitle)
		await activate(openTask)
		const body = page.locator('.task-body').filter({ hasText: savedBody[0] })
		await show(body)
		await scene('08-restored-task', '回到项目并打开任务，核对已恢复的标题和正文。', '', 3100)
		const comment = exact(page, commentText)
		await show(comment)
		await scene('09-retained-comment', '继续查看该任务，保存点之后提交的交接留言仍可阅读。', '', 3500)
		const retained = await verifyFacts(owner, editor, reader, fixture)
		assert.equal(owner.blocked() + editor.blocked() + reader.blocked(), 0, 'all requests remained in the lab')
		await writeFile(
			join(output, width + '-checks.json'),
			JSON.stringify(
				{
					viewport,
					restore_posts: posts,
					cancel_preserved_current_title: true,
					verified_receipt: true,
					before_snapshot_opens: true,
					localized_snapshot_headings: Boolean(localizedNames),
					preserved_plan: expectedFacts,
					retained,
				},
				null,
				2,
			) + '\n',
		)
		if (record) {
			const cues = chapters.map(({ start, text }, index) => {
				const end = chapters[index + 1]?.start ?? Math.round(performance.now() - started)
				return `${index + 1}\n${timestamp(start)} --> ${timestamp(end)}\n${text}\n`
			})
			await writeFile(join(output, width + '-version-restore.zh-CN.vtt'), 'WEBVTT\n\n' + cues.join('\n'))
		}
		passed = true
		console.log(width, 'verified cancel, one restore, safety snapshot and five retained facts')
	} catch (error) {
		console.error(width, stage, error.stack)
		if (page) await page.screenshot({ path: join(output, width + '-failure.png') }).catch(() => {})
		throw error
	} finally {
		const video = page?.video()
		await owner.context.close()
		if (video) {
			const clip = join(output, width + '-version-restore' + (passed ? '' : '-incomplete') + '.webm')
			await video.saveAs(clip)
			await video.delete()
			if (passed) {
				const inspection = await browser.newPage()
				try {
					await inspection.goto(pathToFileURL(clip).href)
					const player = inspection.locator('video')
					await inspection.waitForFunction(() => document.querySelector('video')?.readyState >= 2)
					const metadata = await player.evaluate((media) => ({
						width: media.videoWidth,
						height: media.videoHeight,
						duration: media.duration,
					}))
					assert.equal(metadata.width, viewport.width)
					assert.equal(metadata.height, viewport.height)
					assert.ok(Number.isFinite(metadata.duration) && metadata.duration >= 20, 'clip decodes')
					const { size } = await stat(clip)
					assert.ok(size > 10_000, 'nonempty visual evidence')
					await writeFile(
						join(output, width + '-video.json'),
						JSON.stringify({ ...metadata, size }, null, 2) + '\n',
					)
				} finally {
					await inspection.close()
				}
			}
		}
	}
}

const browser = await chromium.launch()
try {
	const editor = await actor(browser, 'editor')
	const reader = await actor(browser, 'reader')
	for (const width of widths) await journey(browser, editor, reader, width)
} finally {
	await browser.close()
}
