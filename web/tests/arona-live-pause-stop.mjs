import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { api, base, browser, chats, engine, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12_000 })
const mode = process.env.ARONA_PRIVATE_MODE
assert.ok(mode?.endsWith('/peer/mode'))
const mobile = engine === 'webkit'
const language = mobile ? 'zh-CN' : 'en'
const viewport = { width: mobile ? 320 : 1440, height: 800 }
const context = await browser.newContext({
	baseURL: base,
	locale: language,
	viewport,
	isMobile: mobile,
	hasTouch: mobile,
	serviceWorkers: 'block',
})
const outsider = await browser.newContext({ baseURL: base })
const page = await context.newPage()
const issues = []
const mutations = []
const text = (zh, en) => (mobile ? zh : en)
const button = (scope, zh, en) => scope.getByRole('button', { name: text(zh, en), exact: true })
const editor = (scope) => scope.locator('.ar-composer textarea')
const launcher = button(page, '打开阿罗娜浮窗', 'Open Arona panel')
const dock = page.getByRole('dialog', { name: text('阿罗娜浮窗', 'Arona panel'), exact: true })
const review = page.getByRole('dialog', { name: text('审核变更', 'Review changes'), exact: true })
const finalDraft = 'Confirm the new turn after both pauses ended.'
page.setDefaultTimeout(12_000)
page.on('pageerror', (error) => issues.push(error.name))

try {
	await sameOrigin(context, issues)
	await page.addInitScript(
		({ uid, language }) => {
			for (const suffix of ['auto', 'zh-CN', 'en'])
				localStorage.setItem(`astering.ui.person.${uid}.lang.${suffix}`, language)
		},
		{ uid: users[0].uid, language },
	)
	const headers = await login(context, users[0])
	const foreign = await login(outsider, users[1])
	async function call(path, data) {
		const response = await context.request.fetch(path, { headers, method: data ? 'POST' : 'GET', data })
		assert.equal(response.status(), data && path !== api + '/ai/preferences' ? 201 : 200, path)
		return response.json()
	}
	const project = await call(api + '/projects', { title: 'Paused turn fixture project' })
	const board = project.views.find(({ view_kind }) => view_kind === 'kanban')
	assert.ok(board?.id && board.default_bucket_id)
	const boardRoute = `/projects/${project.id}/${board.id}`
	const boardAPI = `${api}/projects/${project.id}/views/${board.id}`
	const tasks = async () => (await call(`${boardAPI}/task-order?bucket_id=${board.default_bucket_id}`)).items
	const baseline = await tasks()
	const chat = await call(chats, { title: 'Stop paused turns' })
	const detail = `${chats}/${chat.id}`
	const record = () => call(detail)
	const last = async () => (await record()).turns.at(-1)
	const prefs = api + '/ai/preferences'
	await call(prefs, {
		revision: (await call(prefs)).revision,
		default_profile: 'custom-pause-stop',
		profiles: [
			{
				id: 'custom-pause-stop',
				name: 'Review or pause',
				options: {
					mode: 'write',
					approval: 'review',
					write_project_ids: [project.id],
					connection_id: 'arona-fixture',
					search_mode: 'off',
					max_rounds: 2,
					max_operations: 8,
					timeout_seconds: 45,
					stop_at_segment_limit: true,
					tool_modules: { project_tasks: 'write', notes: 'off', compass: 'off' },
				},
			},
		],
	})
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (request.method() === 'POST' && path.startsWith(detail + '/'))
			mutations.push(path.slice(detail.length))
	})
	await page.goto(base + boardRoute, { waitUntil: 'domcontentloaded' })
	const form = page.locator('input[autocomplete=username]')
	await form.or(launcher).first().waitFor()
	if (await form.isVisible()) {
		await form.fill(users[0].username)
		await page.locator('#password').fill(users[0].password)
		await page.locator('button[type=submit]').click()
	}
	await launcher.click()
	await button(dock, '对话历史', 'Conversation history').click()
	await dock.locator(`.ar-entry a[href*="chat=${chat.id}"]`).click()

	async function draftWhileRunning(scope, draft, release, expected) {
		await button(scope, '发送', 'Send').click()
		await expect(button(scope, '插话', 'Steer')).toBeVisible()
		await expect(editor(scope)).toHaveValue('')
		await editor(scope).fill(draft)
		await writeFile(mode, release)
		await expect.poll(async () => (await last()).status).toBe(expected)
		return last()
	}
	async function endTurn(scope, paused, preserved) {
		const unauthorized = await outsider.request.post(detail + '/stop', { headers: foreign })
		assert.ok([403, 404].includes(unauthorized.status()))
		assert.deepEqual(await last(), paused)
		const end = button(scope, '结束本回合', 'End turn')
		await expect(end).toBeEnabled()
		const bounds = await end.boundingBox()
		assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= viewport.width + 1)
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		await end.scrollIntoViewIfNeeded()
		const actions = scope.locator('.ar-paused-actions button')
		await expect(actions).toHaveCount(2)
		const centers = await actions.evaluateAll((items) =>
			items.map((button) => {
				const box = button.getBoundingClientRect()
				return box.y + box.height / 2
			}),
		)
		assert.ok(Math.abs(centers[0] - centers[1]) < 2)
		await page.screenshot({
			path: join(evidence, 'pause-stop-' + paused.status + '.png'),
			animations: 'disabled',
		})
		const [stopped] = await Promise.all([
			page.waitForResponse(
				(response) => response.url() === base + detail + '/stop' && response.request().method() === 'POST',
			),
			end.click(),
		])
		assert.equal(stopped.status(), 201)
		await expect(editor(scope)).toHaveValue(preserved)
		await expect(end).toBeHidden()
		const saved = await last()
		assert.equal(saved.status, 'stopped')
		assert.equal(saved.id, paused.id)
		assert.equal(saved.prompt, paused.prompt)
		assert.ok(saved.finished && !saved.result.pending && !saved.result.pause)
		assert.deepEqual(saved.result.steps, paused.result.steps)
		assert.deepEqual(saved.result.actions, paused.result.actions)
		assert.deepEqual(saved.result.operations, paused.result.operations)
		assert.deepEqual(await tasks(), baseline)
	}

	const budgetPrompt = `Read the project in project ${project.id}.`
	await editor(dock).fill(`Propose a task in project ${project.id}.`)
	const proposed = await draftWhileRunning(dock, budgetPrompt, 'review', 'awaiting_approval')
	assert.equal(proposed.result.pending.tool, 'create_task')
	await expect(dock.locator('.ar-paused')).toContainText(mobile ? '新建任务' : 'Create task')
	await button(dock, '查看变更', 'Review changes').click()
	await expect(review.locator('code').filter({ hasText: /^create_task$/ })).toBeVisible()
	await expect(button(review, '拒绝', 'Reject')).toBeEnabled()
	await expect(button(review, '批准执行', 'Approve')).toBeEnabled()
	await button(review, '关闭', 'Close').click()
	await button(dock, '在完整页面打开', 'Open full page').click()
	await expect(page).toHaveURL(new RegExp(`/ai\\?chat=${chat.id}`))
	await endTurn(page, proposed, budgetPrompt)

	const paused = await draftWhileRunning(page, finalDraft, 'budget', 'paused')
	assert.equal(paused.result.budget.rounds, 2)
	assert.equal(paused.result.budget.round_limit, 2)
	assert.ok(paused.result.actions.some(({ tool, success }) => tool === 'get_project' && success))
	await page.goBack()
	await expect(page).toHaveURL(base + boardRoute)
	await launcher.click()
	await expect(button(dock, '继续执行', 'Continue')).toBeEnabled()
	await endTurn(dock, paused, finalDraft)

	await button(dock, '发送', 'Send').click()
	await expect(dock.getByText('The new turn completed.', { exact: true })).toBeVisible()
	await expect.poll(async () => (await last()).status).toBe('completed')
	const conversation = await record()
	assert.deepEqual(
		conversation.turns.map(({ status }) => status),
		['stopped', 'stopped', 'completed'],
	)
	assert.deepEqual(
		conversation.turns.slice(0, 2).map(({ id }) => id),
		[proposed.id, paused.id],
	)
	assert.equal(conversation.turns.at(-1).prompt, finalDraft)
	assert.deepEqual(mutations, ['/messages', '/stop', '/messages', '/stop', '/messages'])
	assert.deepEqual(await tasks(), baseline)
	assert.deepEqual(issues, [])
	console.log(
		'PASS ended approval and budget pauses, retained drafts across full and floating pages, then sent a new turn',
		engine,
		viewport.width,
		language,
	)
} catch (error) {
	await page.screenshot({ path: join(evidence, 'pause-stop-failure.png') }).catch(() => {})
	throw error
} finally {
	await context.close()
	await outsider.close()
	await browser.close()
}
