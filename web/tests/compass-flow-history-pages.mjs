import assert from 'node:assert/strict'

export async function historyPages(owner, { legacy, button, entry, expect, shot, visit }) {
	const { page } = owner
	const space = await owner.call('/compass/spaces', { title: 'Seasonal observation book' }, 'POST', 201)
	const first = await entry(owner, space, {
		title: 'The first survey',
		content: '<p>The first survey focused on the lighthouse.</p>',
	})
	const path = '/compass/entries/' + first.id
	const endpoint = path + '/revisions'
	const cap = legacy ? (await owner.call(endpoint)).per_page : 24
	assert.ok(Number.isInteger(cap) && cap >= 1 && cap <= 100)
	let current = first
	for (let revision = 2; revision <= cap + 2; revision++)
		current = await owner.call(path, { ...current, title: 'Survey revision ' + revision }, 'PUT')
	assert.equal(current.revision, cap + 2)
	const index = page.getByRole('region', { name: 'Saved versions', exact: true })
	const links = index.locator('a[href*="revision="]')
	let browserWrites = 0
	page.on('request', (request) => {
		if (new URL(request.url()).pathname.startsWith('/api/v2' + path) && request.method() !== 'GET')
			browserWrites++
	})
	await visit(page, path + '/history')
	await expect(links).toHaveCount(cap)
	await expect(links.first()).toHaveAttribute('href', new RegExp(`[?&]revision=${current.revision}(?:&|$)`))
	await expect(links.first()).toContainText(legacy ? `Version ${current.revision}` : current.title)
	await expect(links.last()).toContainText('Survey revision 3')
	await expect(links.filter({ hasText: first.title })).toHaveCount(0)
	await shot(page, '390-history-first-of-two-pages')

	let failed = 0
	const onlyPageTwo = (url) => url.pathname === '/api/v2' + endpoint && url.searchParams.get('page') === '2'
	const unavailable = async (route) => {
		failed++
		return route.fulfill({ status: 503, contentType: 'application/problem+json', body: '{}' })
	}
	await page.route(onlyPageTwo, unavailable)
	const next = legacy ? index.getByRole('link', { name: 'Next', exact: true }) : button(index, 'Next')
	await next.tap()
	await expect(page).toHaveURL(/[?&]page=2$/)
	const retry = button(index, 'Retry')
	await expect(retry).toBeVisible()
	await expect(links.filter({ hasText: first.title })).toHaveCount(0)
	await shot(page, '390-history-second-page-read-failed')
	await page.unroute(onlyPageTwo, unavailable)
	await retry.tap()
	await expect(links).toHaveCount(2)
	await expect(links.first()).toContainText('Survey revision 2')
	await expect(links.last()).toContainText(first.title)
	await expect(links.filter({ hasText: current.title })).toHaveCount(0)
	assert.ok(failed >= 1)
	await links.last().tap()
	await expect(page).toHaveURL(/[?&]revision=1(?:&|$)/)
	await expect(page).toHaveURL(/[?&]page=2(?:&|$)/)
	const snapshot = page.getByRole('region', { name: 'Version 1', exact: true })
	await expect(snapshot).toContainText('The first survey focused on the lighthouse.')
	await expect(snapshot.getByRole('heading', { name: 'Version 1', exact: true })).toBeFocused()
	await shot(page, '390-history-oldest-revision-from-page-two')
	await page.getByRole('link', { name: 'Back to the list', exact: true }).tap()
	await expect(page).toHaveURL(/[?&]page=2$/)
	await expect(links).toHaveCount(2)
	await expect(index.getByRole('heading', { name: 'Saved versions', exact: true })).toBeFocused()
	assert.equal(browserWrites, 0)
	assert.equal((await owner.call(path)).revision, current.revision)
	assert.deepEqual(owner.errors, [])
	console.log('PASS oldest and newest across real history pages, manual recovery, focus and no writes', {
		cap,
		failed,
	})
}
