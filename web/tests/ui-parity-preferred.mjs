import { base, api, account, browser, project, errors, folder, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

const root = '/projects/' + project
const settings = '/user/settings/general'
const select = (p) => p.getByRole('combobox', { name: 'Project view', exact: true }).first()
const button = (p, name) => p.getByRole('button', { name, exact: true })

async function request(actor, path, body, method = body ? 'POST' : 'GET', code) {
	const res = await actor.ctx.request.fetch(api + path, { headers: actor.headers, method, data: body })
	if (code) assert.equal(res.status(), code, method + ' ' + path)
	else assert.ok(res.ok(), method + ' ' + path + ' ' + res.status())
	return res.status() === 204 ? undefined : res.json()
}

async function preference(actor, name, value) {
	const { p } = actor
	await p.goto(base + settings)
	if (name === 'Default view') await p.getByRole('combobox', { name, exact: true }).selectOption(value)
	else {
		await p.getByText('Advanced display and quick entry', { exact: true }).click()
		await p.getByRole('checkbox', { name, exact: true }).setChecked(value)
	}
	await button(p, 'Save').click()
	await expect(p.getByText('Changes saved.', { exact: true })).toBeVisible()
}

async function verifyDefault(writer, reader, projects) {
	const { p } = writer
	const { views } = await request(writer, root)
	const available = Object.fromEntries(views.map((v) => [v.view_kind, v.id]))
	await preference(writer, 'Default view', 'table')
	assert.equal((await request(writer, '/user')).settings.frontend_settings.default_view, 'table')
	await p.goto(base + root)
	await expect(select(p)).toHaveValue(String(available.table))
	await p.goto(base + root + '/' + available.kanban)
	await expect(select(p)).toHaveValue(String(available.kanban))
	await p.goto(base + '/projects')
	await p.locator('a.record[href="' + root + '/' + available.table + '"]').click()
	await expect(select(p)).toHaveValue(String(available.table))
	await p.reload()
	await expect(select(p)).toHaveValue(String(available.table))

	await preference(reader, 'Default view', 'gantt')
	await reader.p.goto(base + root)
	await expect(select(reader.p)).toHaveValue(String(available.gantt))
	await p.goto(base + root)
	await expect(select(p)).toHaveValue(String(available.table))
	const alternate = '/projects/' + projects[0].id
	const before = await request(writer, alternate)
	await request(
		writer,
		alternate + '/views/' + before.views.find((v) => v.view_kind === 'table').id,
		undefined,
		'DELETE',
	)
	const remaining = await request(writer, alternate)
	await p.goto(base + alternate)
	await expect(select(p)).toHaveValue(String(remaining.views[0].id))
	await reader.p.goto(base + alternate)
	await expect(
		reader.p.getByText('Page not found or unavailable for this account.', { exact: true }),
	).toBeVisible()
	console.log(
		'PASS',
		engine,
		'saved default per account, catalog link and reload, explicit deep link, missing-kind fallback and access',
	)
}

async function verifyRecent(writer, reader, projects) {
	const { p } = writer
	const library = p
		.locator('section.compact')
		.filter({ has: p.getByRole('heading', { name: 'Project index', exact: true }) })
	const recent = p
		.locator('section.compact')
		.filter({ has: p.getByRole('heading', { name: 'Recent', exact: true }) })
	const recentButton = button(library, 'Recent')
	for (const project of projects) {
		await p.goto(base + '/projects/' + project.id)
		await expect(select(p)).toBeVisible()
	}
	await p.goto(base + '/')
	await recentButton.click()
	await expect(recent.locator('a.record')).toHaveCount(6)
	for (const [index, project] of projects.slice(1).reverse().entries())
		await expect(recent.locator('a.record').nth(index)).toContainText(project.title)
	await p.screenshot({ path: folder + '/six-recent-projects.png' })
	await preference(writer, 'Show recently viewed', false)
	await p.goto(base + '/projects/' + projects[0].id)
	await expect(select(p)).toBeVisible()
	await p.goto(base + '/')
	await expect(library).toBeVisible()
	await expect(recentButton).toHaveCount(0)
	await preference(writer, 'Show recently viewed', true)
	await p.goto(base + '/projects/' + projects[0].id)
	await expect(select(p)).toBeVisible()
	await p.goto(base + '/')
	await recentButton.click()
	await expect(recent.locator('a.record')).toHaveCount(1)
	await expect(recent.locator('a.record')).toContainText(projects[0].title)

	await reader.p.goto(base + '/')
	const otherIndex = reader.p
		.locator('section.compact')
		.filter({ has: reader.p.getByRole('heading', { name: 'Project index', exact: true }) })
	await button(otherIndex, 'Recent').click()
	const otherRecent = reader.p
		.locator('section.compact')
		.filter({ has: reader.p.getByRole('heading', { name: 'Recent', exact: true }) })
	await expect(otherRecent.locator('a.record')).toHaveCount(1)
	await expect(otherRecent.locator('a.record')).toContainText('North ridge')
	console.log(
		'PASS',
		engine,
		'six ordered recent projects, disabled and enabled preference, distinct accounts',
	)
}

try {
	const writer = await account(1366, 'mapper', 910)
	const reader = await account(390, 'visitor', 910)
	const projects = []
	for (let index = 1; index <= 7; index++)
		projects.push(await request(writer, '/projects', { title: 'Recent field project ' + index }))
	await verifyDefault(writer, reader, projects)
	await verifyRecent(writer, reader, projects)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
