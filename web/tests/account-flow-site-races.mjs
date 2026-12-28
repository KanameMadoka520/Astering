import assert from 'node:assert/strict'

export async function accountRaces({
	origin,
	limited,
	version,
	actor,
	shot,
	press,
	rows,
	labels,
	expect,
	site,
	adminApi,
	member,
	zh,
}) {
	assert.match(limited, /^http:\/\/127\.0\.0\.1:\d+$/)
	assert.notEqual(limited, origin)
	const legacy = version === 'legacy'
	const operator = await actor('mapper')
	const owner = await actor(member)
	const page = operator.page
	const target = adminApi + '/' + owner.user.id
	const statusPath = '/api/v2' + target + '/status'
	const eventsPath = '/api/v2' + adminApi + '/events'
	await page.goto(origin + site)
	const row = rows(page).filter({ hasText: member })
	try {
		await expect(row).toBeVisible()
	} catch {
		const route = new URL(page.url()).pathname
		const state = (await page.getByRole('main').ariaSnapshot()).split('\n').slice(0, 6).join('\n')
		console.log(version, 'initial read did not load at', route, state)
		// At this point no writes have run. Recover once from a disposable-network interruption.
		await page.goto(origin + site)
		await expect(row).toBeVisible()
	}
	await press(row, labels.buttons[0]).click()
	const dialog = page.getByRole('dialog')
	const field = dialog.locator('input').first()
	const reason = dialog.locator('textarea')
	const draftReason = 'Uncommitted second operator draft'
	await field.fill(member)
	await reason.fill(draftReason)

	// Hold only the network request. A second operator request changes the account
	// on the same isolated service before the older form submits its expected state.
	const release = Promise.withResolvers()
	let posts = 0
	page.on('request', (req) => {
		if (req.method() === 'POST' && new URL(req.url()).pathname === statusPath) posts++
	})
	await page.route(
		(url) => url.pathname === statusPath,
		async (route) => {
			await release.promise
			return route.continue()
		},
		{ times: 1 },
	)
	const started = page.waitForRequest(
		(req) => req.method() === 'POST' && new URL(req.url()).pathname === statusPath,
		{ timeout: 12_000 },
	)
	void started.catch(() => {})
	const staleReply = page.waitForResponse(
		(res) => res.request().method() === 'POST' && new URL(res.url()).pathname === statusPath,
	)
	void staleReply.catch(() => {})
	try {
		await field.press('Enter')
		await started
		await expect(field).toBeFocused()
		await expect(field).toHaveAttribute('readonly', '')
		await field.press('Enter')
		await page.keyboard.press('Escape')
		await expect(dialog).toHaveCount(1)
		assert.equal(posts, 1)
		const newer = await operator.call(target + '/status', {
			status: 2,
			expected_status: 0,
			confirm_username: member,
			reason: 'Another operator suspended the account',
		})
		assert.equal(newer.status(), 200)
	} finally {
		release.resolve()
	}
	assert.equal((await staleReply).status(), 409)
	await expect(dialog.getByRole('alert')).toBeVisible()
	await expect(field).toBeFocused()
	await expect(field).toHaveValue(member)
	await expect(reason).toHaveValue(draftReason)
	assert.equal(posts, 1)
	await shot(page, '01-stale-write')
	if (legacy) {
		await press(dialog, labels.cancel).click()
		await press(page, zh ? '刷新快照' : 'Refresh snapshot').click()
	} else await press(dialog, zh ? '返回核对' : 'Review list').click()
	const enable = press(row, labels.buttons[1])
	await enable.waitFor()
	assert.equal((await owner.call('/user')).status(), 401)

	await enable.click()
	await field.fill(member)
	await reason.fill('Enable for audit pagination')
	const enableReply = page.waitForResponse(
		(res) => res.request().method() === 'POST' && new URL(res.url()).pathname === statusPath,
	)
	void enableReply.catch(() => {})
	await press(dialog, labels.confirm[1]).click()
	assert.equal((await enableReply).status(), 200)
	await expect(dialog).toHaveCount(0)
	const receipt = page.locator(legacy ? '.message.success' : '.mg-safe[role=status]')
	await expect(receipt).toContainText(legacy ? member : `#${owner.user.id}`)
	for (let i = 0; i < 25; i++) {
		const event = await operator.call(target + '/revoke-access', {
			confirm_username: member,
			reason: 'Audit pagination witness ' + String(i).padStart(2, '0'),
		})
		assert.equal(event.status(), 200)
	}
	const logRows = page.locator(legacy ? '.account-events li' : '.mg-items article')
	await press(page, labels.audit).click()
	await expect(logRows).toHaveCount(legacy ? 25 : 20)
	await expect(logRows.first()).toContainText('Audit pagination witness 24')
	const auditPages = legacy ? page.locator('.account-event-pages') : page
	const next = press(auditPages, legacy ? (zh ? '下一页' : 'Next') : zh ? '下一页' : 'Next page')
	const previous = press(auditPages, legacy ? (zh ? '上一页' : 'Previous') : zh ? '上一页' : 'Previous page')
	const auditRelease = Promise.withResolvers()
	await page.route(
		(url) => url.pathname === eventsPath && url.searchParams.get('page') === '2',
		async (route) => {
			await auditRelease.promise
			return route.continue()
		},
		{ times: 1 },
	)
	const auditStarted = page.waitForRequest(
		(req) => {
			const url = new URL(req.url())
			return url.pathname === eventsPath && url.searchParams.get('page') === '2'
		},
		{ timeout: 12_000 },
	)
	void auditStarted.catch(() => {})
	try {
		await next.focus()
		await next.press('Enter')
		await auditStarted
		await expect(next).toBeFocused()
		await expect(next).toBeDisabled()
		await expect(logRows).toHaveCount(0)
		await shot(page, '02-audit-read-pending')
	} finally {
		auditRelease.resolve()
	}
	await expect(logRows).toContainText(['Another operator suspended the account'])
	await expect(next).toBeFocused()
	await expect(next).toBeDisabled()
	await expect(page.getByText(draftReason, { exact: true })).toHaveCount(0)
	await shot(page, '03-audit-last-page')

	let restrictedStatus
	await page.route(
		(url) => url.pathname === eventsPath && url.searchParams.get('page') === '1',
		async (route) => {
			const path = new URL(route.request().url())
			const response = await route.fetch({ url: limited + path.pathname + path.search, maxRedirects: 0 })
			restrictedStatus = response.status()
			await route.fulfill({ response })
		},
		{ times: 1 },
	)
	await previous.press('Enter')
	await expect(
		page.getByRole('alert').filter({
			hasText:
				/super administrator|unavailable for this account or site|超级管理员|管理权限|此账号不能使用这个功能/i,
		}),
	).toBeVisible()
	assert.equal(restrictedStatus, 403)
	await expect(logRows).toHaveCount(0)
	await expect(rows(page)).toHaveCount(0)
	await expect(dialog).toHaveCount(0)
	await expect(receipt).toHaveCount(0)
	await shot(page, '04-audit-real-denial')
	await owner.context.close()
	await operator.context.close()
	console.log(
		version,
		'PASS actual competing status 409, one submission, preserved keyboard focus, real audit pages and denial',
	)
}
