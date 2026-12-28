import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import { base, browser, chats, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 10000 })
const context = await browser.newContext({
	baseURL: base, locale: 'en', viewport: { width: 390, height: 844 },
	isMobile: true, hasTouch: true, serviceWorkers: 'block',
})
const page = await context.newPage()
page.setDefaultTimeout(10000)
const issues = []
const phases = []
const input = page.getByLabel('Your request', { exact: true })
const readPosition = (node) => [node.selectionStart, node.selectionEnd, node.scrollTop]
const url = (id) => base + '/ai?chat=' + id
const text = (name) => Array.from({ length: 28 }, (_, line) => name + ' draft, line ' + (line + 1)).join('\n')
await sameOrigin(context, issues)

try {
	const headers = await login(context, users[0])
	await page.addInitScript(({ origin, token }) => {
		localStorage.setItem('API_URL', origin)
		localStorage.setItem('token', token)
		Object.assign(window, { API_URL: origin })
	}, { origin: base, token: headers.Authorization.slice('Bearer '.length) })
	async function create(title) {
		const result = await context.request.post(chats, { headers, data: { title } })
		assert.equal(result.status(), 201)
		return (await result.json()).id
	}
	async function send(destination, id, label) {
		await input.fill('Link to the ' + destination + ' conversation ' + id + '.')
		await page.getByRole('button', { name: 'Send request', exact: true }).tap()
		const result = page.getByRole('link', { name: label, exact: true })
		await expect(result).toBeVisible()
		return result
	}
	const first = await create('First linked chat')
	const second = await create('Second linked chat')
	await page.goto(url(first))
	const reload = page.getByRole('button', { name: 'Reload page', exact: true })
	await input.or(reload).first().waitFor()
	if (await reload.isVisible()) await reload.click()
	phases.push('use a real model link to enter the second chat with the first draft unsent')
	const openSecond = await send('second', second, 'Open second conversation')
	await input.fill(text('First'))
	await input.evaluate((node) => {
		node.setSelectionRange(181, 189, 'backward')
		node.scrollTop = 209
	})
	const before = await input.evaluate(readPosition)
	assert.ok(before[0] !== before[1] && before[2] > 0)
	const editor = await input.elementHandle()
	await openSecond.tap()
	await expect(page).toHaveURL(url(second))
	await expect(input).toHaveValue('')
	phases.push('follow the model link back, then use browser Back and Forward')
	const openFirst = await send('first', first, 'Return to first conversation')
	await input.fill(text('Second'))
	await openFirst.tap()
	await expect(page).toHaveURL(url(first))
	await expect(input).toHaveValue(text('First'))
	const after = await input.evaluate(readPosition)
	await page.goBack()
	await expect(page).toHaveURL(url(second))
	await expect(input).toHaveValue(text('Second'))
	await page.goForward()
	await expect(page).toHaveURL(url(first))
	await expect(input).toHaveValue(text('First'))
	assert.ok(await input.evaluate((node, previous) => node === previous, editor))
	await editor.dispose()
	const stored = await page.evaluate((ids) => Object.fromEntries(
		Object.keys(sessionStorage).filter((key) => key.startsWith('tcy-ai-draft:')).flatMap((key) => {
			const [, , id] = JSON.parse(key.slice('tcy-ai-draft:'.length))
			return ids.includes(id) ? [[id, sessionStorage.getItem(key)]] : []
		})), [first, second])
	assert.deepEqual(stored, { [first]: text('First'), [second]: text('Second') })
	assert.deepEqual(issues, [])
	console.log('Legacy draft positions before and after the return link:', before, after)
	await page.screenshot({ path: join(evidence, 'legacy-chat-link-drafts.png') })
	console.log('PASS isolated .81 internal model links, Back/Forward, independent drafts and the shared input node')
} catch (error) {
	console.log('Legacy chat link phases:', phases)
	await page.screenshot({ path: join(evidence, 'legacy-chat-link-failure.png') }).catch(() => {})
	throw error
} finally {
	await context.close()
	await browser.close()
}
