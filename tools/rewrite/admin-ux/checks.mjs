import assert from 'node:assert/strict'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'
const {
	LAB_DATABASE,
	LAB_LOGIN,
	ENGINE,
	ADMIN_EVIDENCE: out,
	LAB_ORIGIN: base,
	LAB_LIMITED: limited,
	BROWSER_PATH,
	ADMIN_UID,
	MEMBER_UID,
	REVIEWER_UID,
} = process.env
assert.ok(out && LAB_LOGIN)
for (const url of [base, limited]) assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.match(LAB_DATABASE, /^rehearsal_[0-9a-f]{12}_b$/)
const expect = baseExpect.configure({ timeout: 11000 })
const browser = await { chromium, firefox, webkit }[ENGINE].launch({
	executablePath: BROWSER_PATH,
})
const errors = []
const btn = (loc, name) => loc.getByRole('button', { name, exact: true })
const accounts = '/user/settings/accounts'
const api = base + '/api/v2'
const list = '/system/accounts'
const matches = (path) => (url) => url.origin === base && url.pathname === '/api/v2' + path
const confirmBox = (p) => p.locator('dialog[open]')
async function open(user, path, width, uid) {
	const en = !!uid
	const p = await browser.newPage({
		locale: en ? 'en-US' : 'zh-CN',
		viewport: { width, height: width > 500 ? 880 : 700 },
		isMobile: ENGINE !== 'firefox' && width < 500,
		hasTouch: width < 500,
		serviceWorkers: 'block',
	})
	p.setDefaultTimeout(11000)
	p.on('pageerror', (e) => errors.push(e.name))
	await p.route('**/*', (r) => {
		const u = new URL(r.request().url())
		if (u.origin === base && !u.pathname.startsWith('/api/v2/admin/')) return r.continue()
		errors.push('foreign or unlicensed request')
		return r.abort()
	})
	if (uid)
		await p.addInitScript((id) => {
			for (const lang of ['auto', 'en', 'zh-CN'])
				localStorage.setItem('astering.ui.person.' + id + '.lang.' + lang, 'en')
			for (const theme of ['auto', 'light', 'dark', 'stars'])
				localStorage.setItem('astering.ui.person.' + id + '.theme.' + theme, 'stars')
		}, uid)
	await p.goto(base + path)
	await p.locator('input[autocomplete=username]').fill(user)
	await p.locator('#password').fill(LAB_LOGIN)
	await p.locator('button[type=submit]').click()
	return p
}
async function shot(p, label) {
	const file = p.viewportSize().width + '-' + label
	assert.equal(await p.locator('input[type=password]:visible').count(), 0)
	const over = await p
		.locator('html,dialog[open],.sharing-sheet,.sharing-record,.mg-console,article:visible')
		.evaluateAll((nodes) =>
			nodes
				.filter((n) => n.scrollWidth > n.clientWidth + 1)
				.map((n) => [n.nodeName, n.scrollWidth, n.clientWidth]),
		)
	await p.screenshot({ path: out + '/' + file + '.png' })
	assert.deepEqual(over, [], file)
}
async function hold(p, path) {
	const start = Promise.withResolvers(),
		end = Promise.withResolvers()
	await p.route(
		matches(path),
		async (r) => {
			start.resolve()
			await end.promise
			return r.continue()
		},
		{ times: 1 },
	)
	const timeout = setTimeout(() => {
		end.resolve()
		start.reject(new Error('gate ' + path))
	}, 12000)
	return {
		started: start.promise,
		release: () => {
			clearTimeout(timeout)
			end.resolve()
		},
	}
}
async function restricted(p, path, status = 403) {
	await p.route(
		matches(path),
		async (r) => {
			const response = await r.fetch({
				url: r.request().url().replace(base, limited),
				maxRedirects: 0,
			})
			if (response.status() !== status) errors.push('expected denied ' + response.status())
			return r.fulfill({ response })
		},
		{ times: 1 },
	)
}
async function go(p, path) {
	await p.evaluate((path) => {
		history.pushState(history.state, '', path)
		dispatchEvent(new PopStateEvent('popstate'))
	}, path)
}
async function focusChange(p, visible) {
	await p.evaluate((v) => {
		Object.defineProperty(document, 'visibilityState', {
			configurable: true,
			value: v ? 'visible' : 'hidden',
		})
		document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
		// Native transitions during a real reload must use the browser's own visibility.
		if (v) delete document.visibilityState
	}, visible)
}
async function ready() {
	const p = await open('mapper', '/user/settings/general', 320, ADMIN_UID)
	const link = p.locator('a[href="' + accounts + '"]:visible').first()
	await link.waitFor()
	const first = await hold(p, list + '/access')
	let reads = 0
	p.on('request', (r) => {
		if (matches(list)(new URL(r.url()))) reads++
	})
	await link.click()
	await first.started
	await expect(p.locator('.mg-console article,.mg-console input')).toHaveCount(0)
	assert.equal(reads, 0)
	first.release()
	const pane = p.locator('.mg-console')
	const search = pane.getByRole('searchbox')
	await search.fill('visitor')
	await btn(pane, 'Apply filters').click()
	const row = pane.locator('article').filter({ hasText: '@visitor' })
	await btn(row, 'Disable').waitFor()
	await shot(p, 'accounts')
	await btn(row, 'Disable').click()
	const box = confirmBox(p),
		reason = box.locator('textarea'),
		field = box.locator('input')
	await reason.fill('Access review')
	await field.fill('visitor')
	await shot(p, 'confirm')
	return { p, pane, row, box, reason, field, search }
}
async function admin(visitor) {
	const peer = await open('visitor', '/user/settings/usage', 390, MEMBER_UID)
	const peerPane = peer.locator('.mg-console')
	await btn(peerPane, 'Check again').waitFor()
	await focusChange(peer, false)
	await focusChange(peer, true)
	await expect(btn(peerPane, 'Check again')).toBeEnabled()
	const { p, pane, row, box, reason, field, search } = await ready()
	const submit = btn(box, 'Disable account')
	const opener = btn(row, 'Disable')
	const status = list + '/' + MEMBER_UID + '/status'
	const denied = async () => {
		await btn(pane, 'Check again').waitFor()
		await expect(pane.locator('article,input,dialog,.mg-safe')).toHaveCount(0)
		await expect(pane).not.toContainText('@visitor')
		await expect(pane).not.toContainText('Archive #')
	}
	await p.keyboard.press('Escape')
	await expect(opener).toBeFocused()
	await opener.press('Enter')
	await expect(reason).toBeFocused()
	await reason.fill('Access review')
	await field.fill('Visitor')
	await expect(submit).toBeDisabled()
	await field.fill('visitor')
	await reason.evaluate((n) => {
		n.focus()
		n.setSelectionRange(3, 7)
	})
	const gate = await hold(p, list + '/access')
	await focusChange(p, false)
	await focusChange(p, true)
	await gate.started
	await expect(submit).toBeDisabled()
	await expect(reason).toBeFocused()
	assert.deepEqual(await reason.evaluate((n) => [n.selectionStart, n.selectionEnd]), [3, 7])
	await shot(p, 'recheck')
	gate.release()
	await expect(submit).toBeEnabled()
	console.log('PASS dialog cancellation, exact name, access recheck, caret')
	let writes = 0
	p.on('request', (r) => {
		if (r.url() === api + status) writes++
	})
	await p.route(matches(status), (r) => r.abort('failed'), { times: 1 })
	await field.press('Enter')
	await box.getByRole('alert').waitFor()
	await expect(field).toBeFocused()
	await expect(field).toBeEditable()
	await expect(field).toHaveValue('visitor')
	await expect(reason).toHaveValue('Access review')
	await expect(submit).toBeDisabled()
	await field.press('Enter')
	assert.equal(writes, 1)
	await shot(p, 'lost-write')
	await btn(box, 'Review list').click()
	await opener.click()
	await reason.fill('Access review')
	await field.fill('visitor')
	const write = await hold(p, status)
	await field.press('Enter')
	await write.started
	await expect(field).toBeFocused()
	await expect(field).toBeEnabled()
	await expect(field).not.toBeEditable()
	await expect(reason).not.toBeEditable()
	await p.keyboard.press('Escape')
	await expect(box).toBeVisible()
	await field.press('Enter')
	const read = await hold(p, list)
	write.release()
	await read.started
	await expect(box).toHaveCount(0)
	await expect(pane.locator('.mg-safe')).toContainText('Updated account')
	await expect(pane.locator('.mg-safe')).toContainText('Revoked 2 sessions')
	await expect(pane.locator('.mg-safe')).toBeInViewport({ ratio: 0.95 })
	await expect(pane.locator('article')).toHaveCount(0)
	await expect(search).toBeFocused()
	assert.equal(writes, 2)
	await shot(p, 'receipt')
	await search.press('Tab')
	read.release()
	await btn(row, 'Enable').waitFor()
	await expect(search).not.toBeFocused()
	await row.scrollIntoViewIfNeeded()
	await shot(p, 'disabled')
	const revoked = visitor.waitForResponse((r) => r.url().startsWith(api + '/') && r.status() === 401)
	await btn(visitor.locator('.mg-console'), 'Check again').click()
	await revoked
	await visitor.locator('input[autocomplete=username]').waitFor()
	await expect(visitor.locator('.mg-console,.sharing-ui')).toHaveCount(0)
	await visitor.close()
	await peer.reload()
	await peer.locator('input[autocomplete=username]').waitFor()
	await expect(peerPane).toHaveCount(0)
	await peer.close()
	console.log('PASS two independent sessions revoked, 401 and full reload both return to sign-in')
	console.log(
		'PASS failed write retained, duplicate blocked, receipt before read, stale controls absent, focus retained',
	)
	await btn(row, 'Enable').click()
	await field.fill('visitor')
	await btn(box, 'Enable account').click()
	await opener.waitFor()
	await btn(row, 'Revoke access').click()
	await reason.fill('Revoke after test')
	await field.fill('visitor')
	await btn(box, 'Revoke access').click()
	await opener.waitFor()
	await btn(row, 'History').click()
	await expect(pane.locator('article').first()).toContainText('Revoke after test')
	const next = btn(pane, 'Next page')
	const audit = await hold(p, list + '/events')
	await next.press('Enter')
	await audit.started
	await expect(next).toBeFocused()
	await expect(next).toBeDisabled()
	await expect(pane.locator('article')).toHaveCount(0)
	await next.press('Enter')
	await shot(p, 'page-pending')
	audit.release()
	await expect(pane.locator('article').last()).toContainText('Archive #00')
	await expect(next).toBeFocused()
	await expect(next).toBeDisabled()
	await shot(p, 'history')
	await restricted(p, list + '/events')
	await focusChange(p, false)
	await focusChange(p, true)
	await denied()
	await shot(p, 'denied')
	console.log('PASS enabled, revoked, audit pagination and real events 403 clears target')
	await btn(pane, 'Check again').click()
	await opener.waitFor()
	await p.route(matches(list), (r) => r.abort('failed'), { times: 1 })
	await btn(pane, 'Refresh').click()
	await btn(pane, 'Retry').waitFor()
	await expect(pane.locator('article,.status-grid')).toHaveCount(0)
	await btn(pane, 'Retry').click()
	await opener.waitFor()
	await restricted(p, list)
	await btn(pane, 'Refresh').click()
	await denied()
	await btn(pane, 'Check again').click()
	await opener.waitFor()
	await opener.click()
	await restricted(p, list)
	await focusChange(p, false)
	await focusChange(p, true)
	await denied()
	await btn(pane, 'Check again').click()
	await opener.click()
	await restricted(p, list + '/access', 200)
	await focusChange(p, false)
	await focusChange(p, true)
	await denied()
	console.log('PASS read retry, real list 403, access recheck clears dialog')
	await p.close()
}
async function team() {
	const owner = await open('editor', '/teams', 390)
	const root = owner.locator('.sharing-ui')
	const dialog = confirmBox(owner)
	const person = root.locator('.sharing-record').filter({ hasText: '@visitor' })
	const name = '沿岸观测 · Alpine Lab'
	await btn(root, '新建团队').click()
	await root.getByLabel('团队名称', { exact: true }).fill(name)
	await root.locator('.tiptap').fill('团队资料仅成员可打开。')
	await root.getByRole('checkbox').check()
	await btn(root, '创建团队').click()
	await btn(root, '编辑资料').waitFor()
	const teamPath = new URL(owner.url()).pathname
	assert.match(teamPath, /^\/teams\/[1-9]\d*\/edit$/)
	await expect(btn(root, '退出')).toHaveCount(0)
	await shot(owner, 'team')
	const p = await open('visitor', '/teams', 320, MEMBER_UID)
	const visitor = p.locator('.sharing-ui')
	const include = visitor.getByRole('checkbox', {
		name: 'Include public teams',
	})
	const card = visitor.locator('article').filter({ hasText: name })
	await include.check()
	const searched = p.waitForResponse((r) => {
		const url = new URL(r.url())
		return matches('/teams')(url) && url.searchParams.get('q') === name && r.status() === 200
	})
	await visitor.getByRole('searchbox').fill(name)
	await searched
	await card.locator('summary').click()
	await expect(card.locator('.instructions')).toBeVisible()
	await expect(card).toContainText('visitor')
	await expect(card).toContainText('Admin')
	await expect(card).toContainText('@editor')
	await expect(card.getByRole('button')).toHaveCount(0)
	await expect(card).not.toContainText('团队资料仅成员可打开')
	await shot(p, 'join')
	await go(p, teamPath)
	await expect(visitor).toContainText('does not have access')
	await expect(visitor.locator('article')).toHaveCount(0)
	await shot(p, 'private')
	await btn(visitor, 'All teams').click()
	await btn(visitor, 'Refresh teams').waitFor()
	console.log('PASS public discovery and guidance, real 403 for a nonmember profile')
	const add = btn(root, '添加成员')
	await add.press('Enter')
	await expect(dialog.getByRole('searchbox')).toBeFocused()
	await owner.keyboard.press('Escape')
	await expect(add).toBeFocused()
	await root.getByRole('searchbox').fill('editor')
	await add.click()
	await owner.route(matches('/users'), (r) => r.abort('failed'), { times: 1 })
	await dialog.getByRole('searchbox').fill('visitor')
	await dialog.getByRole('alert').waitFor()
	await shot(owner, 'chooser-error')
	await btn(dialog, '重试').click()
	await expect(dialog.getByRole('searchbox')).toBeFocused()
	await dialog.locator('.results button').filter({ hasText: 'visitor' }).click()
	const role = dialog.getByRole('radio', { name: '成员', exact: true })
	await expect(role).toBeFocused()
	await expect(role).toBeChecked()
	await shot(owner, 'role')
	await btn(dialog, '确认添加').click()
	await expect(person).toBeVisible()
	await expect(root.getByRole('searchbox')).toHaveValue('')
	await btn(visitor, 'Refresh teams').click()
	await btn(visitor, 'Open team ' + name).click()
	const ordinary = async () => {
		await btn(visitor, 'Leave').waitFor()
		for (const item of ['Add member', 'Edit profile', 'Delete team', 'Make admin', 'Make member', 'Remove'])
			await expect(btn(visitor, item)).toHaveCount(0)
	}
	await ordinary()
	await shot(p, 'member')
	console.log('PASS chooser recovery, keyboard focus, default member role and mobile entry')
	const act = async (button, confirm) => {
		await btn(person, button).click()
		await btn(dialog, confirm).click()
		await expect(dialog).toHaveCount(0)
	}
	await act('设为管理员', '设为管理员')
	await btn(person, '降为成员').waitFor()
	await btn(visitor, 'Refresh members').click()
	await btn(visitor, 'Add member').waitFor()
	await shot(p, 'promoted')
	await btn(visitor, 'Add member').click()
	await confirmBox(p).getByRole('searchbox').fill('reader')
	await confirmBox(p).locator('.results button').filter({ hasText: 'reader' }).click()
	await act('降为成员', '降为成员')
	await btn(person, '设为管理员').waitFor()
	await focusChange(p, false)
	await focusChange(p, true)
	await expect(confirmBox(p)).toHaveCount(0)
	await ordinary()
	await shot(p, 'demoted')
	await act('移除', '移除成员')
	await expect(person).toHaveCount(0)
	await expect(root.getByRole('searchbox')).toBeFocused()
	await btn(visitor, 'Refresh members').click()
	await expect(visitor).toContainText('does not have access')
	await expect(visitor.locator('article')).toHaveCount(0)
	await expect(visitor).not.toContainText('@editor')
	await shot(p, 'removed')
	console.log('PASS promotion, demotion with open chooser, removal clears roster after real 403')
	let reads = 0
	p.on('request', (r) => {
		if (matches(list)(new URL(r.url()))) reads++
	})
	for (const path of [accounts, '/admin', '/admin/invite-links', '/user/settings/usage']) {
		await go(p, path)
		await p.locator('.mg-console [role=alert]').waitFor()
		await expect(p.locator('.mg-console article,.mg-console input,.mg-console dialog')).toHaveCount(0)
	}
	assert.equal(reads, 0)
	await shot(p, 'forbidden')
	await owner.close()
	const reviewer = await open('reader', '/user/settings/usage', 1366, REVIEWER_UID)
	const usage = reviewer.locator('.mg-console')
	await usage.locator('article').first().waitFor()
	await expect(usage.locator('a[href="' + accounts + '"]')).toHaveCount(0)
	await expect(btn(usage, 'Disable')).toHaveCount(0)
	await expect(btn(usage, 'History')).toHaveCount(0)
	await shot(reviewer, 'usage')
	await go(reviewer, accounts)
	await btn(usage, 'Check again').waitFor()
	await expect(usage.locator('input,article')).toHaveCount(0)
	await reviewer.close()
	console.log('PASS restricted deep links, deployment read-only role separated')
	return p
}

async function invitation() {
	const p = await browser.newPage({
		locale: 'zh-CN',
		viewport: { width: 320, height: 680 },
		serviceWorkers: 'block',
	})
	p.setDefaultTimeout(11000)
	p.on('pageerror', (e) => errors.push(e.name))
	await p.route('**/*', (r) => (new URL(r.request().url()).origin === base ? r.continue() : r.abort()))
	const path = '/invite-links/check'
	await p.route(matches(path), (r) => r.abort('failed'), { times: 1 })
	await p.goto(base + '/register#invite-link=synthetic_invalid_link')
	await btn(p, '重新核验').waitFor()
	assert.equal(new URL(p.url()).hash, '')
	const checked = p.waitForResponse((r) => matches(path)(new URL(r.url())))
	await btn(p, '重新核验').press('Enter')
	const status = (await checked).status()
	assert.ok(status >= 400 && status < 500)
	await btn(p, '重新核验').waitFor()
	await expect(btn(p, '重新核验')).toBeFocused()
	await expect(p.locator('input')).toHaveCount(0)
	await shot(p, 'invitation')
	await p.close()
	console.log('PASS invitation failure, retry and real refusal without revealing team names')
}
try {
	await invitation()
	const visitor = await team()
	await admin(visitor)
	assert.deepEqual(errors, [])
} catch (e) {
	console.error(e.message.replaceAll(LAB_LOGIN, '[masked]').slice(0, 600))
	process.exitCode = 1
} finally {
	await browser.close()
}
