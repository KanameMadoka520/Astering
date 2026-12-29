import assert from 'node:assert/strict'
import { join } from 'node:path'
import { actor, button, expect, response, shot, visit, witness } from './history-journey-fixture.mjs'

const evidence = process.env.HISTORY_EVIDENCE
const terrain = (page) => page.locator('.desk [data-terrain]')
const canvas = (page) => terrain(page).locator('canvas')
const flag = (page, project) => terrain(page).locator('.flag[title=' + JSON.stringify(project.title) + ']')
const openProject = (page) => page.locator('.desk .date a.primary[href^="/projects/"]')
const quiet = (page) => page.waitForTimeout(500)

async function seed(owner) {
	const projects = []
	for (const [direction, identifier] of [['West', 'COAST-WEST'], ['East', 'COAST-EAST'], ['North', '']]) {
		const project = await owner.json('/projects', {
			title: 'Coastal Survey Operations Archive · ' + direction, identifier, is_favorite: true,
		})
		const path = '/projects/' + project.id
		const task = await owner.json(path + '/tasks', { title: 'Calibration ledger · ' + direction })
		await owner.json(path + '/users', { username: 'editor', permission: 0 })
		projects.push({ ...project, path, task, code: identifier || '#' + project.id })
	}
	return projects
}

function installMetrics() {
	const metric = window.terrainMetric = { draws: 0, indices: 0, workers: 0, created: 0, lost: 0, buffers: 0, programs: 0, textures: 0 }
	const activeWorkers = new WeakSet()
	window.Worker = class extends Worker {
		constructor(...args) {
			super(...args)
			activeWorkers.add(this)
			metric.workers++
		}
		terminate() {
			if (activeWorkers.delete(this)) metric.workers--
			return super.terminate()
		}
	}
	const contexts = new WeakSet()
	const getContext = HTMLCanvasElement.prototype.getContext
	HTMLCanvasElement.prototype.getContext = function (type, ...args) {
		const gl = getContext.call(this, type, ...args)
		if (type === 'webgl2' && gl && !contexts.has(gl)) {
			contexts.add(gl)
			metric.created++
			this.addEventListener('webglcontextlost', () => metric.lost++, { once: true })
		}
		return gl
	}
	for (const [name, counter, delta] of [
		['drawElements', 'draws', 1], ['createBuffer', 'buffers', 1], ['deleteBuffer', 'buffers', -1],
		['createTexture', 'textures', 1], ['deleteTexture', 'textures', -1],
		['createProgram', 'programs', 1], ['deleteProgram', 'programs', -1],
	]) {
		const proto = WebGL2RenderingContext.prototype
		const original = proto[name]
		proto[name] = function (...args) {
			const result = original.apply(this, args)
			if (delta > 0 ? (name === 'drawElements' || result) : args[0]) metric[counter] += delta
			if (name === 'drawElements') metric.indices = args[1]
			return result
		}
	}
}

const stats = (page) => page.evaluate(() => window.terrainMetric)

async function live(page) {
	await terrain(page).scrollIntoViewIfNeeded()
	await expect(terrain(page)).toHaveAttribute('data-terrain', '3d')
	await expect(canvas(page)).toHaveCount(1)
	await expect.poll(async () => (await stats(page)).workers).toBe(0)
	const gl = await canvas(page).evaluate((node) => {
		const context = node.getContext('webgl2')
		const info = context.getExtension('WEBGL_debug_renderer_info')
		return {
			width: node.width, height: node.height,
			antialias: context.getContextAttributes().antialias,
			renderer: info ? context.getParameter(info.UNMASKED_RENDERER_WEBGL) : context.getParameter(context.RENDERER),
		}
	})
	assert(gl.width > 0 && gl.height > 0 && (await stats(page)).draws > 0)
	return gl
}

async function idle(page, label) {
	await quiet(page)
	const before = await stats(page)
	await quiet(page)
	const after = await stats(page)
	assert.deepEqual(after, before, label)
	console.log(label, JSON.stringify(after))
}

async function quality(page, value, chinese = false) {
	const label = chinese ? '地图设置' : 'Map settings'
	await button(page, label).click()
	const dialog = page.getByRole('dialog', { name: label })
	await dialog.locator('select').nth(1).selectOption(value)
	await button(dialog, chinese ? '完成' : 'Done').click()
}

async function choose(page, project, touch) {
	if (touch) await flag(page, project).tap()
	else await flag(page, project).press('Enter')
	await expect(flag(page, project)).toHaveAttribute('aria-pressed', 'true')
	await expect(page.locator('.desk .summary a')).toHaveText(project.task.title)
	await expect(openProject(page)).toHaveAttribute('href', new RegExp('^' + project.path + '/'))
	await expect(openProject(page).locator('.station-code')).toHaveText(project.code)
}

async function returnFromProject(page, project, touch) {
	if (touch) await openProject(page).tap()
	else await openProject(page).press('Enter')
	await expect(page.getByRole('heading', { level: 1, name: project.title, exact: true })).toBeVisible()
	await expect(canvas(page)).toHaveCount(0)
	await expect.poll(async () => (await stats(page)).buffers).toBe(0)
	await expect.poll(async () => (await stats(page)).programs).toBe(0)
	await expect.poll(async () => (await stats(page)).workers).toBe(0)
	await page.goBack()
	await expect(openProject(page)).toBeFocused()
	await expect(flag(page, project)).toHaveAttribute('aria-pressed', 'true')
	await live(page)
}

async function restoreContext(page, project, touch) {
	const width = touch ? 390 : 1366
	const before = await stats(page)
	await canvas(page).evaluate((node) => {
		const control = node.getContext('webgl2').getExtension('WEBGL_lose_context')
		if (!control) throw new Error('WEBGL_lose_context unavailable')
		control.loseContext()
	})
	await expect(terrain(page)).toHaveAttribute('data-terrain', 'static')
	await expect(canvas(page)).toHaveCount(0)
	await expect.poll(async () => (await stats(page)).lost).toBe(before.lost + 1)
	await expect(openProject(page).locator('.station-code')).toHaveText(project.code)
	await expect(flag(page, project)).toHaveAttribute('aria-pressed', 'true')
	await shot(page, width + '-context-lost', '.desk')
	const enable = button(terrain(page), touch ? '打开三维地图' : 'Enable 3D')
	if (touch) await enable.tap()
	else await enable.press('Enter')
	await live(page)
	await expect.poll(async () => (await stats(page)).created).toBe(before.created + 1)
	await expect(flag(page, project)).toHaveAttribute('aria-pressed', 'true')
	await shot(page, width + '-context-restored', '.desk')
}

async function desktop(page, projects) {
	await page.addInitScript(installMetrics)
	await page.emulateMedia({ reducedMotion: 'no-preference' })
	await page.setViewportSize({ width: 1366, height: 900 })
	await visit(page, '/?view=current&scope=all', flag(page, projects[0]))
	await expect(terrain(page)).toHaveAttribute('data-terrain', 'static')
	assert.equal((await stats(page)).created, 0)
	await button(terrain(page), 'Enable 3D').press('Enter')
	console.log('Software WebGL', JSON.stringify(await live(page)))
	for (const project of projects) {
		await expect(flag(page, project).locator('.station-code')).toBeVisible()
		await expect(flag(page, project).locator('.station-code')).toHaveText(project.code)
		await choose(page, project, false)
	}
	await choose(page, projects[1], false)
	await shot(page, '1366-live-codes', '.desk')
	const before = await live(page)
	await page.evaluate(() => { document.documentElement.style.zoom = '125%' })
	await expect.poll(async () => (await live(page)).width).not.toBe(before.width)
	await expect(flag(page, projects[1])).toHaveAttribute('aria-pressed', 'true')
	await shot(page, '1366-live-css-zoom', '.desk')
	await page.evaluate(() => { document.documentElement.style.zoom = '' })
	await quality(page, 'eco')
	const eco = { ...await live(page), indices: (await stats(page)).indices }
	await quality(page, 'fine')
	const fine = { ...await live(page), indices: (await stats(page)).indices }
	assert(fine.indices > eco.indices && fine.antialias !== eco.antialias)
	console.log('Desktop quality', JSON.stringify({ eco, fine }))
	const beforeMove = (await stats(page)).draws
	await button(terrain(page), 'Overhead').click()
	await expect.poll(async () => (await stats(page)).draws).toBeGreaterThan(beforeMove)
	await shot(page, '1366-live-overhead', '.desk')
	await idle(page, 'Desktop settled 500ms')
	for (const mode of ['fine', 'standard', 'eco']) {
		await quality(page, mode)
		await live(page)
		await returnFromProject(page, projects[1], false)
	}
	await restoreContext(page, projects[1], false)
	await quality(page, 'static')
	await expect(terrain(page)).toHaveAttribute('data-terrain', 'static')
	await expect(canvas(page)).toHaveCount(0)
	await expect.poll(async () => (await stats(page)).buffers).toBe(0)
	await expect.poll(async () => (await stats(page)).programs).toBe(0)
	await expect.poll(async () => (await stats(page)).workers).toBe(0)
	await expect.poll(async () => {
		const { created, lost } = await stats(page)
		return created - lost
	}, { timeout: 8000 }).toBe(0)
	await idle(page, 'Desktop released 500ms')
}

async function touch(page, owner, member, projects) {
	await page.addInitScript(installMetrics)
	await page.setViewportSize({ width: 390, height: 844 })
	await visit(page, '/?view=current&scope=all', flag(page, projects[1]))
	await quality(page, 'eco', true)
	await live(page)
	const project = projects[1]
	await choose(page, project, true)
	for (const record of projects) {
		const size = await flag(page, record).boundingBox()
		assert(size.width >= 44 && size.height >= 44)
	}
	await shot(page, '390-live-codes', '.desk')
	const viewport = await page.context().newCDPSession(page)
	await viewport.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1.25 })
	await expect.poll(() => page.evaluate(() => visualViewport.scale)).toBeCloseTo(1.25)
	await expect(flag(page, project)).toHaveAttribute('aria-pressed', 'true')
	await viewport.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 })
	await viewport.detach()
	await page.setViewportSize({ width: 667, height: 320 })
	await live(page)
	await expect(flag(page, project)).toHaveAttribute('aria-pressed', 'true')
	await shot(page, '667-live-landscape', '.desk')
	await page.setViewportSize({ width: 390, height: 844 })
	await live(page)
	await restoreContext(page, project, true)
	const reset = button(terrain(page), '归位')
	await reset.tap()
	await idle(page, 'Touch restored 500ms')
	const anchor = () => terrain(page).locator('.lead line').first().getAttribute('x1').then(Number)
	const neutral = await anchor()
	const revoked = await owner.request(project.path + '/users/editor', undefined, 'DELETE')
	assert(revoked.ok())
	assert([403, 404].includes((await member.request(project.path)).status()))
	const refreshed = response(page, '/projects')
	await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
	assert((await refreshed).ok())
	await expect(page.locator('.station-status')).toHaveText('选择一个可用站点再打开项目。')
	await expect(flag(page, project)).toHaveCount(0)
	await expect(openProject(page)).toHaveCount(0)
	await expect(terrain(page).locator('.flag[aria-pressed=true], .lead.hot')).toHaveCount(0)
	await live(page)
	await idle(page, 'Touch cleared 500ms')
	const cleared = await anchor()
	console.log('No active station, comparison with reset', JSON.stringify({ neutral, cleared }))
	assert(Math.abs(neutral - cleared) <= 1, 'Clearing the selected station shifted the neutral camera')
	await shot(page, '390-live-revoked', '.desk')
	await choose(page, projects[0], true)
	await returnFromProject(page, projects[0], true)
	await shot(page, '390-live-return', '.desk')
}

await witness(async () => {
	let currentPage
	const errors = []
	function watch(page) {
		currentPage = page
		page.on('pageerror', (error) => errors.push(error.name))
	}
	try {
		const owner = await actor('reader')
		const projects = await seed(owner)
		watch(owner.page)
		await desktop(owner.page, projects)
		const member = await actor('editor', { width: 390, language: 'zh-CN' })
		watch(member.page)
		await touch(member.page, owner, member, projects)
		assert.deepEqual(errors, [])
		await member.context.close()
		await owner.context.close()
		console.log('Desktop and touch station terrain verified')
	} catch (error) {
		await currentPage?.screenshot({ path: join(evidence, 'failure.png') }).catch(() => undefined)
		console.error(error.message)
		throw error
	}
})
