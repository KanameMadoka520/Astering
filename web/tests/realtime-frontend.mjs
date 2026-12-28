import assert from 'node:assert/strict'
import { button, expect, legacy, log, pathOf, step, witness } from './realtime-fixture.mjs'

await witness(async (actor) => {
	const owner = await actor('mapper')
	const reader = await actor('reader', 390)
	const { page } = reader
	const teamName = 'Realtime workbench team'
	const projectName = 'Realtime workbench shared project'
	const team = await owner.json('/teams', { name: teamName })
	const project = await owner.json('/projects', { title: projectName })
	const projectPath = '/projects/' + project.id
	await owner.json(projectPath + '/teams', { team_id: team.id, permission: 0 })
	const denied = await reader.request(projectPath)
	assert.ok([403, 404].includes(denied.status()))

	step('incoming-team-invite')
	const bell = page.locator(legacy ? '.notifications .trigger-button' : '.bell')
	const badge = bell.locator(legacy ? '.unread-indicator' : 'b')
	const listing = page.locator(
		legacy
			? '.notifications-list'
			: '[role="dialog"][aria-label="Notifications"], dialog[aria-label="Notifications"]',
	)
	const projects = []
	page.on('request', (request) => {
		if (request.method() === 'GET' && pathOf(request) === '/projects') projects.push(performance.now())
	})
	await reader.visit('/', bell)
	await reader.ready()
	await expect(badge).toHaveCount(0)
	await page.waitForTimeout(300)
	projects.length = 0
	const refreshed = page.waitForResponse(
		(response) =>
			response.request().method() === 'GET' && pathOf(response) === '/projects' && response.status() === 200,
	)
	void refreshed.catch(() => {})
	const started = performance.now()
	await owner.json(`/teams/${team.id}/members`, { username: 'reader' })
	await expect
		.poll(() => reader.pushes.filter((entry) => entry.event === 'notification.created').length)
		.toBe(1)
	await expect(badge).toBeVisible()
	const badgeDelay = Math.round(performance.now() - started)
	await bell.click()
	await expect(listing.getByText(teamName, { exact: false }).first()).toBeVisible()
	await reader.shot('team-invitation-390')
	await reader.samePage()
	const rechecked = await reader.request(projectPath)
	assert.equal(rechecked.status(), 200)
	await expect.poll(() => projects.length).toBe(1)
	const directory = await (await refreshed).json()
	assert.ok((directory.items ?? directory).some(({ id }) => id === project.id))
	log(
		`One real invitation appeared with its unread badge and tray at ${badgeDelay} ms; project-list GETs after the invite: ${projects.length}`,
	)
	if (legacy) await bell.click()
	else await page.keyboard.press('Escape')
	await expect(listing).toBeHidden()

	step('quit-closes-the-own-socket')
	if (legacy) {
		await page.locator('.navbar .username-dropdown-trigger').click()
		await page.locator('.navbar .dropdown-item').filter({ hasText: 'Logout' }).click()
	} else {
		await button(page, 'Account and display').click()
		await button(page, 'Sign out').click()
	}
	if (legacy) await expect(page).toHaveURL(/\/login(?:\?|$)/)
	else await expect(page.locator('input[autocomplete="username"]')).toBeVisible()
	await expect(bell).toHaveCount(0)
	await expect.poll(() => reader.connections.filter((socket) => !socket.closed).length).toBe(0)
	const after = await owner.json('/teams', { name: 'Invitation after sign-out' })
	await owner.json(`/teams/${after.id}/members`, { username: 'reader' })
	await page.waitForTimeout(1300)
	assert.equal(reader.pushes.filter((entry) => entry.event === 'notification.created').length, 1)
	assert.equal(reader.connections.filter((socket) => socket.authorized).length, 1)
	log(
		'Logout removed the bell and closed the authenticated socket. An invitation after logout did not reach that page.',
	)
})
