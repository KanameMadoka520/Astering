import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import type {Page} from '@playwright/test'
import {test, expect} from '../../support/fixtures'
import {updateUserSettings} from '../../support/updateUserSettings'
import {ProjectFactory} from '../../factories/project'
import {ProjectViewFactory} from '../../factories/project_view'
import {BucketFactory} from '../../factories/bucket'
import {TaskFactory} from '../../factories/task'

const input = '[data-navigation-input]'
const panel = '[data-navigation-panel]'
const settings = '[data-navigation-options] > summary'
const shortcuts = '[data-navigation-aliases] > summary'
const phrase = '[data-voice-alias-input]'
const item = '[data-voice-alias-item]'
const save = '[data-voice-alias-save]'
const receipt = '[data-navigation-receipt]'

async function open(page: Page) {
	await page.locator('[data-navigation-trigger]:visible').first().click()
	await expect(page.locator(input)).toBeVisible()
}

async function setup(page: Page) {
	await open(page)
	await page.locator(settings).click()
	await page.locator(shortcuts).click()
	await expect(page.locator(phrase)).toBeVisible()
}

async function send(page: Page, command: string) {
	await page.locator(input).fill(command)
	await page.locator(input).press('Enter')
}

async function board() {
	await ProjectFactory.create(1, {id: 6, title: '星海'})
	await ProjectViewFactory.create(1, {
		id: 35,
		project_id: 6,
		title: 'Team board',
		view_kind: 3,
		bucket_configuration_mode: 1,
	})
	await BucketFactory.create(1, {id: 1, title: 'Next class', project_view_id: 35, position: 100})
}

async function capture(page: Page, name: string) {
	if (process.env.ASTERING_NAV_LAB) await page.screenshot({
		path: join(process.env.ASTERING_NAV_LAB, name + '.png'),
		animations: 'disabled',
	})
}

for (const width of [320, 390, 1360]) {
	test('personal shortcut resolves locally after a reload at ' + width, async ({
		authenticatedPage: page, apiContext, userToken,
	}) => {
		await updateUserSettings(apiContext, userToken, {language: width === 320 ? 'en' : 'zh-CN'})
		await page.setViewportSize({width, height: width === 320 ? 670 : 840})
		await board()
		const remote: string[] = []
		page.on('request', request => {
			if (request.url().endsWith('/navigation/intent')) remote.push(request.method())
		})
		await page.goto('/projects/6/35')
		await expect(page.locator('.kanban')).toBeVisible()
		await setup(page)
		await expect(page.locator('[data-voice-alias-target]')).toHaveValue('current')
		await page.locator(phrase).fill('停止')
		await expect(page.locator(save)).toBeDisabled()
		const alias = '早自习' + width
		await page.locator(phrase).fill(alias)
		await page.locator(save).click()
		const row = page.locator(item).filter({hasText: alias})
		await expect(row).toContainText('#6')
		await page.locator(phrase).fill(alias + ' ')
		await expect(page.locator(save)).toBeDisabled()
		await row.locator('[data-voice-alias-edit]').click()
		await page.locator(phrase).fill('开班' + width)
		await page.locator(save).click()
		const updated = page.locator(item).filter({hasText: '开班' + width})
		await expect(updated).toBeVisible()
		await updated.scrollIntoViewIfNeeded()
		await expect(updated.locator('svg')).toHaveCount(2)
		expect(await page.locator(panel).evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThan(3)
		await capture(page, 'shortcuts-' + width)
		await page.goto('/')
		await open(page)
		await send(page, '打开开班' + width)
		await expect(page).toHaveURL(/\/projects\/6\/35$/)
		await expect(page.locator(panel)).toHaveCount(0)
		expect(remote).toEqual([])
		await setup(page)
		await updated.locator('[data-voice-alias-remove]').click()
		await expect(updated).toBeVisible()
		await updated.locator('[data-voice-alias-remove]').click()
		await expect(updated).toHaveCount(0)
	})
}

test('a correction discards the first noun and a public homophone waits for a decision', async ({authenticatedPage: page}) => {
	await board()
	const calls: string[] = []
	await page.route('**/api/v2/ai/navigation/intent', route => {
		calls.push(route.request().url())
		return route.fulfill({json: {intent: {page: 'calendar'}}})
	})
	await page.goto('/')
	await open(page)
	await send(page, '打开日历不是王盘')
	await expect(page.locator('.nav-problem')).toContainText('correction')
	await expect(page).toHaveURL(url => url.pathname === '/')
	await send(page, '打开王盘')
	await expect(page.locator('[data-navigation-choice]')).toHaveCount(1)
	await expect(page).toHaveURL(url => url.pathname === '/')
	await send(page, '就是这个')
	await expect(page).toHaveURL(url => url.pathname === '/drive')
	expect(calls).toHaveLength(0)
})

test('two editors cannot remove or overwrite another device’s shortcut', async ({
	authenticatedPage: page, userToken, apiContext,
}) => {
	const url = '/api/v2/ai/navigation/aliases'
	const headers = {Authorization: 'Bearer ' + userToken}
	await page.goto('/')
	await setup(page)
	await page.locator(phrase).fill('青石小路')
	const initial = await (await apiContext.get(url, {headers})).json()
	const remote = {revision: initial.revision, aliases: [...initial.aliases, {phrase: '周末班级', page: 'calendar'}]}
	expect((await apiContext.post(url, {headers, data: remote})).ok()).toBe(true)
	try {
		const conflict = page.waitForResponse(r => r.url().endsWith(url) && r.request().method() === 'POST')
		await page.locator(save).click()
		expect((await conflict).status()).toBe(409)
		await expect(page.locator(item).filter({hasText: '周末班级'})).toBeVisible()
		await expect(page.locator(phrase)).toHaveValue('青石小路')
		await expect(page.locator('[data-navigation-aliases] .feedback')).toContainText('another session')
	} finally {
		const latest = await (await apiContext.get(url, {headers})).json()
		const data = {revision: latest.revision, aliases: initial.aliases}
		expect((await apiContext.post(url, {headers, data})).ok()).toBe(true)
	}
})

test('repair a spoken project and task without ever broadening the task search', async ({authenticatedPage: page}) => {
	await board()
	await ProjectFactory.create(1, {id: 7, title: '外勤'}, false)
	await TaskFactory.create(1, {id: 31, title: '课前准备', project_id: 7})
	await TaskFactory.create(1, {id: 32, title: '课前准备', project_id: 6}, false)
	const calls: unknown[] = []
	await page.route('**/api/v2/ai/navigation', route => route.fulfill({json: {assistant: true}}))
	await page.route('**/api/v2/ai/navigation/intent', route => {
		calls.push(route.request().postDataJSON())
		return route.fulfill({json: {intent: {page: 'task', subject: '课前准备', in_project: '星海'}}})
	})
	await page.goto('/')
	await open(page)
	await page.locator(settings).click()
	await page.locator('[data-navigation-assistant]').check()
	await page.locator('[data-navigation-done]').click()
	await send(page, '打开星骸的看板')
	await expect(page.locator('[data-navigation-choice]')).toContainText('星海')
	await expect(page).toHaveURL(url => url.pathname === '/')
	await send(page, '是的')
	await expect(page).toHaveURL(/\/projects\/6\/35$/)
	await open(page)
	await send(page, '打开星海项目里的任务讲课计划')
	await expect(page.locator('.nav-prompt')).toContainText('No matching')
	await send(page, '课前准备')
	await expect(page).toHaveURL(/\/tasks\/32$/)
	expect(calls).toHaveLength(0)
	await page.goto('/')
	await open(page)
	await send(page, '我记得有个课前准备，跟星海有关')
	await expect(page).toHaveURL(/\/tasks\/32$/)
	expect(calls).toHaveLength(1)
})

test('calendar surface uses only a whitelisted model interaction, without exposing project data', async ({
	authenticatedPage: page,
}) => {
	await board()
	const calls: unknown[] = []
	await page.route('**/api/v2/ai/navigation', route => route.fulfill({json: {assistant: true}}))
	await page.route('**/api/v2/ai/navigation/intent', route => {
		calls.push(route.request().postDataJSON())
		return route.fulfill({json: {intent: calls.length === 1
			? {page: 'board', control: 'lastColumn'}
			: {page: 'calendar', control: 'nextWeek'}}})
	})
	await page.goto('/calendar?project=6&date=2026-03-05&view=day')
	await expect(page.locator('.calendar-time-scroll')).toBeVisible()
	await open(page)
	await page.locator(settings).click()
	await page.locator('[data-navigation-assistant]').check()
	await page.locator('[data-navigation-done]').click()
	const command = 'How about the same spot one week later?'
	await send(page, command)
	await expect(page.locator('.nav-problem')).toContainText('not sure')
	await expect(page).toHaveURL(/2026-03-05/)
	await send(page, command)
	await expect(page).toHaveURL(url => url.searchParams.get('date') === '2026-03-12' && url.searchParams.get('project') === '6')
	expect(calls).toEqual([1, 2].map(() => ({method: 'assistant', text: command, surface: 'calendar'})))
})

test('Drive voice views work during a continuous session and allow manual exit', async ({authenticatedPage: page}) => {
	await page.goto('/')
	await open(page)
	await page.locator('[data-navigation-mode="continuous"]').click()
	await send(page, '打开网盘回收站')
	await expect(page.locator('.drive-trash-toggle')).toHaveClass(/is-active/)
	await expect(page.locator(receipt)).toContainText('Drive trash')
	await send(page, '网盘里的置顶文件')
	await expect(page.locator('.drive-toggle-input')).toBeChecked()
	await expect(page.locator('.drive-trash-toggle')).not.toHaveClass(/is-active/)
	await page.keyboard.press('Escape')
	await page.locator('.drive-toggle-input').uncheck({force: true})
	await expect(page).toHaveURL(url => !url.searchParams.has('show'))
})

test('diagnostics give timings and safe outcomes, never raw speech, titles, URLs or IDs', async ({
	authenticatedPage: page, apiContext, userToken,
}) => {
	await page.setViewportSize({width: 390, height: 844})
	await updateUserSettings(apiContext, userToken, {language: 'zh-CN'})
	await page.addInitScript(() => {
		Object.defineProperty(navigator, 'clipboard', {
			configurable: true,
			value: {writeText: async (value: string) => { document.documentElement.dataset.report = value }},
		})
	})
	await page.route('**/api/v2/ai/navigation', route => route.fulfill({json: {assistant: true}}))
	await page.route('**/api/v2/ai/navigation/intent', route => route.fulfill({json: {
		intent: {page: 'unknown'}, reason: 'ungrounded', serverError: 'private-error',
	}}))
	await page.goto('/')
	await open(page)
	await page.locator(settings).click()
	await page.locator('[data-navigation-assistant]').check()
	await page.locator('[data-navigation-done]').click()
	await send(page, '打开网盘')
	await expect(page).toHaveURL(url => url.pathname === '/drive')
	await open(page)
	await send(page, '我记得有个 private-rare-phrase')
	await expect(page.locator('.nav-problem')).toBeVisible()
	await page.locator(settings).click()
	const diagnostics = page.locator('[data-navigation-diagnostics]')
	await diagnostics.locator('summary').click()
	await expect(diagnostics.locator('[data-navigation-trace]')).toHaveCount(2)
	await expect(diagnostics).toContainText('名称与原话不符')
	await expect(diagnostics).toContainText('阿罗娜理解')
	await diagnostics.locator('[data-navigation-trace-copy]').click()
	await capture(page, 'diagnostics-390')
	const data = await page.locator('html').getAttribute('data-report')
	expect(data).not.toMatch(/private|打开|drive|我记得|https:|\/api\/|user_id|subject|text|title|connection|project|token/iu)
	const result = JSON.parse(data || '{}')
	expect(result.attempts[0]).toMatchObject({
		source: 'typed', path: 'assistant', reason: 'ungrounded', intentMs: expect.any(Number), outcome: 'ambiguous',
	})
	expect(result.attempts[1]).toMatchObject({outcome: 'done', responseMs: expect.any(Number), routeMs: expect.any(Number)})
	await diagnostics.locator('[data-navigation-trace-clear]').click()
	await expect(diagnostics.locator('[data-navigation-trace]')).toHaveCount(0)
	await page.keyboard.press('Escape')
	await open(page)
	await send(page, '打开网盘')
	await expect(page.locator(panel)).toHaveCount(0)
	await page.reload()
	await open(page)
	await page.locator(settings).click()
	await diagnostics.locator('summary').click()
	await expect(diagnostics.locator('[data-navigation-trace]')).toHaveCount(0)
})

test('finds notes by account date and recovers spoken choices without leaving the filtered results', async ({
	authenticatedPage: page, apiContext, userToken,
}) => {
	await updateUserSettings(apiContext, userToken, {timezone: 'UTC'})
	const headers = {Authorization: 'Bearer ' + userToken}
	const today = new Date().toISOString().slice(0, 10)
	const subjects = ['Blue classroom', 'Green classroom']
	for (const title of subjects) {
		const response = await apiContext.post('/api/v2/notes', {headers, data: {title, content: 'Notes'}})
		expect(response.ok()).toBe(true)
	}
	await page.goto('/')
	await open(page)
	const list = page.waitForRequest(request => {
		const url = new URL(request.url())
		return url.pathname.endsWith('/api/v2/notes/lookup') && request.method() === 'POST'
	})
	await send(page, '打开我今天写的笔记')
	expect(new URL((await list).url()).search).toEqual('')
	const choices = page.locator('[data-navigation-choice]')
	await expect(choices).toHaveCount(2)
	await expect(choices.first().locator('small')).toContainText(today)
	const second = (await choices.nth(1).locator('strong').innerText()).trim()
	expect(subjects).toContain(second)
	await send(page, '不是第一个，是第二个')
	await expect(page.locator('.note-row.is-selected')).toContainText(second)
	await open(page)
	await send(page, '今天的笔记')
	await expect(choices).toHaveCount(2)
	await send(page, 'Green classroom')
	await expect(page.locator('.note-row.is-selected')).toContainText('Green classroom')
	await open(page)
	await send(page, '昨天录的笔记')
	await expect(page.locator('.nav-prompt')).toContainText('No matching')
	await expect(choices).toHaveCount(0)
	await expect(page.locator('.note-row.is-selected')).toContainText('Green classroom')
})

test('voice requests for writes can only open a draft by click and preserve unsent input', async ({
	authenticatedPage: page, apiContext, userToken,
}) => {
	await page.setViewportSize({width: 390, height: 844})
	await updateUserSettings(apiContext, userToken, {language: 'zh-CN'})
	const words = '帮我创建任务，明天带蓝色讲义'
	const composer = page.locator('[data-tour="ai-prompt"]:visible').first()
	const draft = page.locator('[data-navigation-draft]')
	const calls: string[] = []
	await page.route('**/api/v2/ai/navigation', route => route.fulfill({json: {assistant: true}}))
	page.on('request', request => {
		if (request.method() !== 'GET' && request.postData()?.includes('蓝色讲义')) calls.push(request.method())
	})
	await page.goto('/ai')
	await composer.fill('已有的草稿')
	await page.goto('/')
	await open(page)
	await send(page, '创建一个任务，密码是例子')
	await expect(page.locator('.nav-problem')).toBeVisible()
	await expect(draft).toHaveCount(0)
	await send(page, words)
	await expect(draft).toBeVisible()
	await expect(page).toHaveURL(url => url.pathname === '/')
	await capture(page, 'draft-390')
	await draft.click()
	await expect(page.locator(panel)).toHaveCount(0)
	await expect(composer).toHaveValue('已有的草稿\n\n' + words)
	expect(decodeURIComponent(page.url())).not.toContain('蓝色讲义')
	await open(page)
	const follow = '把任务改到下个星期一'
	await send(page, follow)
	await draft.click()
	await expect(composer).toHaveValue(['已有的草稿', words, follow].join('\n\n'))
	await page.reload()
	await expect(composer).toHaveValue(['已有的草稿', words, follow].join('\n\n'))
	expect(calls).toEqual([])
})


test('a project and column are one destination even when starting on another mobile board', async ({authenticatedPage: page}) => {
	await page.setViewportSize({width: 390, height: 844})
	await board()
	await ProjectFactory.create(1, {id: 7, title: '星港'}, false)
	await ProjectViewFactory.create(1, {
		id: 36,
		project_id: 7,
		title: 'Harbor board',
		view_kind: 3,
		bucket_configuration_mode: 1,
	}, false)
	await BucketFactory.create(1, {id: 2, title: '第一步', project_view_id: 36, position: 100}, false)
	await BucketFactory.create(1, {id: 3, title: '进行中', project_view_id: 36, position: 200}, false)
	await page.goto('/projects/6/35')
	await expect(page.locator('.kanban')).toBeVisible()
	await open(page)
	await send(page, '打开星港项目看板的进行中那一列')
	await expect(page).toHaveURL(/\/projects\/7\/36$/)
	await expect(page.locator(panel)).toHaveCount(0, {timeout: 7500})
	await expect(page.locator('[data-bucket-id="3"].bucket')).toBeInViewport({ratio: 0.4})
})

test('an original transcript opens after the spoken note choice, without starting recording', async ({
	authenticatedPage: page, apiContext, userToken,
}) => {
	await page.setViewportSize({width: 390, height: 844})
	await updateUserSettings(apiContext, userToken, {timezone: 'UTC'})
	const headers = {Authorization: 'Bearer ' + userToken}
	for (const title of ['Chemistry lab', 'Reading group']) {
		const response = await apiContext.post('/api/v2/notes', {headers, data: {title, content: 'Notes'}})
		expect(response.ok()).toBe(true)
	}
	let speech = 0
	page.on('request', request => {
		if (request.url().includes('/speech/')) speech++
	})
	await page.goto('/')
	await open(page)
	await send(page, '打开今天写的笔记的原始转录')
	await expect(page.locator('[data-navigation-choice]')).toHaveCount(2)
	await send(page, '第二个')
	await expect(page.locator(panel)).toHaveCount(0)
	await expect(page.locator('.notes-workspace__transcript')).toBeVisible()
	await expect(page.locator('.notes-workspace__article')).toBeHidden()
	await open(page)
	await send(page, '打开笔记《Chemistry lab》的正文')
	await expect(page.locator(panel)).toHaveCount(0)
	await expect(page.locator('.notes-workspace__article')).toBeVisible()
	expect(speech).toEqual(0)
})


test('voice locates a matching passage by local time and remembers the latest actual recording, not upload order', async ({
	authenticatedPage: page, apiContext, userToken,
}) => {
	await page.setViewportSize({width: 390, height: 844})
	await updateUserSettings(apiContext, userToken, {timezone: 'UTC'})
	const headers = {Authorization: 'Bearer ' + userToken}
	const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10)
	const create = async (title: string) => {
		const note = await apiContext.post('/api/v2/notes', {headers, data: {title}})
		expect(note.ok()).toBe(true)
		return (await note.json()).id
	}
	const segment = async (id: number, hour: string, text: string) => {
		const saved = await apiContext.post('/api/v2/notes/' + id + '/segments/import', {
			headers, data: {
				client_id: randomUUID(), text, start_ms: 0, end_ms: 900, recording_offset_ms: 0,
				recording_id: randomUUID(), recording_started_at: yesterday + 'T' + hour + ':15:00Z', timezone: 'UTC',
			},
		})
		expect(saved.ok()).toBe(true)
	}
	const classId = await create('Workshop')
	const other = await create('Team meeting')
	await segment(classId, '09', '基础力学第一讲')
	await segment(classId, '14', '新内容')
	await segment(classId, '15', '基础力学第二讲')
	await segment(other, '20', '年度考核')
	await segment(classId, '10', '晚到的分句')
	const urls: string[] = []
	page.on('request', request => urls.push(request.url()))
	await page.goto('/')
	await open(page)
	await send(page, '昨天下午我说到基础力学的那段录音')
	const highlight = page.locator('[data-transcript-match]')
	await expect(highlight).toContainText('基础力学第二讲')
	await expect(highlight).toBeInViewport({ratio: 0.95})
	// A browser can report the row as visible even behind the arrival
	// toast. Check hit-testing at the actual spoken text, not just its box.
	await expect.poll(() => highlight.locator('p').evaluate(p => {
		const r = p.getBoundingClientRect()
		return document.elementFromPoint(r.left + 18, r.top + r.height / 2) === p
	})).toBe(true)
	await capture(page, 'matched-390')
	await expect(page.locator('[data-navigation-panel]')).toHaveCount(0)
	await expect(page.locator('.note-transcript input:checked')).toHaveCount(0)
	await expect(page.locator('.notes-workspace__article')).toBeHidden()
	await page.locator('.note-transcripts__browsing button').last().click()
	await expect(highlight).toHaveCount(0)
	await expect(page.locator('.note-transcript').first()).toContainText('基础力学第一讲')
	await open(page)
	await send(page, '上一次录音的内容在哪')
	await expect(highlight).toContainText('年度考核')
	await expect(page.locator('.note-row.is-selected')).toContainText('Team meeting')
	expect(urls.some(url => url.includes(encodeURIComponent('基础力学')) || url.includes('基础力学'))).toBe(false)
	expect(urls.some(url => url.includes('/speech/') || url.includes('navigation/intent'))).toBe(false)
})


test('a chat draft can include only the visible note link after a separate choice', async ({
	authenticatedPage: page, apiContext, userToken,
}) => {
	await page.setViewportSize({width: 320, height: 730})
	const headers = {Authorization: 'Bearer ' + userToken}
	const response = await apiContext.post('/api/v2/notes', {
		headers, data: {title: 'Private title', content: 'Do not copy this body'},
	})
	expect(response.ok()).toBe(true)
	const {id} = await response.json()
	const calls: string[] = []
	await page.route('**/api/v2/ai/navigation', route => route.fulfill({json: {assistant: true}}))
	page.on('request', request => {
		const url = new URL(request.url())
		if (request.method() !== 'GET' && url.pathname.includes('/api/v2/ai/')) calls.push(url.pathname)
	})
	const words = '帮我整理这篇笔记'
	const composer = page.locator('[data-tour="ai-prompt"]:visible').first()
	await page.goto('/notes/' + id + '?q=private')
	await expect(page.locator('.note-editor__body')).toHaveValue('Do not copy this body')
	await open(page)
	await send(page, words)
	const link = page.locator('[data-navigation-draft-link]')
	await expect(link).toContainText('Note #' + id)
	await expect(link).toBeInViewport()
	const plain = page.locator('[data-navigation-draft]')
	await expect(plain).toBeInViewport()
	// Wait for the opening scale transition and check that the hit target is unobstructed.
	await link.click({trial: true})
	const [linkBox, plainBox] = await Promise.all([link, plain].map(button => button.evaluate(el => {
		const box = el.getBoundingClientRect()
		return {x: el.querySelector('span')!.getBoundingClientRect().left, height: box.height}
	})))
	expect(Math.abs(linkBox.x - plainBox.x)).toBeLessThan(1)
	expect(Math.min(linkBox.height, plainBox.height)).toBeGreaterThanOrEqual(44)
	await capture(page, 'reference-320')
	await link.click()
	await expect(composer).toHaveValue(words + '\n\n[Note #' + id + '](/notes/' + id + ')')
	expect(page.url()).not.toContain('private')
	expect(calls).toEqual([])
})
