import { base, api, account, browser, errors, folder, engine } from './ui-parity-context.mjs'
import { expect as playwrightExpect } from '@playwright/test'
import assert from 'node:assert/strict'
import { join } from 'node:path'

const expect = playwrightExpect.configure({ timeout: 12000 })
const button = (p, name) => p.getByRole('button', { name, exact: true })
function trackNavigation(p, width) {
	p.on('requestfailed', (request) => {
		if (['stylesheet', 'script', 'document'].includes(request.resourceType()))
			console.log('Resource load failure', width, request.resourceType(), request.failure()?.errorText)
	})
}
const zone = 'America/New_York'
const day = new Intl.DateTimeFormat('sv-SE', {
	timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(Date.now())
const due = (distance, hour = 12) => new Date(Date.parse(day + 'T00:00:00Z') +
	(distance * 24 + hour) * 3600000).toISOString()

async function request(actor, path, data, method = data ? 'POST' : 'GET', status) {
	const response = await actor.ctx.request.fetch(api + path, {
		headers: {
			...actor.headers,
			...(method === 'PATCH' ? { 'Content-Type': 'application/merge-patch+json' } : {}),
		},
		method, data,
	})
	if (status) assert.equal(response.status(), status, method + ' ' + path)
	else assert.ok(response.ok(), method + ' ' + path + ' ' + response.status())
	if (response.status() === 204 || (!response.ok() && response.status() === status)) return
	return response.json()
}

const welcomeButton = (p) => p.getByRole('button', { name: /Dismiss tour tip|收起指南提示/ })
async function dismiss(p) {
	if (await welcomeButton(p).count()) await welcomeButton(p).first().click()
}

async function keyboardNavigation(p) {
	const catalog = base + '/projects'
	const shortcut = async () => {
		await p.keyboard.press('g')
		await p.keyboard.press('o')
	}
	await p.goto(catalog)
	const search = p.getByRole('searchbox', { name: 'Search projects' })
	await search.focus()
	await shortcut()
	await expect(search).toHaveValue('go')
	await expect(p).toHaveURL(catalog)
	await search.fill('')
	await search.blur()

	await p.keyboard.press('g')
	await p.keyboard.press('x')
	await p.keyboard.press('o')
	await expect(p).toHaveURL(catalog)
	await p.keyboard.press('g')
	await p.waitForTimeout(1100)
	await p.keyboard.press('o')
	await expect(p).toHaveURL(catalog)
	await p.keyboard.press('g')
	await p.evaluate(() => document.body.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })))
	await p.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', {
		key: 'o', isComposing: true, bubbles: true,
	})))
	await expect(p).toHaveURL(catalog)
	await p.keyboard.press('o')
	await expect(p).toHaveURL(catalog)

	await p.keyboard.press('Control+k')
	const palette = p.locator('dialog[open]')
	await expect(palette.getByRole('combobox')).toBeFocused()
	await shortcut()
	await expect(palette.getByRole('combobox')).toHaveValue('go')
	await expect(p).toHaveURL(catalog)
	await button(palette, 'Close').click()
	await expect(palette).toHaveCount(0)
	await p.keyboard.press('?')
	await expect(palette).toBeVisible()
	await p.keyboard.press('Escape')
	await expect(palette).toHaveCount(0)
	await shortcut()
	await expect(p).toHaveURL(base + '/')
	await p.goBack()
	await expect(p).toHaveURL(catalog)
	console.log('PASS', engine, 'workspace shortcut respects input, IME, timeout, intervening keys and dialogs; search and guides still open')
}

async function desktop(owner, project) {
	const { p } = owner
	const source = '/projects/' + project.id
	const agenda = p.locator('.agenda')
	const rows = agenda.locator('[data-agenda-id]')
	const today = button(agenda, 'Today')
	const overdue = button(agenda, 'Overdue')
	const all = button(agenda, 'All')
	const { tasks: [late, noon, , , , undated] } = await request(owner, source + '/tasks/bulk', { tasks: [
		{ title: 'Send late invoice', due_date: due(-2) },
		{ title: 'Call about permits', due_date: due(0) },
		{ title: 'Tomorrow follow-up', due_date: due(1) },
		{ title: 'Check the south field', due_date: due(3) },
		{ title: 'Book later review', due_date: due(15) },
		{ title: 'Undated reading' },
		{ title: 'Completed note', done: true, due_date: due(-3) },
	] })
	await p.reload()
	await expect(rows).toHaveCount(6)
	await expect(agenda.locator('h3')).toHaveText(['Overdue', 'Today', 'Tomorrow', 'Next 7 days', 'Later', 'Undated'])
	await expect(rows.locator('strong')).toHaveText([
		'Send late invoice', 'Call about permits', 'Tomorrow follow-up', 'Check the south field', 'Book later review', 'Undated reading',
	])
	await expect(agenda.locator('.count')).toHaveText('6')
	await expect(p).toHaveTitle(/Workspace/)
	await expect(agenda.getByRole('link', { name: 'Import projects' })).toHaveCount(0)
	await all.focus()
	await p.keyboard.press('ArrowRight')
	await expect(today).toBeFocused()
	await expect(today).toHaveAttribute('aria-pressed', 'false')
	await p.keyboard.press('Enter')
	await expect(rows.locator('strong')).toHaveText(['Call about permits'])
	await overdue.click()
	await expect(rows.locator('strong')).toHaveText(['Send late invoice'])
	await p.goto(base + '/')
	await expect(overdue).toHaveAttribute('aria-pressed', 'true')
	await expect(rows.locator('strong')).toHaveText(['Send late invoice'])
	await button(agenda, 'Mark done · Send late invoice').click()
	await expect(agenda.getByText('No overdue tasks', { exact: true })).toBeVisible()
	assert.equal((await request(owner, '/tasks/' + late.id)).done, true)

	await today.click()
	await expect(rows.locator('strong')).toHaveText(['Call about permits'])
	await button(agenda, 'Quick add task').click()
	const composer = p.locator('dialog').getByLabel('Task titles, one per line')
	await composer.fill('Purchase workshop supplies')
	await button(p, 'Preview tasks').click()
	await p.locator('dialog.drive-ui[open]').getByRole('button', { name: /^Create ·/ }).click()
	const receipt = agenda.locator('.confirmation')
	const taskLink = receipt.getByRole('link', { name: 'Purchase workshop supplies' })
	await expect(receipt.getByRole('status')).toContainText('Added 1 task')
	await expect(receipt.getByRole('status')).toContainText('New tasks are outside the current results')
	await expect(today).toHaveAttribute('aria-pressed', 'true')
	await expect(rows.locator('strong')).toHaveText(['Call about permits'])
	await expect(taskLink).toHaveAttribute('href', new RegExp(source + '/\\d+\\?task=\\d+$'))
	await button(receipt, 'Show all').focus()
	await p.keyboard.press('Enter')
	await expect(all).toHaveAttribute('aria-pressed', 'true')
	await expect(rows.locator('strong')).toContainText(['Purchase workshop supplies'])
	await expect(taskLink).toBeFocused()
	await expect(receipt.getByRole('status')).toHaveText('Added 1 task')

	const label = await request(owner, '/labels', { title: 'Field errands' })
	await request(owner, '/tasks/' + undated.id + '/labels', { label_id: label.id })
	await overdue.click()
	await p.goto(base + '/?labels=' + label.id)
	await expect(all).toHaveAttribute('aria-pressed', 'true')
	await expect(rows.locator('strong')).toHaveText(['Undated reading'])
	await today.click()
	await expect(agenda.getByText('No open tasks due today', { exact: true })).toBeVisible()
	await agenda.getByRole('link', { name: 'See upcoming tasks' }).click()
	await expect(p).toHaveURL(base + '/tasks/by/upcoming')

	await request(owner, source + '/tasks/bulk', { tasks: Array.from({ length: 49 }, (_, i) => ({
		title: 'Paged date ' + (i + 1), due_date: due(i + 9),
	})) })
	await request(owner, source + '/tasks', { title: 'Earlier timed arrival', due_date: due(0, 10) })
	await p.goto(base + '/?view=current')
	await expect(agenda.locator('.count')).toHaveText('56')
	await expect(rows.locator('strong').first()).toHaveText('Earlier timed arrival')
	await expect(rows.locator('strong').nth(1)).toHaveText(noon.title)
	await expect(rows.getByText('Purchase workshop supplies')).toHaveCount(0)
	const next = button(agenda, 'Next page')
	await next.focus()
	for (let page = 2; page <= 7; page++) {
		await p.keyboard.press('Enter')
		await expect(agenda.locator('footer [aria-live]')).toHaveText((page * 8 - 7) + '–' + (page * 8) + ' / 56')
		await expect(next).toBeFocused()
	}
	await expect(rows.locator('strong').nth(6)).toHaveText('Purchase workshop supplies')
	await expect(rows.locator('strong').last()).toHaveText('Undated reading')
	await p.screenshot({ path: join(folder, 'workspace-page-7.png') })

	const list = project.views.find(({ view_kind }) => view_kind === 'list')
	await p.goto(base + source + '/' + list.id)
	await expect(p.getByText(project.title, { exact: true }).first()).toBeVisible()
	await p.goto(base + '/')
	const recent = p.locator('.indexes .compact')
	await expect(recent.getByRole('heading', { name: 'Recent' })).toBeVisible()
	await expect(recent.locator('a.record[href^="' + source + '/"]')).toContainText(project.title)
	await expect(p.locator('a[href="/ai"]:visible').first()).toBeVisible()
	await p.locator('a[href="/projects/history"]:visible').first().click()
	await expect(p).toHaveURL(base + '/projects/history')
	console.log('PASS', engine, 'workspace grouping, saved tabs, scoped quick capture, focus, 56-result pagination, labels, empty upcoming link and shortcuts')
	await keyboardNavigation(p)
}

async function mobile(owner, project) {
	for (const width of [320, 390]) {
		const viewer = await account(width, 'workspace-viewer', width === 320 ? 568 : 844)
		const { p, ctx } = viewer
		trackNavigation(p, width)
		const zh = width === 320
		if (zh) await request(viewer, '/user/settings/general', { timezone: zone }, 'PATCH')
		await p.emulateMedia({ colorScheme: zh ? 'light' : 'dark', reducedMotion: 'reduce' })
		await p.goto(base + '/')
		const create = p.locator('main').getByRole('link', { name: zh ? /新建项目/ : /New project/ }).first()
		await expect(create).toHaveAttribute('href', '/projects/new')
		await expect(p.locator('.agenda').getByRole('link', { name: zh ? '导入项目' : 'Import projects' })).toBeVisible()
		const identity = button(p, zh ? '账户与显示' : 'Account and display')
		await identity.tap()
		const accountMenu = p.locator('dialog[open]')
		await accountMenu.getByLabel(zh ? '外观' : 'Theme').selectOption(zh ? 'light' : 'dark')
		await expect(p.locator('html')).toHaveAttribute('data-tone', zh ? 'light' : 'dark')
		await button(accountMenu, zh ? '关闭' : 'Close').tap()
		const welcome = p.locator('.desk .welcome')
		await expect(welcome).toBeVisible()
		const welcomeBounds = await welcome.boundingBox()
		const tourBounds = await welcome.locator('button.learn').boundingBox()
		assert.ok(welcomeBounds.x >= 0 && welcomeBounds.x + welcomeBounds.width <= width)
		assert.ok(tourBounds.width > welcomeBounds.width * 0.6 && tourBounds.height >= 44)
		await welcomeButton(p).tap()
		await expect(welcome).toHaveCount(0)
		const opener = button(p, zh ? '打开导航' : 'Open navigation')
		await opener.click()
		const drawer = p.locator('dialog[open]')
		await expect(drawer.locator('a[href="/"]')).toHaveAttribute('aria-current', 'page')
		await expect(drawer.locator('a[href="/tasks/by/upcoming"]')).toBeVisible()
		await p.keyboard.press('Escape')
		await expect(drawer).toHaveCount(0)
		await expect(opener).toBeFocused()
		assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)

		await request(owner, '/projects/' + project.id + '/users', { username: 'workspace-viewer', permission: 0 })
		const scoped = base + '/?station=' + project.id + '&view=today'
		await p.goto(zh ? scoped : base + '/?view=today')
		const agenda = p.locator('.agenda')
		await expect(agenda.getByText('Call about permits', { exact: true })).toBeVisible()
		await expect(agenda.locator('button.finish')).toHaveCount(0)
		await expect(button(agenda, zh ? '快速添加任务' : 'Quick add task')).toHaveCount(0)
		await p.screenshot({ path: join(folder, 'workspace-read-only-' + width + '.png') })
		await request(owner, '/projects/' + project.id + '/users/workspace-viewer', undefined, 'DELETE', 204)
		if (zh) await p.reload()
		else await p.locator('.terrain').getByRole('button', { name: new RegExp(project.title) }).tap()
		await expect(agenda.getByText(zh ? '这个项目已不在地图上。' : 'This project is no longer on the map.')).toBeVisible()
		await expect(agenda.getByText('Call about permits', { exact: true })).toHaveCount(0)
		await expect(p.locator('.desk')).not.toContainText(project.title)
		await ctx.close()
		console.log('PASS', engine, width, 'mobile drawer Escape restores focus, projectless actions, read-only share and revoked workspace route')
	}
}

try {
	const owner = await account(1366, 'workspace-owner', 920)
	const { p } = owner
	trackNavigation(p, 1366)
	await request(owner, '/user/settings/general', { timezone: zone }, 'PATCH')
	await p.goto(base + '/')
	await expect(p.locator('.agenda').getByRole('link', { name: 'Import projects' })).toBeVisible()
	await dismiss(p)
	const current = await request(owner, '/user')
	const project = await request(owner, '/projects/' + current.settings.default_project_id)
	await request(owner, '/projects/' + project.id + '/tasks', { title: 'Completed import control', done: true })
	const emptyCheck = p.waitForResponse((response) => {
		const url = new URL(response.url())
		return url.pathname === '/api/v2/tasks' && url.searchParams.get('per_page') === '1' && response.ok()
	})
	await p.reload()
	assert.equal((await (await emptyCheck).json()).items[0].done, true)
	await expect(p.locator('.agenda').getByText('No open tasks', { exact: true })).toBeVisible()
	await expect(p.locator('.agenda').getByRole('link', { name: 'Import projects' })).toHaveCount(0)
	await desktop(owner, project)
	await mobile(owner, project)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
