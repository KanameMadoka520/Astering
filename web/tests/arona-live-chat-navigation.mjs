import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { base, browser, chats, engine, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 10000 })
const context = await browser.newContext({
	baseURL: base, locale: 'en', viewport: { width: 390, height: 844 },
	isMobile: true, hasTouch: true, serviceWorkers: 'block',
})
const page = await context.newPage()
page.setDefaultTimeout(10000)
const phases = []
const issues = []
const sends = []
const streams = new Set()
const input = page.locator('.ar-composer textarea')
const username = page.locator('input[autocomplete=username]')
const button = (name) => page.getByRole('button', { name, exact: true })
const link = (name) => page.getByRole('link', { name, exact: true })
const url = (id) => base + '/ai?chat=' + id
const draft = (name) => Array.from({ length: 28 }, (_, index) => name + ' draft, line ' + (index + 1)).join('\n')
const position = (node) => [node.selectionStart, node.selectionEnd, node.selectionDirection, node.scrollTop]
const firstLink = 'Open second conversation'
const secondLink = 'Return to first conversation'

page.on('pageerror', (error) => issues.push(error.name))
page.on('request', (request) => {
	const path = new URL(request.url()).pathname
	if (request.method() === 'POST' && path.startsWith(chats + '/') && path.endsWith('/messages'))
		sends.push(path.split('/').at(-2))
})
page.on('response', (response) => {
	const path = new URL(response.url()).pathname
	if (path.startsWith(chats + '/') && path.endsWith('/events')
		&& response.headers()['content-type']?.startsWith('text/event-stream'))
		streams.add(path.split('/').at(-2))
})

async function signIn(user) {
	await username.fill(user.username)
	await page.locator('#password').fill(user.password)
	await page.locator('button[type=submit]').click()
	await expect(username).toBeHidden()
}

async function signOutFromDrive() {
	await expect(button('Account and display')).toBeVisible()
	await button('Account and display').tap()
	await page.getByRole('dialog', { name: 'Account and display', exact: true })
		.getByRole('button', { name: 'Sign out', exact: true }).tap()
	await expect(username).toBeVisible()
}

async function setPosition(line, select) {
	await input.evaluate((node, { line, select }) => {
		const start = node.value.split('\n').slice(0, line).join('\n').length + 2
		node.setSelectionRange(start, start + select, select ? 'backward' : 'forward')
		node.scrollTop = line * parseFloat(getComputedStyle(node).lineHeight)
	}, { line, select })
	const saved = await input.evaluate(position)
	assert.ok(saved[0] > 0 && saved[3] > 0)
	assert.equal(saved[1] - saved[0], select)
	return saved
}

async function writeWithPosition(name, line, select) {
	await input.fill(draft(name))
	return setPosition(line, select)
}

async function readPosition(id, name, saved) {
	await expect(page).toHaveURL(url(id))
	await expect(input).toHaveValue(draft(name))
	await expect.poll(() => input.evaluate(position)).toEqual(saved)
	await expect(input).not.toBeFocused()
}

try {
	await sameOrigin(context, issues)
	await english(page, users[0].uid)
	await english(page, users[1].uid)
	await page.addInitScript(() => {
		window.fixtureMicrophoneRequests = 0
		Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
			value: async () => {
				window.fixtureMicrophoneRequests++
				throw new DOMException('The browser fixture cannot access a microphone.', 'NotAllowedError')
			},
		})
	})
	const other = await login(context, users[1])
	const owner = await login(context, users[0])
	async function create(headers, title) {
		const response = await context.request.post(chats, { headers, data: { title } })
		assert.equal(response.status(), 201)
		return (await response.json()).id
	}
	const first = await create(owner, 'First linked chat')
	const second = await create(owner, 'Second linked chat')
	await create(other, 'Independent account chat')
	for (const id of [first, second])
		assert.ok([403, 404].includes((await context.request.get(chats + '/' + id, { headers: other })).status()))
	await page.goto(url(first))
	await username.or(input).first().waitFor()
	if (await username.isVisible()) await signIn(users[0])
	await page.evaluate(() => { window.fixtureChatDocument = true })

	phases.push('first model reply includes a real internal link, and its chat gets a selected range')
	await input.fill('Link to the second conversation ' + second + '.')
	await button('Send').tap()
	await expect(link(firstLink)).toHaveAttribute('href', url(second))
	const a = await writeWithPosition('First', 9, 8)
	const initialEditor = await input.elementHandle()
	await link(firstLink).tap()
	await expect(page).toHaveURL(url(second))
	await expect(input).toHaveValue('')
	assert.equal(await input.evaluate((node, prior) => node === prior, initialEditor), false)
	await initialEditor.dispose()

	phases.push('second reply links back, and its independent draft uses a collapsed caret')
	await input.fill('Link to the first conversation ' + first + '.')
	await button('Send').tap()
	await expect(link(secondLink)).toHaveAttribute('href', url(first))
	const b = await writeWithPosition('Second', 16, 0)
	await link(secondLink).tap()

	phases.push('link, Back, and Forward restore each position without document reload or implicit focus')
	await readPosition(first, 'First', a)
	await page.goBack()
	await readPosition(second, 'Second', b)
	await page.goForward()
	await readPosition(first, 'First', a)
	assert.equal(await page.evaluate(() => window.fixtureChatDocument), true)
	assert.deepEqual(sends, [first, second])
	assert.deepEqual([...streams].sort(), [first, second].sort())
	await page.screenshot({ path: join(evidence, 'chat-link-draft-position.png') })

	phases.push('an explicit voice-panel append advances the old selection to the appended draft')
	const words = '帮我创建任务，明天带蓝色讲义'
	const appended = draft('First') + '\n\n' + words
	await page.keyboard.press('Alt+j')
	const voice = page.locator('dialog.voice-unit[open]')
	await expect(voice).toBeVisible()
	const command = voice.getByRole('textbox', { name: 'Type a command', exact: true })
	if (!await command.isVisible()) await voice.getByRole('button', { name: 'Expand', exact: true }).tap()
	await command.fill(words)
	await command.press('Enter')
	await voice.locator('[data-navigation-draft]').tap()
	await expect(input).toHaveValue(appended)
	await expect.poll(() => input.evaluate((node) => [node.selectionStart, node.selectionEnd]))
		.toEqual([appended.length, appended.length])
	const appendedPosition = await input.evaluate(position)
	assert.ok(appendedPosition[3] > a[3])
	await link(firstLink).tap()
	await readPosition(second, 'Second', b)
	await page.goBack()
	await expect(input).toHaveValue(appended)
	await expect.poll(() => input.evaluate(position)).toEqual(appendedPosition)
	const afterAppend = await setPosition(5, 5)
	await link(firstLink).tap()
	await readPosition(second, 'Second', b)
	await page.goBack()
	await expect(input).toHaveValue(appended)
	await expect.poll(() => input.evaluate(position)).toEqual(afterAppend)
	assert.equal(await page.evaluate(() => [localStorage, sessionStorage].some((store) =>
		Object.values(store).some((entry) => entry.includes('蓝色讲义') || entry.includes('First draft, line')),
	)), false)

	phases.push('real account switch hides both original links and drafts when returning through history')
	await button('Conversation history').tap()
	const history = page.getByRole('dialog', { name: 'History', exact: true })
	await history.getByRole('button', { name: 'Open Astering menu', exact: true }).tap()
	const navigation = page.getByRole('dialog', { name: 'Navigation', exact: true })
	await navigation.getByRole('link', { name: 'Drive', exact: true }).tap()
	await expect(page).toHaveURL(base + '/drive')
	await signOutFromDrive()
	await signIn(users[1])
	await page.goBack()
	assert.equal(await page.evaluate(() => window.fixtureChatDocument), true)
	await expect(link(firstLink)).toHaveCount(0)
	await expect(link(secondLink)).toHaveCount(0)
	assert.ok(!(await input.count()) || (await input.inputValue()) === '')
	await button('Conversation history').tap()
	await expect(history).toContainText('Independent account chat')
	await expect(history).not.toContainText('First linked chat')
	await expect(history).not.toContainText('Second linked chat')
	await history.getByRole('button', { name: 'Open Astering menu', exact: true }).tap()
	await navigation.getByRole('link', { name: 'Drive', exact: true }).tap()
	await expect(page).toHaveURL(base + '/drive')

	phases.push('signing back into the owner account loads only confirmed content')
	await signOutFromDrive()
	await signIn(users[0])
	await page.goBack()
	await button('Conversation history').tap()
	await history.getByRole('link', { name: /First linked chat/ }).tap()
	await expect(page).toHaveURL(url(first))
	await expect(link(firstLink)).toBeVisible()
	await expect(input).toHaveValue('')
	assert.deepEqual((await input.evaluate(position)).filter((_, index) => index !== 2), [0, 0, 0])
	await link(firstLink).tap()
	await expect(page).toHaveURL(url(second))
	await expect(link(secondLink)).toBeVisible()
	await expect(input).toHaveValue('')
	assert.deepEqual((await input.evaluate(position)).filter((_, index) => index !== 2), [0, 0, 0])
	assert.deepEqual(await page.evaluate(() => [window.fixtureChatDocument, window.fixtureMicrophoneRequests]), [true, 0])
	assert.deepEqual(sends, [first, second])
	assert.deepEqual(issues, [])
	console.log('PASS real chat links and Back/Forward restore both editor positions and isolate account drafts', engine)
} catch (error) {
	console.log('Chat link phases:', phases)
	await page.screenshot({ path: join(evidence, 'chat-link-failure.png') }).catch(() => {})
	throw error
} finally {
	await context.close()
	await browser.close()
}
