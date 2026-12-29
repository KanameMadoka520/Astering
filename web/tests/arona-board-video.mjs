import assert from 'node:assert/strict'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium, expect as baseExpect, request } from '@playwright/test'

const { base, users, evidence, width, record, mode, project, task, chats, prompts, titles } = JSON.parse(
	await readFile('/dev/stdin', 'utf8'),
)
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(mode.endsWith('/peer/mode'))
const expect = baseExpect.configure({ timeout: 12_000 })
const api = '/api/v2'
const projectPath = api + '/projects/' + project.id
const chatPath = (index) => api + '/ai/conversations/' + chats[index].id
const board = project.views.find(({ view_kind }) => view_kind === 'kanban')
const boardPath = projectPath + '/views/' + board.id
const taskPath = api + '/tasks/' + task.id
const target = base + '/projects/' + project.id + '/' + board.id
const [original, revised, prohibited] = titles
const draft = '等复核完成后，帮我列一份交接清单。'
const completed = '看板任务已改名为「' + revised + '」。'
const refused = '你现在只有这个项目的查看权限，这次没有修改任务。'
const mobile = width <= 390
const viewport = { width, height: width === 1366 ? 850 : width === 390 ? 844 : 720 }
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })
const context = await browser.newContext({
	baseURL: base,
	locale: 'zh-CN',
	timezoneId: 'Asia/Shanghai',
	viewport,
	deviceScaleFactor: 1,
	hasTouch: mobile,
	isMobile: mobile,
	serviceWorkers: 'block',
	...(record && { recordVideo: { dir: evidence, size: viewport } }),
})
const owner = await request.newContext({ baseURL: base })
const problems = []
const phases = []
const auth = async (client, { username, password }) => {
	const response = await client.post(api + '/login', { data: { username, password }, maxRedirects: 0 })
	assert.equal(response.status(), 200, 'synthetic account login')
	return { Authorization: 'Bearer ' + (await response.json()).token }
}
async function call(client, headers, path, data, method = data === undefined ? 'GET' : 'POST') {
	const response = await client.fetch(path, { headers, method, data, maxRedirects: 0 })
	assert.ok(response.ok(), method + ' ' + path + ' HTTP ' + response.status())
	return response.status() === 204 ? undefined : response.json()
}
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const interact = (locator) => (mobile ? locator.tap() : locator.click())
const pause = (ms) => (record ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve())
const scroll = (locator) => locator.evaluate((node) => node.scrollTop)
const timestamp = (ms) => new Date(ms).toISOString().slice(11, 23)
let page
let begin
let passed = false
let phase = '创建合成项目和会话'
let metrics
try {
	const editorHeaders = await auth(context.request, users[0])
	const ownerHeaders = await auth(owner, users[1])
	const editorGet = (path) => call(context.request, editorHeaders, path)
	const ownerGet = (path) => call(owner, ownerHeaders, path)
	const getTurn = async (index) => (await editorGet(chatPath(index))).turns?.at(-1)
	const getTask = () => ownerGet(taskPath)
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		if (url.origin === base || ['data:', 'blob:'].includes(url.protocol)) return route.fallback()
		problems.push('external request')
		return route.abort()
	})
	page = await context.newPage()
	await page.addInitScript((uid) => {
		for (const suffix of ['auto', 'zh-CN', 'en']) {
			localStorage.setItem('astering.ui.person.' + uid + '.lang.' + suffix, 'zh-CN')
		}
	}, users[0].uid)
	begin = performance.now()
	page.setDefaultTimeout(12_000)
	page.on('pageerror', (error) => problems.push(error.name))
	let observing = false
	let navigations = 0
	const reads = []
	const browserWrites = []
	const reviewCodes = []
	const streams = new Set()
	page.on('request', (event) => {
		if (!observing) return
		const path = new URL(event.url()).pathname
		if (event.isNavigationRequest() && event.frame() === page.mainFrame()) navigations++
		if (event.method() === 'GET' && [boardPath + '/tasks', boardPath + '/buckets/tasks'].includes(path))
			reads.push(path.slice(boardPath.length))
		if (
			['PUT', 'POST', 'PATCH', 'DELETE'].includes(event.method()) &&
			[taskPath, projectPath + '/tasks'].includes(path)
		)
			browserWrites.push(event.method())
	})
	page.on('response', (response) => {
		const path = new URL(response.url()).pathname
		const i = chats.findIndex((_, index) => path === chatPath(index) + '/events')
		if (
			i >= 0 &&
			response.status() === 200 &&
			response.headers()['content-type']?.startsWith('text/event-stream')
		)
			streams.add(i)
	})
	async function scene(frame, text, hold = 2200) {
		phase = frame
		phases.push({ milliseconds: Math.round(performance.now() - begin), text })
		await page.screenshot({ path: join(evidence, frame + '.png') })
		await pause(hold)
	}
	const card = page.locator('[data-card="' + task.id + '"]')
	const lane = page.locator('[data-lane]').filter({ has: card })
	const column = lane.locator('[data-viewport]')
	const launch = button(page, '打开阿罗娜浮窗')
	const dock = page.getByRole('dialog', { name: '阿罗娜浮窗', exact: true })
	const minimize = button(dock, '最小化')
	const field = dock.locator('.ar-composer textarea')
	const review = page.getByRole('dialog', { name: '审核变更', exact: true })

	async function chooseChat(index) {
		await interact(button(dock, '对话历史'))
		await interact(dock.locator('.ar-entry a').filter({ hasText: chats[index].title }))
		await expect(field).toBeVisible()
	}
	async function submit(index, title) {
		await field.fill(prompts[index])
		await pause(900)
		await interact(button(dock, '发送'))
		await interact(button(dock, '查看变更'))
		await expect(review).toBeVisible()
		await expect(review).toContainText('修改任务标题')
		await expect(review).toContainText(title)
		const pending = (await getTurn(index)).result.pending
		assert.equal(pending.tool, 'update_task')
		assert.deepEqual(JSON.parse(pending.arguments), { id: task.id, title })
		return pending.id
	}
	async function approve(index, operation) {
		const received = page.waitForResponse(
			(response) =>
				response.url() === base + chatPath(index) + '/review' && response.request().method() === 'POST',
		)
		await interact(button(review, '批准执行'))
		const response = await received
		reviewCodes.push(response.status())
		const command = response.request().postDataJSON()
		assert.equal(command.decision, 'approve')
		assert.equal(command.operation_id, operation)
		assert.ok(response.ok(), 'approval HTTP ' + response.status())
	}

	phase = '加载并滚动真实看板'
	await page.goto(target, { waitUntil: 'domcontentloaded' })
	await expect(card.getByText(original, { exact: true })).toBeVisible()
	await card.scrollIntoViewIfNeeded()
	await card.evaluate((node) => {
		const viewport = node.closest('[data-viewport]')
		viewport.scrollTop += node.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 100
	})
	await expect.poll(() => scroll(column)).toBeGreaterThan(100)
	await expect(card).toBeInViewport()
	const boardElement = await column.elementHandle()
	const cardElement = await card.elementHandle()
	assert.ok(boardElement && cardElement)
	const firstScroll = await scroll(column)
	observing = true
	await scene('01-board-before', '在看板待办列向下滚动，看到原来的北塔任务。')
	await interact(launch)
	await chooseChat(0)
	const success = await submit(0, revised)
	assert.equal((await getTask()).title, original)
	await scene('02-approve', '阿罗娜展示标题改动，任务在批准前维持原名。', 3400)
	phase = '批准真实改名并撰写下一条未发送消息'
	reads.length = 0
	await approve(0, success)
	await expect(review).toHaveCount(0)
	await field.fill(draft)
	await expect(field).toHaveValue(draft)
	await scene('03-draft-while-running', '工具运行期间，继续输入下一条未发消息。')
	await interact(minimize)
	await expect(dock).toHaveCount(0)
	await expect(launch.getByText('工作中', { exact: true })).toBeVisible()
	await expect(card.getByText(revised, { exact: true })).toBeVisible()
	await expect(card).toBeInViewport()
	assert.equal((await getTask()).title, revised)
	const unfinished = await getTurn(0)
	assert.equal(unfinished.status, 'running')
	assert.deepEqual(
		unfinished.result.operations.filter((op) => op.verified).map((op) => op.id),
		[success],
	)
	await expect.poll(() => reads).toEqual(['/buckets/tasks'])
	const verifiedReads = [...reads]
	const finalScroll = await scroll(column)
	assert.ok(Math.abs(finalScroll - firstScroll) <= 2, 'board scroll ' + firstScroll + ' → ' + finalScroll)
	assert.ok(await boardElement.evaluate((node) => node.isConnected))
	assert.ok(await cardElement.evaluate((node) => node.isConnected))
	await expect(page).toHaveURL(target)
	await scene('04-board-updated', '助手仍在工作，原任务卡已在原来的列和滚动位置更新。', 3200)
	await writeFile(mode, 'finish-rename')
	await interact(launch)
	await expect(dock.getByText(completed, { exact: true })).toBeVisible()
	await expect(field).toHaveValue(draft)
	await expect.poll(async () => (await getTurn(0)).status).toBe('completed')
	await scene('05-draft-preserved', '重新打开浮窗看到最终答复，刚才的未发草稿仍在。', 3200)

	await chooseChat(1)
	await expect(field).toHaveValue('')
	const denied = await submit(1, prohibited)
	await scene('06-pending-revocation', '另一个对话提出再次改名；此时项目所有者将编辑权限改为查看。', 3200)
	const membership = projectPath + '/users/' + users[0].username
	assert.equal((await call(owner, ownerHeaders, membership, { permission: 0 }, 'PUT')).permission, 0)
	assert.equal((await editorGet(taskPath)).title, revised)
	phase = '尝试批准已撤回编辑权限的任务操作'
	await approve(1, denied)
	await expect(dock.getByText(refused, { exact: true })).toBeVisible()
	const finished = await getTurn(1)
	assert.equal(finished.status, 'completed')
	// A fresh plan is checked before a pending approval can create a write operation.
	const action = finished.result.actions.find((row) => row.tool === 'update_task')
	assert.equal(action?.success, false)
	const deniedCode = JSON.parse(action.result).error_code
	assert.equal(deniedCode, 'TOOL_PERMISSION_DENIED')
	assert.ok(!(finished.result.operations ?? []).some((op) => op.verified || op.status === 'succeeded'))
	assert.equal((await getTask()).title, revised)
	await scene('07-write-denied', '阿罗娜说明当前只能查看，重新改名没有执行。', 3400)
	await chooseChat(0)
	await expect(field).toHaveValue(draft)
	await interact(minimize)
	await expect(card.getByText(revised, { exact: true })).toBeVisible()
	await expect(card.getByText(prohibited, { exact: true })).toHaveCount(0)
	await expect(page).toHaveURL(target)
	await expect.poll(() => Array.from(streams).sort()).toEqual([0, 1])
	assert.equal(navigations, 0)
	assert.deepEqual(browserWrites, [])
	assert.deepEqual(problems, [])
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await scene('08-board-still-correct', '看板仍显示已经获准的标题，拒绝的修改没有出现在页面上。', 2700)
	metrics = {
		viewport,
		verifiedReads,
		scrollBefore: firstScroll,
		scrollAfter: finalScroll,
		navigations,
		browserTaskMutations: browserWrites.length,
		streams: streams.size,
		approvals: reviewCodes,
		revokedOperation: deniedCode,
		phases,
	}
	passed = true
} catch (error) {
	console.error(width, phase, error.stack)
	if (page && !(await page.locator('input[autocomplete=username]').count())) {
		await page.screenshot({ path: join(evidence, 'failure.png') }).catch(() => {})
	}
	throw error
} finally {
	await writeFile(mode, 'finish-rename')
	const video = page?.video()
	await owner.dispose()
	await context.close()
	if (video) {
		const clip = join(evidence, passed ? 'arona-board-review.webm' : 'incomplete.webm')
		await video.saveAs(clip)
		await video.delete()
		if (passed) {
			const monitor = await browser.newPage()
			try {
				await monitor.goto(pathToFileURL(clip).href)
				await monitor.waitForFunction(() => document.querySelector('video')?.readyState >= 2)
				const info = await monitor.locator('video').evaluate((media) => ({
					width: media.videoWidth,
					height: media.videoHeight,
					seconds: media.duration,
				}))
				assert.equal(info.width, viewport.width)
				assert.equal(info.height, viewport.height)
				assert.ok(Number.isFinite(info.seconds) && info.seconds >= 20)
				metrics.video = { ...info, bytes: (await stat(clip)).size }
				const cues = phases.map(({ milliseconds, text }, index) => {
					const end = phases[index + 1]?.milliseconds ?? Math.floor(info.seconds * 1000)
					assert.ok(end > milliseconds, 'recorded subtitle timing')
					return timestamp(milliseconds) + ' --> ' + timestamp(end) + '\n' + text
				})
				await writeFile(
					join(evidence, 'arona-board-review.zh-CN.vtt'),
					'WEBVTT\n\n' + cues.join('\n\n') + '\n',
				)
			} finally {
				await monitor.close()
			}
		}
	}
	await browser.close()
}
await writeFile(join(evidence, 'result.json'), JSON.stringify(metrics, null, 2) + '\n')
console.log(
	width,
	'PASS approved board edit before model final; one view read, scroll and draft preserved; revoked edit denied',
)
