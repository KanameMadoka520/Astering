import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import type {Page} from '@playwright/test'
import {test, expect} from '../../support/fixtures'
import {updateUserSettings} from '../../support/updateUserSettings'
import {ProjectFactory} from '../../factories/project'
import {ProjectViewFactory} from '../../factories/project_view'
import {BucketFactory} from '../../factories/bucket'
import {TaskFactory} from '../../factories/task'
import {createCompassSpace} from '../compass/compassApi'

const panel = '[data-navigation-panel]'
const input = '[data-navigation-input]'
const record = '[data-navigation-record]'
const speech = process.env.ASTERING_NAV_SPEECH

async function screenshot(page: Page, name: string) {
	const dir = process.env.ASTERING_NAV_LAB
	if (dir) await page.screenshot({path: join(dir, name + '.png'), animations: 'disabled'})
}

async function open(page: Page) {
	await page.locator('[data-navigation-trigger]:visible').first().click()
	await expect(page.locator(input)).toBeVisible()
}

async function send(page: Page, command: string) {
	await page.locator(input).fill(command)
	await page.locator(input).press('Enter')
}

async function visit(page: Page, command: string, path: string) {
	await open(page)
	await send(page, command)
	await expect(page).toHaveURL(url => url.pathname === path)
	await expect(page.locator(panel)).toHaveCount(0)
}

async function board(name = '研究计划') {
	await ProjectFactory.create(1, {id: 6, title: name})
	await ProjectViewFactory.create(1, {
		id: 35,
		project_id: 6,
		title: 'Team board',
		view_kind: 3,
		bucket_configuration_mode: 1,
	})
	await BucketFactory.create(1, {id: 1, title: 'Next class', project_view_id: 35, position: 100})
}

for (const viewport of [
	{width: 1440, height: 900, language: 'en'},
	{width: 390, height: 844, language: 'zh-CN'},
	{width: 320, height: 650, language: 'en'},
]) {
	test('spoken destinations and layout at ' + viewport.width, async ({authenticatedPage: page, apiContext, userToken}) => {
		test.setTimeout(80000)
		const zh = viewport.language === 'zh-CN'
		await updateUserSettings(apiContext, userToken, {language: viewport.language, timezone: 'Asia/Shanghai'})
		await page.setViewportSize(viewport)
		await board()
		const space = await createCompassSpace(apiContext, userToken, {title: 'My Compass'})
		await page.goto('/')
		if (viewport.width < 1024) await expect(page.locator('[data-navigation-trigger="home"]')).toBeVisible()
		await screenshot(page, 'home-' + viewport.width)
		const navigation = await page.evaluate(() => performance.timeOrigin)
		await open(page)
		await expect(page.locator('#nav-title')).toHaveText(zh ? '语音控制' : 'Voice control')
		await expect(page.locator('[data-navigation-example]')).toHaveCount(4)
		await screenshot(page, 'panel-' + viewport.width)
		await expect(page.locator(panel)).toBeInViewport()
		for (const icon of ['clock', 'sliders', 'star', 'calendar']) {
			await page.locator('[data-navigation-swap]').click()
			await expect(page.locator('[data-navigation-example="' + icon + '"]')).toBeVisible()
			await expect(page.locator('[data-navigation-example] svg')).toHaveCount(4)
		}
		expect(await page.locator('.nav-window').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThan(2)
		expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThan(2)
		await page.locator('[data-navigation-options] > summary').click()
		await screenshot(page, 'options-' + viewport.width)
		await page.keyboard.press('Escape')
		await expect(page.locator(panel)).toHaveCount(0)
		await visit(page, '打开研究计划的看板', '/projects/6/35')
		await expect(page.locator('.kanban')).toBeVisible()
		await expect(page.locator('.bucket-header').first()).toContainText('Next class')
		await visit(page, zh ? '二〇二七年一月三日的日历' : 'Calendar for 2027-01-03', '/calendar')
		await expect(page).toHaveURL(url => url.searchParams.get('view') === 'day' && url.searchParams.get('date') === '2027-01-03')
		await visit(page, '2027年1月3日晚上九点半', '/calendar')
		const focusTime = page.locator('.calendar-focus-time')
		const viewportTop = () => page.locator('.calendar-time-scroll').evaluate(el => el.scrollTop)
		await expect(focusTime).toHaveText('21:30')
		await expect(focusTime).toBeInViewport()
		const evening = await viewportTop()
		await screenshot(page, 'evening-' + viewport.width)
		await visit(page, 'Calendar 2027-01-03 06:30', '/calendar')
		await expect(focusTime).toHaveText('06:30')
		await expect(focusTime).toBeInViewport()
		await expect.poll(viewportTop).toBeLessThan(evening)
		await visit(page, '2027年1月4日下午三点一刻', '/calendar')
		await expect(focusTime).toHaveText('15:15')
		await expect(focusTime).toBeInViewport()
		await open(page)
		await send(page, '回到顶部')
		await expect.poll(viewportTop).toBe(0)
		await open(page)
		await send(page, '往下翻一屏')
		await expect.poll(viewportTop).toBeGreaterThan(0)
		await expect(page).toHaveURL(url => url.searchParams.get('at') === '15:15')
		await visit(page, zh ? '星图里的原则' : 'show my principles', '/compass/spaces/' + space.id)
		await expect(page).toHaveURL(url => url.searchParams.get('kind') === 'principle' && url.hash === '#compass-library')
		await expect(page.locator('#compass-library-title')).toBeVisible()
		await visit(page, '打开星图里的行动纲领', '/compass/spaces/' + space.id)
		await expect(page).toHaveURL(url => url.searchParams.get('kind') === 'action')
		await visit(page, '打开语音识别设置', '/user/settings/ai')
		await expect(page).toHaveURL(url => url.searchParams.get('tab') === 'transcription')
		await visit(page, 'M C P', '/user/settings/ai')
		await expect(page).toHaveURL(url => url.searchParams.get('tab') === 'mcp')
		await visit(page, '回到工作台', '/')
		await visit(page, '我的逾期任务', '/')
		await expect(page).toHaveURL(url => url.searchParams.get('view') === 'overdue')
		expect(await page.evaluate(() => performance.timeOrigin)).toBe(navigation)
	})
}

async function provideSpeech(page: Page, clip?: string) {
	const audio = clip && speech ? (await readFile(join(speech, clip + '.wav'))).toString('base64') : ''
	await page.evaluate(encoded => {
		const state = window as Window & {testCapture?: MediaStreamTrack}
		Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
			configurable: true,
			value: async () => {
				const context = new AudioContext()
				const destination = context.createMediaStreamDestination()
				const sample = context.createBufferSource()
				sample.buffer = encoded
					? await context.decodeAudioData(Uint8Array.from(atob(encoded), c => c.charCodeAt(0)).buffer)
					: context.createBuffer(1, context.sampleRate, context.sampleRate)
				sample.connect(destination)
				await context.resume()
				sample.start(context.currentTime + 0.4)
				const track = destination.stream.getAudioTracks()[0]
				state.testCapture = track
				const original = track.stop.bind(track)
				track.stop = () => {
					original()
					void context.close()
				}
				return destination.stream
			},
		})
	}, audio)
}

async function ended(page: Page) {
	await expect.poll(() => page.evaluate(() =>
		(window as Window & {testCapture?: MediaStreamTrack}).testCapture?.readyState,
	)).toBe('ended')
}

test('real PCM capture, site transcription, spoken follow-up and semantic match', async ({
	authenticatedPage: page,
	apiContext,
	userToken,
}) => {
	test.skip(!speech, 'Optional local speech fixtures and site worker')
	test.setTimeout(80000)
	await updateUserSettings(apiContext, userToken, {language: 'zh-CN'})
	await page.setViewportSize({width: 390, height: 844})
	await board()
	await ProjectFactory.create(1, {id: 7, title: '研究计划'}, false)
	await ProjectViewFactory.create(1, {
		id: 38,
		project_id: 7,
		title: 'Other board',
		view_kind: 3,
		bucket_configuration_mode: 1,
	}, false)
	const space = await createCompassSpace(apiContext, userToken, {title: '方向'})
	await page.goto('/')
	await provideSpeech(page, '06')
	const sent: string[] = []
	page.on('websocket', socket => {
		if (socket.url().endsWith('/api/v2/ai/speech/live')) sent.push(new URL(socket.url()).pathname)
	})
	page.on('request', request => {
		if (request.method() === 'POST' && request.url().includes('/ai/navigation/')) sent.push(new URL(request.url()).pathname)
	})
	await open(page)
	await expect(page.locator(record)).toBeVisible()
	await page.locator(record).click()
	await expect(page.locator('.nav-prompt')).toContainText('我在听')
	await screenshot(page, 'listening-390')
	await expect(page.locator('[data-navigation-choice]')).toHaveCount(2, {timeout: 13000})
	await ended(page)
	await screenshot(page, 'candidates-390')
	const second = await page.locator('[data-navigation-choice="2"]').textContent()
	await provideSpeech(page, '13')
	await page.locator(record).click()
	await expect(page).toHaveURL(new RegExp(second?.includes('#7') ? '/projects/7/38' : '/projects/6/35'), {timeout: 13000})
	await ended(page)
	await open(page)
	await provideSpeech(page, '00')
	await page.locator(record).click()
	await expect(page).toHaveURL(url => url.pathname === '/calendar' && url.searchParams.get('view') === 'day', {timeout: 13000})
	await ended(page)
	await visit(page, '我之前给自己定的那些规矩', '/compass/spaces/' + space.id)
	await expect(page).toHaveURL(url => url.searchParams.get('kind') === 'principle')
	expect(sent).toEqual([
		'/api/v2/ai/speech/live',
		'/api/v2/ai/speech/live',
		'/api/v2/ai/speech/live',
		'/api/v2/ai/navigation/intent',
	])
})

test('current-user content, candidate keyboard controls and no silent fallback to a different project', async ({
	authenticatedPage: page,
	apiContext,
	userToken,
}) => {
	await board()
	await ProjectFactory.create(1, {id: 7, title: 'Secret project', owner_id: 8}, false)
	await ProjectViewFactory.create(1, {
		id: 42, project_id: 6, title: 'Planning', view_kind: 3, bucket_configuration_mode: 1,
	}, false)
	await TaskFactory.create(1, {id: 32, title: 'Check the instrument', project_id: 6})
	const response = await apiContext.post('/api/v2/notes', {
		headers: {Authorization: 'Bearer ' + userToken},
		data: {title: 'Field observations', content: 'Lab notes only'},
	})
	expect(response.ok()).toBe(true)
	const note = await response.json()
	await page.goto('/')
	await expect(page.locator('[data-navigation-trigger="header"]')).toBeVisible()
	await page.keyboard.press('Alt+j')
	await expect(page.locator(input)).toBeFocused()
	await send(page, 'Open the Secret project')
	await expect(page.locator('.nav-prompt')).toContainText('No matching')
	await expect(page.locator('[data-navigation-choice]')).toHaveCount(0)
	await send(page, '研究计划的看板')
	await expect(page.locator('[data-navigation-choice]')).toHaveCount(2)
	await page.locator(input).press('ArrowDown')
	await expect(page.locator('[data-navigation-choice="1"]')).toBeFocused()
	await page.keyboard.press('ArrowDown')
	await expect(page.locator('[data-navigation-choice="2"]')).toBeFocused()
	const second = await page.locator('[data-navigation-choice="2"]').textContent()
	await page.keyboard.press('Enter')
	await expect(page).toHaveURL(new RegExp(second?.includes('Planning') ? '/projects/6/42' : '/projects/6/35'))
	await visit(page, 'Open note Field observations', '/notes/' + note.id)
	await visit(page, 'go back', second?.includes('Planning')
		? '/projects/6/42' : '/projects/6/35')
	await visit(page, 'Open task Check the instrument', '/tasks/32')
})

test('a follow-up keeps the requested view and a scoped task never falls back to another project', async ({
	authenticatedPage: page,
}) => {
	await board()
	await ProjectFactory.create(1, {id: 7, title: '课题二组'}, false)
	await TaskFactory.create(1, {id: 31, title: '整理数据', project_id: 7})
	await TaskFactory.create(1, {id: 32, title: '整理数据', project_id: 6}, false)
	await TaskFactory.create(1, {id: 33, title: '核对档案', project_id: 7}, false)
	await page.goto('/')
	await open(page)
	await send(page, '打开看板')
	await expect(page.locator('[data-navigation-choice]')).toHaveCount(2)
	await send(page, '就是这个')
	await expect(page.locator('.nav-problem')).toBeVisible()
	await expect(page.locator('[data-navigation-choice]')).toHaveCount(2)
	await send(page, '研究计划')
	await expect(page).toHaveURL(/\/projects\/6\/35$/)
	await expect(page.locator('.kanban')).toBeVisible()
	await open(page)
	for (const text of ['打开不存在项目里的任务整理数据', '打开研究计划项目里的任务核对档案']) {
		await send(page, text)
		await expect(page.locator('.nav-prompt')).toContainText('No matching')
		await expect(page.locator('[data-navigation-choice]')).toHaveCount(0)
		await expect(page).toHaveURL(/\/projects\/6\/35$/)
	}
	await send(page, '打开研究计划项目里的任务整理数据')
	await expect(page).toHaveURL(/\/tasks\/32$/)
	await visit(page, '打开课题二组项目里的任务整理数据', '/tasks/31')
})

test('a refusal cancels only the pending suggestion and an uncertain answer cannot confirm it', async ({
	authenticatedPage: page,
}) => {
	await board()
	await page.setViewportSize({width: 390, height: 844})
	await page.goto('/')
	const attempts: string[] = []
	page.on('request', request => {
		if (request.url().endsWith('/ai/navigation/intent')) attempts.push(request.method())
	})
	await open(page)
	await page.locator('[data-navigation-mode="continuous"]').click()
	await send(page, '我想看研究计画的看板')
	await expect(page.locator('[data-navigation-choice]')).toHaveCount(1)
	await send(page, '又是这个')
	await expect(page.locator('.nav-problem')).toContainText('confirm')
	await expect(page.locator('[data-navigation-choice]')).toHaveCount(1)
	await send(page, '不是这个')
	await expect(page.locator('[data-navigation-receipt]')).toContainText('Dismissed')
	await expect(page.locator('[data-navigation-choice]')).toHaveCount(0)
	await send(page, '就是这个')
	await expect(page.locator('.nav-problem')).toBeVisible()
	await expect(page).toHaveURL(url => url.pathname === '/')
	expect(attempts).toEqual([])
	await send(page, '打开笔记')
	await expect(page).toHaveURL(url => url.pathname === '/notes')
})

test('a single near match needs confirmation and a calendar filter gives current project context', async ({
	authenticatedPage: page,
}) => {
	await board()
	await ProjectFactory.create(1, {id: 7, title: '课题二组'}, false)
	await page.setViewportSize({width: 390, height: 844})
	await page.goto('/')
	await open(page)
	await send(page, '我想看研究计画的看板')
	await expect(page.locator('[data-navigation-choice]')).toHaveCount(1)
	await expect(page.locator('[data-navigation-choice]')).toContainText('研究计划')
	await expect(page).toHaveURL(url => url.pathname === '/')
	await send(page, '打开二月三十号的日程')
	await expect(page.locator('[data-navigation-choice]')).toHaveCount(0)
	await send(page, '就是这个')
	await expect(page.locator('.nav-problem')).toBeVisible()
	await expect(page).toHaveURL(url => url.pathname === '/')
	await send(page, '我想看研究计画的看板')
	await expect(page.locator('[data-navigation-choice]')).toHaveCount(1)
	await send(page, '就是这个')
	await expect(page).toHaveURL(/\/projects\/6\/35$/)
	await visit(page, '研究计划项目明天的日程', '/calendar')
	await expect(page).toHaveURL(url => url.searchParams.get('project') === '6')
	await visit(page, '当前项目的看板', '/projects/6/35')
	await visit(page, '帮我看一下我还没完成的任务', '/')
	await expect(page).toHaveURL(url => url.searchParams.get('view') === 'current')
	await visit(page, '我明天有什么待办', '/calendar')
	await expect(page).toHaveURL(url => url.searchParams.get('view') === 'day' && url.searchParams.has('date'))
})

test('relative calendar navigation uses the visible dates and retains the project and display options', async ({
	authenticatedPage: page,
}) => {
	await board()
	await page.goto('/calendar?project=6&date=2026-01-31&view=day&at=11:30&important=1&zoom=145')
	await expect(page.locator('.calendar-focus-time')).toBeVisible()
	await visit(page, '往后翻一天', '/calendar')
	await expect(page).toHaveURL(url => url.searchParams.get('date') === '2026-02-01' &&
		url.searchParams.get('at') === '11:30' && url.searchParams.get('view') === 'day')
	await visit(page, 'move one week ahead', '/calendar')
	await expect(page).toHaveURL(url => url.searchParams.get('date') === '2026-02-08' &&
		url.searchParams.get('view') === 'week' && !url.searchParams.has('at'))
	await visit(page, '向前一个月', '/calendar')
	await expect(page).toHaveURL(url => url.searchParams.get('date') === '2026-01-08' &&
		url.searchParams.get('view') === 'month')
	await visit(page, '下一页', '/calendar')
	await expect(page).toHaveURL(url => url.searchParams.get('date') === '2026-02-08' &&
		url.searchParams.get('project') === '6' && url.searchParams.get('important') === '1' &&
		url.searchParams.get('zoom') === '145')
	await visit(page, '上一页', '/calendar')
	await expect(page).toHaveURL(url => url.searchParams.get('date') === '2026-01-08' &&
		url.searchParams.get('view') === 'month' && url.searchParams.get('project') === '6')
})

test('shortcuts resolve to real routes and keep the site shell on a phone', async ({authenticatedPage: page}) => {
	test.setTimeout(80000)
	await page.setViewportSize({width: 390, height: 844})
	await board()
	await page.goto('/')
	const start = await page.evaluate(() => performance.timeOrigin)
	const errors: string[] = []
	page.on('pageerror', e => errors.push(e.message))
	for (const [command, path] of [
		['我的笔记', '/notes'],
		['打开网盘', '/drive'],
		['所有项目', '/projects'],
		['打开研究计划的看板', '/projects/6/35'],
		['打开当前项目的历史版本', '/projects/6/versions'],
		['去年完成的项目', '/projects/history'],
		['打开近期', '/tasks/by/upcoming'],
		['打开星图', '/compass'],
		['查看自动化', '/automations'],
		['我的团队', '/teams'],
		['标签', '/labels'],
		['打开设置', '/user/settings/general'],
		['显示我的头像', '/user/settings/avatar'],
		['邮箱地址', '/user/settings/email-update'],
		['打开公开主页', '/user/settings/showcase'],
		['打开通知设置', '/user/settings/push'],
		['查看存储空间', '/user/settings/storage'],
		['打开我的登录设备', '/user/settings/sessions'],
		['打开模型设置', '/user/settings/ai'],
		['打开阿罗娜', '/ai'],
		['回到工作台', '/'],
	]) {
		await test.step(command, async () => {
			await visit(page, command, path)
			if (path === '/projects/history') await expect(page).toHaveURL(url => url.searchParams.get('tab') === 'lifecycle')
			if (path === '/user/settings/ai') await expect(page).toHaveURL(url => url.searchParams.get('tab') === 'chat')
		})
	}
	expect(await page.evaluate(() => performance.timeOrigin)).toBe(start)
	expect(errors).toEqual([])
})

test('a language example opens the time directly without starting the mic or calling a model', async ({
	authenticatedPage: page,
	apiContext,
	userToken,
}) => {
	await updateUserSettings(apiContext, userToken, {language: 'zh-CN', timezone: 'Asia/Shanghai'})
	await page.setViewportSize({width: 390, height: 844})
	await page.goto('/')
	const posts: string[] = []
	page.on('request', request => {
		if (request.method() === 'POST' && request.url().includes('/ai/navigation/')) posts.push(request.url())
	})
	await open(page)
	await page.locator('[data-navigation-swap]').click()
	await page.locator('[data-navigation-example="calendar-check"]').click()
	await expect(page.locator('.calendar-focus-time')).toHaveText('15:00')
	await expect(page.locator('.calendar-focus-time')).toBeInViewport()
	expect(posts).toEqual([])
})

test('personal assistant is opt-in and its answer cannot be an address or run a tool', async ({authenticatedPage: page}) => {
	const requests: {text: string, method: string}[] = []
	await page.route('**/api/v2/ai/navigation', route => route.fulfill({
		json: {local: false, personal: false, assistant: true},
	}))
	await page.route('**/api/v2/ai/navigation/intent', route => {
		requests.push(route.request().postDataJSON())
		return route.fulfill({json: {
			intent: {page: requests.length === 1 ? 'https://outside.invalid' : 'calendar', period: 'nextWeek'},
		}})
	})
	await page.goto('/')
	await open(page)
	await send(page, 'Where did I put that thing?')
	await expect(page.locator('[data-navigation-ask]')).toBeVisible()
	expect(requests).toEqual([])
	await page.locator('[data-navigation-ask]').click()
	await expect.poll(() => requests.length).toBe(1)
	await expect(page.locator('[role="alert"].nav-problem')).toContainText('not sure')
	await expect(page).toHaveURL(url => url.pathname === '/')
	await page.locator('[data-navigation-options] > summary').click()
	await page.locator('[data-navigation-assistant]').check()
	await send(page, 'delete all my notes')
	await expect(page.locator('.nav-problem')).toContainText('No action')
	await expect(page.locator('[data-navigation-draft]')).toBeVisible()
	await send(page, 'Show https://example.com')
	await expect(page.locator('.nav-problem')).toContainText('one destination')
	expect(requests).toHaveLength(1)
	await send(page, 'where am I supposed to be?')
	await expect(page).toHaveURL(url => url.pathname === '/calendar' && url.searchParams.get('view') === 'week')
	expect(requests).toEqual([
		{text: 'Where did I put that thing?', method: 'assistant'},
		{text: 'where am I supposed to be?', method: 'assistant'},
	])
})

test('a late response cannot replace a corrected command or navigate after closing', async ({authenticatedPage: page}) => {
	let release: () => void = () => {}
	const waiting = new Promise<void>(resolve => { release = resolve })
	await page.route('**/api/v2/ai/navigation', route => route.fulfill({
		json: {local: true, personal: false, assistant: false},
	}))
	await page.route('**/api/v2/ai/navigation/intent', async route => {
		await waiting
		await route.fulfill({json: {intent: {page: 'calendar'}}})
	})
	await page.goto('/ai')
	const draft = page.locator('#main-content .composer textarea')
	await draft.fill('An unsent message')
	await open(page)
	const pending = page.waitForRequest('**/api/v2/ai/navigation/intent')
	await send(page, 'find that place from before please')
	await pending
	await page.locator(input).fill('Open my notes')
	await page.locator('[data-navigation-submit]').click()
	await expect(page).toHaveURL(url => url.pathname === '/notes')
	release()
	await visit(page, 'Open Arona', '/ai')
	await expect(draft).toHaveValue('An unsent message')
	await open(page)
	await send(page, '不要打开任何页面')
	await expect(page.locator('.nav-problem')).toBeVisible()
	await page.locator('[data-navigation-close]').click()
	await expect(page.locator(panel)).toHaveCount(0)
	await expect(draft).toHaveValue('An unsent message')
})

test('capture failures, silence and cancellation release tracks, keyboard dictation still works', async ({
	authenticatedPage: page,
}) => {
	test.setTimeout(40000)
	const uploads: string[] = []
	await page.route('**/api/v2/ai/navigation', route => route.fulfill({
		json: {local: true, personal: false, assistant: false},
	}))
	page.on('request', request => {
		if (request.url().includes('/ai/navigation/transcribe')) uploads.push(request.url())
	})
	await page.goto('/')
	await open(page)
	for (const [name, hint] of [
		['NotAllowedError', 'permissions'],
		['NotFoundError', 'No microphone found'],
		['NotReadableError', 'busy or unavailable'],
		['NotSupportedError', 'keyboard dictation'],
		['AbortError', 'stopped unexpectedly'],
	]) {
		await page.evaluate(errorName => {
			Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
				configurable: true,
				value: async () => { throw new DOMException('Private device name', errorName) },
			})
		}, name)
		await page.locator(record).click()
		await expect(page.locator('.nav-problem')).toContainText(hint)
		await expect(page.locator(panel)).not.toContainText('Private device name')
		await expect(page.locator(input)).toBeEditable()
	}
	await provideSpeech(page)
	await page.locator(record).click()
	await expect(page.locator('.nav-problem')).toContainText('catch', {timeout: 11000})
	await ended(page)
	await page.locator('[data-navigation-options] > summary').click()
	await page.locator('[data-navigation-auto]').check()
	await page.keyboard.press('Escape')
	await open(page)
	await expect(page.locator('.nav-prompt')).toContainText('Listening')
	await page.keyboard.press('Escape')
	await ended(page)
	expect(uploads).toHaveLength(0)
	await open(page)
	await page.locator(input).fill('Go to notes')
	await page.locator(input).press('Enter')
	await expect(page).toHaveURL(url => url.pathname === '/notes')
	await ended(page)
	expect(uploads).toHaveLength(0)
})

test('opening repeatedly rechecks the local worker without uploading or listening by default', async ({
	authenticatedPage: page,
}) => {
	test.skip(!speech, 'Optional site worker')
	await page.goto('/')
	await provideSpeech(page, '01')
	const submissions: string[] = []
	page.on('request', request => {
		if (request.method() === 'POST' && request.url().includes('/ai/navigation/')) submissions.push(request.url())
	})
	for (let i = 0; i < 10; i++) {
		const checked = page.waitForResponse('**/api/v2/ai/navigation')
		await open(page)
		const response = await checked
		expect(response.ok()).toBe(true)
		expect(response.headers()['cache-control']).toContain('no-store')
		expect(await response.json()).toMatchObject({local: true})
		await expect(page.locator(record)).toBeVisible()
		await expect(page.locator('.nav-prompt')).toContainText('Where to?')
		await page.keyboard.press('Escape')
		await expect(page.locator(panel)).toHaveCount(0)
	}
	expect(submissions).toEqual([])
})

test('one close project name waits for a spoken confirmation before opening its board', async ({
	authenticatedPage: page,
}) => {
	test.skip(!speech, 'Optional local speech fixtures and site worker')
	await board('研究计画')
	await page.setViewportSize({width: 390, height: 844})
	await page.goto('/')
	await provideSpeech(page, '06')
	await open(page)
	await page.locator('[data-navigation-options] > summary').click()
	await page.locator('[data-navigation-auto]').check()
	await page.keyboard.press('Escape')
	await open(page)
	await expect(page.locator('.nav-prompt')).toContainText('Listening')
	await provideSpeech(page, 'confirm')
	await expect(page.locator('[data-navigation-hint]')).toContainText('Is this the one?', {timeout: 10000})
	await expect(page).toHaveURL(url => url.pathname === '/')
	await expect(page).toHaveURL(/\/projects\/6\/35$/, {timeout: 10000})
	await ended(page)
})

test('automatic local listening handles a quiet command and a spoken choice without a second tap', async ({
	authenticatedPage: page,
}) => {
	test.skip(!speech, 'Optional local speech fixtures and site worker')
	await board()
	await ProjectFactory.create(1, {id: 7, title: '研究计划'}, false)
	await ProjectViewFactory.create(1, {
		id: 38,
		project_id: 7,
		title: 'Other board',
		view_kind: 3,
		bucket_configuration_mode: 1,
	}, false)
	await page.goto('/')
	await provideSpeech(page, '06-veryQuiet')
	await open(page)
	await page.locator('[data-navigation-options] > summary').click()
	await page.locator('[data-navigation-auto]').check()
	await page.keyboard.press('Escape')
	await open(page)
	await expect(page.locator('.nav-prompt')).toContainText('Listening')
	await provideSpeech(page, '13-noise10')
	const choice = page.locator('[data-navigation-choice="2"]')
	await expect(choice).toBeVisible({timeout: 10000})
	const second = await choice.textContent()
	await expect(page.locator('[data-navigation-hint]')).toContainText('Say the number')
	await expect(page).toHaveURL(new RegExp(second?.includes('#7') ? '/projects/7/38' : '/projects/6/35'), {timeout: 10000})
	await ended(page)
})

for (const width of [320, 390, 1440]) {
	test('assistant preferences open in place and keep the composer at ' + width, async ({
		authenticatedPage: page,
		apiContext,
		userToken,
	}) => {
		await updateUserSettings(apiContext, userToken, {language: width === 390 ? 'zh-CN' : 'en'})
		await page.setViewportSize({width, height: 844})
		await page.goto('/ai')
		const composer = page.locator('#main-content .composer textarea')
		await composer.fill('Draft for this conversation')
		const heading = page.locator('#main-content .assistant-heading')
		expect(await heading.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThan(3)
		await screenshot(page, 'assistant-' + width)
		await open(page)
		await send(page, '打开阿罗娜的场景与偏好')
		const preference = page.locator('.assistant-preferences[open]')
		await expect(preference).toBeVisible()
		await preference.locator('.close-button').click()
		await expect(preference).toHaveCount(0)
		await expect(page).toHaveURL(url => !url.searchParams.has('panel'))
		await expect(composer).toHaveValue('Draft for this conversation')
		await visit(page, 'Show my notes', '/notes')
		await visit(page, 'Open Arona', '/ai')
		await expect(composer).toHaveValue('Draft for this conversation')
	})
}

test('permission prompt resolved after closing releases the late audio track without transcribing', async ({
	authenticatedPage: page,
}) => {
	await page.route('**/api/v2/ai/navigation', route => route.fulfill({
		json: {local: true, personal: true, assistant: false},
	}))
	await page.goto('/')
	await page.evaluate(() => {
		const state = window as Window & {testCapture?: MediaStreamTrack, grant?: () => void}
		Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
			configurable: true,
			value: () => new Promise<MediaStream>(resolve => {
				const context = new AudioContext()
				const destination = context.createMediaStreamDestination()
				state.testCapture = destination.stream.getAudioTracks()[0]
				state.grant = () => resolve(destination.stream)
			}),
		})
	})
	await open(page)
	await page.locator(record).click()
	await expect(page.locator('.nav-prompt')).toContainText('Allow microphone')
	await page.locator('[data-navigation-close]').click()
	await page.evaluate(() => (window as Window & {grant?: () => void}).grant?.())
	await ended(page)
	await expect(page.locator(panel)).toHaveCount(0)
	await expect(page).toHaveURL(url => url.pathname === '/')
})

test('each arrival has one internal return link and a repeated command stays on the page', async ({authenticatedPage: page}) => {
	await page.setViewportSize({width: 390, height: 844})
	await page.goto('/')
	await visit(page, '打开日历', '/calendar')
	await visit(page, '打开笔记', '/notes')
	const back = page.locator('[data-navigation-return]')
	await expect(back).toHaveCount(1)
	await expect(back).toHaveAttribute('href', '/calendar')
	await back.click()
	await expect(page).toHaveURL(url => url.pathname === '/calendar')
	await expect(back).toHaveCount(0)
	await visit(page, '打开日历', '/calendar')
	await expect(page.locator('.arrival')).toContainText('already here')
	await expect(back).toHaveCount(0)
	await visit(page, '回到上一页', '/notes')
})

test('personal transcription requires a choice even if the site worker goes offline', async ({authenticatedPage: page}) => {
	test.skip(!speech, 'Optional local speech fixtures')
	const uploads: string[] = []
	let local = true
	await page.route('**/api/v2/ai/navigation', route => route.fulfill({
		json: {local, personal: true, assistant: false},
	}))
	await page.route('**/api/v2/ai/navigation/transcribe', async route => {
		const request = route.request().postDataJSON()
		uploads.push(request.source)
		if (request.source === 'personal') return route.fulfill({json: {text: 'Open notes'}})
		await route.fulfill({status: 503, json: {}})
	})
	await page.goto('/')
	await provideSpeech(page, '01')
	await open(page)
	await page.locator('[data-navigation-options] > summary').click()
	await page.locator('[data-navigation-auto]').check()
	await page.locator(record).click()
	await expect(page.locator('.nav-problem')).toBeVisible({timeout: 10000})
	await ended(page)
	expect(uploads).toEqual(['local'])
	await page.keyboard.press('Escape')
	local = false
	await open(page)
	const personal = page.locator('[data-navigation-personal]')
	await expect(personal).toBeVisible()
	await expect(page.locator(record)).toHaveCount(0)
	await expect(page.locator('.nav-prompt')).toContainText('speech service')
	expect(uploads).toEqual(['local'])
	await personal.click()
	await expect(page).toHaveURL(url => url.pathname === '/notes', {timeout: 10000})
	await ended(page)
	expect(uploads).toEqual(['local', 'personal'])
})
