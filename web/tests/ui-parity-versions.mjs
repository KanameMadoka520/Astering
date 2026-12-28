import { base, api, account, browser, project, errors, folder, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

const root = '/projects/' + project
const versions = root + '/versions'
const savedName = 'Before station revision'
const originalTitle = 'Station inventory'
const afterTitle = 'Later inventory draft'
const action = (area, name) => area.getByRole('button', { name, exact: true })

async function request(actor, path, data, method = data ? 'POST' : 'GET', status) {
	const res = await actor.ctx.request.fetch(api + path, { headers: actor.headers, method, data })
	if (status) assert.equal(res.status(), status, method + ' ' + path)
	else assert.ok(res.ok(), method + ' ' + path + ' ' + res.status())
	return res.status() === 204 ? undefined : res.json()
}

async function scenario() {
	const writer = await account(1366, 'mapper', 920)
	const editor = await account(1366, 'editor')
	const reader = await account(1366, 'visitor')
	const { p } = writer
	const issue = (path, data, method, status) => request(writer, path, data, method, status)
	await issue(root + '/users', { username: 'editor', permission: 1 })
	const task = '/tasks/' + (await issue(root + '/tasks', { title: originalTitle })).id
	const binary = '/tasks/' + (await issue(root + '/tasks', { title: 'Station check-in' })).id
	const savedView = await issue(root + '/views', { title: 'Saved station list', view_kind: 'list' })
	const configure = async (path, options) => {
		const revision = (await issue(path + '/routine')).revision
		return (await issue(path + '/routine', { enabled: true, timezone: 'UTC', revision, ...options }, 'PUT'))
			.routine
	}
	const progress = await configure(task, { target: 4, unit: '次' })
	const check = await configure(binary, {})
	const first = await issue(versions, { name: savedName, request_id: crypto.randomUUID() })
	const endpoint = versions + '/' + first.id
	await issue(task, { title: afterTitle }, 'PATCH')
	await issue(root + '/views/' + savedView.id, undefined, 'DELETE')
	const transientView = await issue(root + '/views', { title: 'Temporary station list', view_kind: 'list' })
	await request(editor, task + '/comments', { comment: '<p>Observed after the checkpoint.</p>' })
	await request(editor, task + '/routine/progress', {
		date: progress.date,
		revision: progress.revision,
		amount: 2,
	})
	const entry = await issue('/time-entries', {
		task_id: Number(task.split('/').at(-1)),
		start_time: new Date(Date.now() - 3_600_000).toISOString(),
		end_time: new Date(Date.now() - 2_400_000).toISOString(),
		comment: 'Verified station visit',
	})
	const initialPlan = await issue(endpoint + '/preview')
	assert.deepEqual(initialPlan.preserved, {
		permissions: true,
		comments: 1,
		checkins: 0,
		progress: 1,
		time_entries: 1,
		comment_attachments: 0,
	})
	for (const [member, canWrite] of [
		[reader, false],
		[editor, true],
	]) {
		const read = (path, data, method, status) => request(member, path, data, method, status)
		assert.equal((await read(root)).max_permission, canWrite ? 1 : 0)
		assert.equal((await read(endpoint + '/preview')).can_restore, false)
		const attempt = {
			request_id: crypto.randomUUID(),
			expected_current_hash: initialPlan.current_hash,
			plan_hash: initialPlan.plan_hash,
		}
		await read(endpoint + '/restore', attempt, 'POST', 403)
		await member.p.goto(base + versions + '?version=' + first.id)
		await expect(member.p.getByRole('heading', { name: savedName, exact: true })).toBeVisible()
		await expect(action(member.p, 'Save snapshot')).toHaveCount(canWrite ? 1 : 0)
		await expect(action(member.p, 'Restore this version')).toHaveCount(0)
		await expect(action(member.p, 'Delete snapshot')).toHaveCount(0)
		await expect(member.p.locator('.daily')).toHaveCount(0)
		await member.ctx.close()
	}

	await p.goto(base + root + '/' + transientView.id)
	await expect(p.getByRole('combobox', { name: 'Project view', exact: true })).toHaveValue(
		String(transientView.id),
	)
	await expect(p.locator('[data-open]').filter({ hasText: afterTitle })).toBeVisible()
	await p.evaluate(() => (document.documentElement.dataset.versionDocument = 'original'))
	const historyIndex = await p.evaluate(() => history.state.asteringIndex)
	await action(p, 'Project actions').click()
	await p.getByRole('link', { name: 'Version history', exact: true }).click()
	await p.locator('.catalogue').getByRole('link').filter({ hasText: savedName }).click()
	const restore = action(p, 'Restore this version')
	const dialog = p.getByRole('dialog', { name: 'Review restore', exact: true })
	await expect(restore).toBeEnabled()
	await restore.click()
	const facts = dialog.locator('.facts')
	for (const label of [
		'Current permissions',
		'1 comments',
		'0 check-ins',
		'1 progress logs',
		'1 time entries',
	])
		await expect(facts.getByText(label, { exact: true })).toBeVisible()
	await p.screenshot({ path: folder + '/restore-review.png' })
	await issue(task, { title: 'Last minute change' }, 'PATCH')
	const rejected = p.waitForResponse(
		(response) => response.url().endsWith(endpoint + '/restore') && response.status() === 409,
	)
	await action(dialog, 'Restore now').click()
	await rejected
	await expect(dialog.getByRole('alert')).toBeVisible()
	await expect(action(dialog, 'Restore now')).toHaveCount(0)
	assert.equal((await issue(versions)).total, 1)
	assert.equal((await issue(task)).title, 'Last minute change')
	await action(dialog, 'Close and review').click()
	await expect(restore).toBeEnabled()
	await restore.click()
	await issue(binary + '/routine/check-in', { date: check.date, revision: check.revision, completed: true })

	const submitted = []
	let committed
	await p.route('**' + endpoint + '/restore', async (route) => {
		submitted.push(route.request().postDataJSON().request_id)
		if (submitted.length > 1) return route.continue()
		const response = await route.fetch()
		assert.ok(response.ok(), 'restore ' + response.status())
		committed = await response.json()
		return route.abort('failed')
	})
	await action(dialog, 'Restore now').click()
	await expect(dialog.getByRole('alert')).toContainText('same request ID')
	await action(dialog, 'Restore now').click()
	await expect(p.getByText('Restored and verified.', { exact: true })).toBeVisible()
	assert.equal(submitted.length, 2)
	assert.equal(submitted[0], submitted[1])
	assert.equal(committed.verified, true)
	assert.ok(committed.id_map.views[savedView.id] > 0)
	assert.equal((await issue(versions)).total, 3)
	assert.equal((await issue(task)).title, originalTitle)
	assert.equal((await issue(task + '/comments')).total, 1)
	assert.equal((await issue(task + '/routine')).current_amount, 2)
	assert.equal((await issue(binary + '/routine')).completed_period, true)
	assert.equal((await issue('/time-entries/' + entry.id)).comment, 'Verified station visit')
	const views = (await issue(root)).views
	assert.equal(
		views.some((view) => view.id === transientView.id),
		false,
	)
	assert.ok(
		views.some((view) => view.id === committed.id_map.views[savedView.id] && view.title === savedView.title),
	)
	await p.goBack()
	await p.goBack()
	await expect(p.locator('[data-open]').filter({ hasText: originalTitle })).toBeVisible()
	assert.ok(views.some((view) => view.id === Number(new URL(p.url()).pathname.split('/').at(-1))))
	assert.equal(await p.evaluate(() => document.documentElement.dataset.versionDocument), 'original')
	assert.equal(await p.evaluate(() => history.state.asteringIndex), historyIndex)
	await p.screenshot({ path: folder + '/restored-view.png' })
	const outsider = await account(1366, 'visitor')
	await outsider.p.goto(base + root + '/' + transientView.id)
	await expect(
		outsider.p.getByText('Page not found or unavailable for this account.', { exact: true }),
	).toBeVisible()
	await outsider.ctx.close()
	await writer.ctx.close()
	console.log(
		'PASS',
		engine,
		1366,
		'version permissions, stale and lost approvals, retained facts, restored view after browser back',
	)
}

async function mobileSchedule() {
	const actor = await account(320, 'mapper', 780)
	const { p } = actor
	await p.goto(base + versions)
	const daily = p.locator('.daily')
	const open = () => daily.locator('summary').tap()
	await open()
	await expect(daily).toContainText('03:00')
	await action(daily, '开启每日保存').tap()
	await expect(daily).toContainText('下次计划检查')
	assert.equal((await request(actor, versions + '/schedule')).enabled, true)
	await p.reload()
	await open()
	await expect(action(daily, '关闭每日保存')).toBeEnabled()
	await p.screenshot({ path: folder + '/daily-snapshot.png' })
	await action(daily, '关闭每日保存').tap()
	await expect(action(daily, '开启每日保存')).toBeEnabled()
	assert.equal((await request(actor, versions + '/schedule')).enabled, false)
	assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await actor.ctx.close()
	console.log('PASS', engine, 320, 'daily snapshots, reload, live schedule and viewport')
}

try {
	await scenario()
	await mobileSchedule()
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
