import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function exportAccess(owner, { legacy, actor, button, entry, expect, shot, visit, output }) {
	const member = await actor('reader', 320, 844)
	const team = await owner.call('/teams', { name: 'Hydrology desk' }, 'POST', [200, 201])
	const roster = '/teams/' + team.id + '/members'
	await owner.request(roster, { username: 'reader' }, 'POST', [200, 201])
	const space = await owner.call('/compass/spaces', { title: 'Gauge reports', team_id: team.id }, 'POST', 201)
	const shelf = '/compass/spaces/' + space.id
	const fixtures = []
	for (let index = 1; index <= 53; index++) {
		fixtures.push(
			await entry(owner, space, {
				title: 'Gauge report ' + String(index).padStart(2, '0'),
				content: '<p>Independent station measurement ' + index + '.</p>',
				state: index % 4 === 0 ? 'archived' : 'active',
			}),
		)
	}
	await entry(owner, space, { title: 'Withdrawn station material', state: 'trashed' })
	const { page } = member
	const trigger = legacy
		? button(page.getByRole('group', { name: 'Space actions' }), 'Export')
		: button(page, 'Export space')
	const dialog = page.getByRole('dialog', { name: legacy ? 'Export this space' : 'Export space' })
	const chooseMarkdown = async () => {
		await trigger.tap()
		if (!legacy) await dialog.getByRole('checkbox', { name: 'Include images in a ZIP' }).uncheck()
	}
	const downloads = []
	const pages = []
	const details = []
	const writes = []
	let reading = false
	page.on('download', (download) => downloads.push(download.suggestedFilename()))
	page.on('request', (request) => {
		const { pathname, searchParams } = new URL(request.url())
		if (pathname.startsWith('/api/v2/compass/') && request.method() !== 'GET') writes.push(request.method())
		if (reading && pathname === '/api/v2' + shelf + '/entries' && searchParams.get('state') === 'all')
			pages.push(Number(searchParams.get('page') ?? 1))
		if (reading && /^\/api\/v2\/compass\/entries\/\d+$/.test(pathname)) details.push(pathname)
	})
	await visit(page, shelf)
	await chooseMarkdown()
	reading = true
	const [download] = await Promise.all([
		page.waitForEvent('download'),
		button(dialog, legacy ? 'Start export' : 'Download Markdown').tap(),
	])
	reading = false
	assert.equal(download.suggestedFilename(), 'Gauge reports.md')
	assert.equal(new Set(details).size, fixtures.length)
	assert.ok(pages.includes(2), 'the library reads more than one authenticated result page')
	const file = join(output, download.suggestedFilename())
	await download.saveAs(file)
	const markdown = await readFile(file, 'utf8')
	for (const [index, fixture] of fixtures.entries()) {
		assert.ok(markdown.includes('\n## ' + fixture.title + '\n'))
		assert.ok(markdown.includes('Independent station measurement ' + (index + 1) + '.'))
	}
	assert.doesNotMatch(markdown, /Withdrawn station material/)
	await shot(page, '320-team-library-export-complete')
	if (legacy) await button(dialog.getByRole('contentinfo'), 'Close').tap()
	await expect(dialog).toHaveCount(0)

	// Hold the final valid detail response before revocation. Same-account
	// request fixtures use the real server, and no browser write is replayed.
	const release = Promise.withResolvers()
	const match = (url) => /^\/api\/v2\/compass\/entries\/\d+$/.test(url.pathname)
	let detailCount = 0
	let heldStatus
	const interceptor = async (route) => {
		if (route.request().method() !== 'GET' || ++detailCount !== fixtures.length) return route.continue()
		const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 })
		heldStatus = response.status()
		await release.promise
		await route.fulfill({ response }).catch(() => undefined)
	}
	await page.route(match, interceptor)
	try {
		await chooseMarkdown()
		await button(dialog, legacy ? 'Start export' : 'Download Markdown').tap()
		await expect.poll(() => heldStatus).toBe(200)
		await owner.request(roster + '/reader', undefined, 'DELETE', [200, 204])
		const access = await member.request(shelf, undefined, 'GET', [403, 404])
		assert.ok([403, 404].includes(access.status()))
		release.resolve()
		if (legacy) {
			await expect(
				dialog.getByText(`Saved “Gauge reports.md” with ${fixtures.length} entries.`),
			).toBeVisible()
			assert.deepEqual(downloads, ['Gauge reports.md', 'Gauge reports.md'])
		} else {
			await expect(
				page.getByRole('heading', { name: 'This page is unavailable to this account.' }),
			).toBeVisible()
			await expect(dialog).toHaveCount(0)
			assert.deepEqual(downloads, ['Gauge reports.md'])
		}
		await shot(page, '320-team-library-export-after-revocation')
		await visit(page, shelf)
		await expect(page.getByText(space.title, { exact: true })).toHaveCount(0)
		assert.deepEqual(writes, [])
		assert.deepEqual(member.errors, [])
		console.log('export after membership removal', { pages, detailCount, downloads: downloads.length })
	} finally {
		release.resolve()
		await page.unroute(match, interceptor)
		await member.context.close()
		await owner.context.close()
	}
}
