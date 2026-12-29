import assert from 'node:assert/strict'
import { join } from 'node:path'

export async function handsFree({
	page,
	context,
	headers,
	errors,
	panel,
	tap,
	trackStates,
	sentPCM,
	sockets,
	requests,
	base,
	evidence,
	samples,
	expect,
}) {
	const control = page.getByRole('button', { name: '语音控制', exact: true })
	const choices = panel.locator('.v-body > ol button')
	const settings = panel.getByRole('button', { name: '语音设置', exact: true })
	const reply = async (name) => page.evaluate((index) => window.voiceRig.play(index), samples[name])
	const take = (name) =>
		page.screenshot({ path: join(evidence, 'answers-' + name + '-390.png'), animations: 'disabled' })
	const boards = new Map()
	async function project(title) {
		const url = base + '/api/v2/projects'
		const created = await context.request.post(url, { headers, data: { title } })
		assert.equal(created.status(), 201)
		const id = (await created.json()).id
		const res = await context.request.get(url + '/' + id, { headers })
		assert.equal(res.status(), 200)
		const view = (await res.json()).views.find((v) => v.view_kind === 'kanban')
		boards.set(id, '/projects/' + id + '/' + view.id)
		return id
	}
	async function ready(n) {
		await expect.poll(async () => (await trackStates()).slice(-1)[0], { timeout: 8000 }).toBe('live')
		await expect(panel.locator('.v-line small[role=status]')).toContainText('等待说话')
		// The capture intentionally opens no socket until it detects speech.
		assert.equal((await trackStates()).length, n)
	}
	async function ended(n) {
		await expect.poll(trackStates).toEqual(Array(n).fill('ended'))
		await expect.poll(() => sockets.every((s) => s.closed)).toBe(true)
	}
	try {
		const closeName = await project('研究计画')
		await page.goto(base + '/')
		const first = await page.evaluate(() => performance.timeOrigin)
		await tap(control)
		await tap(settings)
		await panel.locator('[data-auto-site]').check()
		await page.keyboard.press('Escape')
		await expect(panel).toBeHidden()
		assert.deepEqual(await trackStates(), [])
		await tap(control)
		await ready(1)
		await reply('06')
		await expect(choices).toHaveCount(1)
		await expect(choices).toContainText(['研究计画'])
		await expect(page).toHaveURL(base + '/')
		await ready(2)
		await expect(panel.locator('.v-output')).toContainText('就是这个')
		await take('confirm')
		await reply('confirm')
		await expect(page).toHaveURL(base + boards.get(closeName))
		await ended(2)
		await page.keyboard.press('Escape')
		await page.goBack()
		await expect(page).toHaveURL(base + '/')
		const exact = [await project('研究计划'), await project('研究计划')]
		await tap(control)
		await ready(3)
		await reply('06-veryQuiet')
		await expect(choices).toHaveCount(2)
		const candidate = await choices.nth(1).textContent()
		const expected = exact.find((id) => candidate.includes('#' + id))
		assert.ok(expected, 'a shared title must include an unambiguous project number')
		await expect(page).toHaveURL(base + '/')
		await ready(4)
		await expect(panel.locator('.v-output')).toContainText('第二个')
		await take('choose')
		await reply('13-noise10')
		await expect(page).toHaveURL(base + boards.get(expected))
		await ended(4)
		assert.equal(await page.evaluate(() => performance.timeOrigin), first)
		assert.deepEqual(
			sockets.map((s) => s.finals.length),
			[1, 1, 1, 1],
		)
		await page.keyboard.press('Escape')
		await page.goBack()
		await expect(page).toHaveURL(base + '/')
		await tap(control)
		await ready(5)
		await reply('06')
		await expect(choices).toHaveCount(2)
		await ready(6)
		const top = await choices.first().textContent()
		const firstPick = exact.find((id) => top.includes('#' + id))
		assert.ok(firstPick)
		await tap(choices.first())
		await expect(page).toHaveURL(base + boards.get(firstPick))
		await ended(6)
		await page.keyboard.press('Escape')
		await page.goBack()
		await expect(page).toHaveURL(base + '/')
		await tap(control)
		await ready(7)
		await reply('06')
		await expect(choices).toHaveCount(2)
		await ready(8)
		await reply('06')
		await ended(8)
		await expect(choices).toHaveCount(2)
		await expect(page).toHaveURL(base + '/')
		await expect(panel.locator('.v-start')).toBeEnabled()
		assert.equal(await page.evaluate(() => performance.timeOrigin), first)
		assert.ok((await sentPCM()) > 8000)
		assert.ok(!sockets.some((s) => s.commands.some((c) => c.personal)))
		assert.deepEqual(
			requests.filter(([method]) => method !== 'GET'),
			[],
		)
		assert.deepEqual(errors, [])
		console.log(
			'PASS site ASR, automatic single follow-up, near spelling, quiet duplicate title, noisy spoken number, one document',
		)
	} catch (e) {
		await take('failure').catch(() => {})
		console.error(
			'capture summary',
			await trackStates(),
			sockets.map((s) => [s.closed, s.finals.length]),
		)
		throw e
	} finally {
		await context.close()
	}
}
