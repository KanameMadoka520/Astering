import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { chromium, firefox, webkit, expect as baseExpect, request as apiRequest } from '@playwright/test'

const { origin, login, archive, receipt, phase, width, evidence } = JSON.parse(readFileSync(0, 'utf8'))
assert.ok(['export', 'import', 'restart', 'reopen'].includes(phase))
assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
const engine = process.env.ENGINE
assert.ok(['chromium', 'firefox', 'webkit'].includes(engine))
const expect = baseExpect.configure({ timeout: 15000 })
const PROJECT = 'Portable survey project'
const VIEW = 'Survey handoff board'
const NAME = 'survey-photo.png'
const BODY = 'Field observations survived the trial move.'
const CARDS = {
	'Needs review': ['Review B', 'Review A'],
	'Waiting on response': [],
	'Ready to file': ['Filed photo'],
}
const png = readFileSync(new URL('../../frontend/tests/fixtures/image-blue.png', import.meta.url))
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const button = (root, name) => root.getByRole('button', { name, exact: true })
const layout = (project) =>
	Object.entries(project.lanes).map(([lane, { tasks }]) => [
		lane,
		tasks.map(({ title, position }) => ({ title, position })),
	])

async function site(api) {
	const signIn = await api.post('/api/v2/login', { data: login, maxRedirects: 0 })
	assert.equal(signIn.status(), 200, 'Fixture API login')
	const { token } = await signIn.json()
	assert.ok(token)
	const send = async (method, path, options = {}) => {
		assert.match(path, /^\/[a-z][^?#]*$/)
		const headers = { Authorization: `Bearer ${token}` }
		if (method === 'PATCH') headers['Content-Type'] = 'application/json-patch+json'
		const response = await api.fetch('/api/v2' + path, { method, headers, maxRedirects: 0, ...options })
		assert.ok(response.ok(), `${phase} ${method} ${path}: HTTP ${response.status()}`)
		return response
	}
	return {
		get: async (path) => (await send('GET', path)).json(),
		add: async (path, data) => (await (await send('POST', path, { data })).json()).id,
		change: (method, path, data) => send(method, path, { data }),
		attach: async (task, name, mimeType, buffer) => {
			const data = await (
				await send('POST', `/tasks/${task}/attachments`, {
					multipart: { files: { name, mimeType, buffer } },
				})
			).json()
			assert.equal(data.success?.length, 1, 'Expected one stored attachment')
			return data.success[0].id
		},
		original: async (task, attachment) =>
			(await send('GET', `/tasks/${task}/attachments/${attachment}`)).body(),
	}
}

async function seedOld(writer) {
	const project = await writer.add('/projects', { title: PROJECT })
	const projectPath = `/projects/${project}`
	const tasks = {}
	for (const title of ['Review A', 'Review B', 'Filed photo']) {
		tasks[title] = await writer.add(projectPath + '/tasks', { title })
	}
	const view = await writer.add(projectPath + '/views', {
		title: VIEW,
		view_kind: 'kanban',
		bucket_configuration_mode: 'manual',
	})
	const bucketPath = `${projectPath}/views/${view}/buckets`
	let position = 0
	for (const [lane, titles] of Object.entries(CARDS)) {
		const bucket = await writer.add(bucketPath, { title: lane })
		for (const title of titles) {
			await writer.change('PUT', `${bucketPath}/${bucket}/tasks`, { task_id: tasks[title] })
			await writer.change('PUT', `/tasks/${tasks[title]}/position`, {
				project_view_id: view,
				position: ++position * 1024,
			})
		}
	}
	const task = tasks['Filed photo']
	const attachment = await writer.attach(task, NAME, 'image/png', png)
	const description =
		`<p>${BODY} <strong>Original field notes</strong></p>` +
		`<p><img src="/api/v2/tasks/${task}/attachments/${attachment}" alt="Survey photo"></p>`
	await writer.change('PATCH', `/tasks/${task}`, [
		{ op: 'replace', path: '/description', value: description },
	])
}

async function readProject(reader) {
	const who = await reader.get('/user')
	assert.equal(who.username, login.username)
	const { items: projects } = await reader.get('/projects')
	const [project, duplicate] = projects.filter((item) => item.title === PROJECT)
	assert.ok(project && !duplicate, 'Exactly one copy of the survey project')
	const row = await reader.get(`/projects/${project.id}`)
	const view = row.views.find((item) => item.title === VIEW && item.view_kind === 'kanban')
	assert.ok(view, 'Custom kanban view exists')
	const { items } = await reader.get(`/projects/${row.id}/views/${view.id}/buckets/tasks`)
	const lanes = {}
	const cards = Object.values(CARDS).flat()
	for (const [title, expected] of Object.entries(CARDS)) {
		const [lane, duplicate] = items.filter((item) => item.title === title)
		assert.ok(lane && !duplicate, `Expected one ${title} lane`)
		const tasks = [...(lane.tasks ?? [])].sort((a, b) => a.position - b.position)
		assert.deepEqual(
			tasks.map((task) => task.title),
			expected,
			`Card order in ${title}`,
		)
		assert.ok(
			tasks.every((task) => Number.isFinite(task.position)),
			`Saved positions in ${title}`,
		)
		lanes[title] = { id: lane.id, tasks: tasks.map(({ id, title, position }) => ({ id, title, position })) }
	}
	assert.deepEqual(items.flatMap((lane) => (lane.tasks ?? []).map((task) => task.title)).sort(), cards.sort())
	const task = lanes['Ready to file'].tasks[0].id
	const stored = await reader.get(`/tasks/${task}`)
	const [file] = stored.attachments
	assert.equal(stored.attachments.length, 1)
	assert.equal(file.file.name, NAME)
	assert.ok(
		stored.description.includes(BODY) && stored.description.includes('<strong>Original field notes</strong>'),
	)
	assert.deepEqual(
		[...stored.description.matchAll(/<img\b[^>]*?\ssrc="([^"]*)"/g)].map(([, src]) => src),
		[`/api/v2/tasks/${task}/attachments/${file.id}`],
		'Body image refers to its own attachment',
	)
	const original = await reader.original(task, file.id)
	assert.deepEqual(original, png, 'Original attachment bytes')
	return {
		user: who.username,
		project: row.id,
		view: view.id,
		columns: items.map(({ title }) => title),
		lanes,
		task,
		description: stored.description,
		attachment: file.id,
		originalSha: hash(original),
	}
}

async function signIn(page, path) {
	await page.goto(origin + path)
	const username = page.locator('input[autocomplete=username]:visible')
	await username.fill(login.username)
	await page.locator('#password').fill(login.password)
	await page.locator('button[type=submit]').click()
	await username.waitFor({ state: 'hidden' })
	if (new URL(page.url()).pathname !== path) await page.goto(origin + path)
}

async function exportInBrowser(page, before) {
	await signIn(page, '/user/settings/data-export')
	const password = page.locator('.integral input[type=password]')
	await password.fill(login.password)
	const [requested] = await Promise.all([
		page.waitForResponse(
			(response) =>
				response.request().method() === 'POST' &&
				new URL(response.url()).pathname === '/api/v2/user/export/request',
		),
		button(page, '申请导出').click(),
	])
	assert.equal(requested.status(), 200)
	await expect(page.getByText('新数据包已准备好。', { exact: true })).toBeVisible({ timeout: 45000 })
	const stream = page.locator('.integral input[type=checkbox]')
	if (await stream.count()) await stream.uncheck()
	await password.fill(login.password)
	const [download] = await Promise.all([page.waitForEvent('download'), button(page, '下载 ZIP').click()])
	assert.match(download.suggestedFilename(), /\.zip$/i)
	await download.saveAs(archive)
	assert.equal(await download.failure(), null)
	assert.equal(readFileSync(archive).subarray(0, 2).toString(), 'PK')
	await expect(password).toHaveValue('')
	writeFileSync(receipt, JSON.stringify(before), { mode: 0o600, flag: 'wx' })
	console.log('PASS previous package browser requested and downloaded the personal ZIP')
}

async function importInBrowser(page) {
	await signIn(page, '/user/settings/migrate')
	const source = page.getByRole('link', { name: /Astering \/ Vikunja/ })
	await source.click()
	const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, '选择文件').click()])
	await chooser.setFiles(archive)
	await button(page, '核对导入').click()
	const [submitted] = await Promise.all([
		page.waitForResponse(
			(response) =>
				response.request().method() === 'POST' &&
				new URL(response.url()).pathname === '/api/v2/migration/vikunja-file/migrate',
		),
		button(page.getByRole('dialog'), '开始导入').click(),
	])
	assert.ok(submitted.ok(), `Browser import HTTP ${submitted.status()}`)
	await expect(page.getByText('导入已完成', { exact: true })).toBeVisible({ timeout: 45000 })
	await expect(page.getByRole('button', { name: '查看项目' })).toBeVisible()
	await page.screenshot({ path: evidence + '/import.png', animations: 'disabled' })
	await button(page, '查看项目').click()
	await page.waitForURL((url) => url.pathname === '/projects')
}

async function verifyBoard(page, imported) {
	await page.goto(`${origin}/projects/${imported.project}/${imported.view}`)
	for (const { id, tasks } of Object.values(imported.lanes)) {
		const station = page.locator(`[data-station="${id}"]`)
		if (width < 500) {
			// A narrow board only renders cards in the active range.
			await station.tap()
			await expect(station).toHaveAttribute('aria-current', 'true')
		}
		const lane = page.locator(`[data-board] [data-lane="${id}"]`)
		await expect(lane).toHaveCount(1)
		const cards = lane.locator('[data-open]')
		await expect
			.poll(() => cards.evaluateAll((elements) => elements.map((node) => +node.dataset.open)))
			.toEqual(tasks.map((task) => task.id))
	}
	await page.locator(`[data-board] [data-open="${imported.task}"]`).click()
	const detail = page.locator('dialog.detail[open]')
	await expect(detail.locator('.description .task-body')).toContainText(BODY)
	await expect(detail.locator('.description .task-body strong')).toHaveText('Original field notes')
	await detail.locator('.description .task-image').scrollIntoViewIfNeeded()
	const image = detail.locator('.description').getByRole('img', { name: 'Survey photo' })
	await expect.poll(() => image.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0)
	await expect(detail.locator('.files').getByText(NAME, { exact: true })).toBeVisible()
	await expect
		.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
		.toBe(true)
	const name = phase === 'import' ? 'restored' : phase
	await page.screenshot({ path: evidence + '/' + name + '.png', animations: 'disabled' })
}

async function checkLocal(client, { sentinel, dummy, localFile }) {
	assert.equal((await client.get('/projects/' + sentinel)).title, 'Destination only')
	const localTask = await client.get('/tasks/' + dummy)
	assert.equal(localTask.title, 'Destination file')
	assert.equal(localTask.project_id, sentinel)
	assert.deepEqual(await client.original(dummy, localFile), Buffer.from('destination only'))
}

const api = await apiRequest.newContext({ baseURL: origin, extraHTTPHeaders: { Origin: origin } })
try {
	const client = await site(api)
	const browser = await { chromium, firefox, webkit }[engine].launch({
		executablePath: process.env.BROWSER_PATH,
	})
	try {
		const context = await browser.newContext({
			locale: 'zh-CN',
			serviceWorkers: 'block',
			acceptDownloads: true,
			viewport: { width, height: width < 500 ? 844 : 900 },
			hasTouch: width < 500,
		})
		const unexpected = []
		await context.route('**/*', (route) => {
			const url = new URL(route.request().url())
			if (url.origin === origin || ['blob:', 'data:'].includes(url.protocol)) return route.continue()
			unexpected.push('outbound browser HTTP request')
			return route.abort()
		})
		await context.routeWebSocket(
			(url) => url.host !== new URL(origin).host,
			(ws) => {
				unexpected.push('outbound browser WebSocket')
				ws.close()
			},
		)
		const page = await context.newPage()
		page.setDefaultTimeout(15000)
		page.on('pageerror', (error) => unexpected.push(error.name))
		if (phase === 'export') {
			await seedOld(client)
			await exportInBrowser(page, await readProject(client))
		} else if (phase === 'restart' || phase === 'reopen') {
			const source = phase === 'reopen'
			const snapshot = source
				? { project: JSON.parse(readFileSync(receipt, 'utf8')) }
				: JSON.parse(readFileSync(receipt + '.imported', 'utf8'))
			assert.deepEqual(await readProject(client), snapshot.project)
			if (!source) await checkLocal(client, snapshot.local)
			await signIn(page, '/projects')
			await verifyBoard(page, snapshot.project)
			console.log(
				'PASS restarted',
				source ? 'previous' : 'new',
				'trial with a fresh login, layout and original PNG',
			)
		} else {
			assert.ok(!(await client.get('/projects')).items.some((item) => item.title === PROJECT))
			const sentinel = await client.add('/projects', { title: 'Destination only' })
			for (const title of Object.values(CARDS).flat()) {
				await client.add(`/projects/${sentinel}/tasks`, { title: `Local ${title}` })
			}
			const dummy = await client.add(`/projects/${sentinel}/tasks`, { title: 'Destination file' })
			const localBytes = Buffer.from('destination only')
			const localFile = await client.attach(dummy, 'destination.txt', 'text/plain', localBytes)
			await importInBrowser(page)
			const imported = await readProject(client)
			const old = JSON.parse(readFileSync(receipt, 'utf8'))
			for (const field of ['user', 'project', 'task', 'attachment'])
				assert.notEqual(imported[field], old[field], field)
			assert.equal(imported.originalSha, old.originalSha)
			assert.deepEqual(imported.columns, old.columns, 'Saved order including empty lanes')
			assert.deepEqual(layout(imported), layout(old), 'Imported lane assignments and numeric positions')
			const local = { sentinel, dummy, localFile }
			await checkLocal(client, local)
			await verifyBoard(page, imported)
			writeFileSync(receipt + '.imported', JSON.stringify({ project: imported, local }), {
				mode: 0o600,
				flag: 'wx',
			})
			console.log(
				'PASS new package imported via browser, rendered copied content and verified matching original PNG',
			)
		}
		assert.deepEqual(unexpected, [])
		await context.close()
	} finally {
		await browser.close()
	}
} finally {
	await api.dispose()
}
