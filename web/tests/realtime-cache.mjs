import assert from 'node:assert/strict'
import { button, expect, legacy, log, pathOf, step, witness } from './realtime-fixture.mjs'

const username = 'reader'
const commentPath = (task) => `/tasks/${task.id}/comments`
const positive = (text) => `<p>${text} <mention-user data-id="${username}">@${username}</mention-user></p>`

function reads(page, paths) {
	const list = []
	page.on('request', (request) => {
		const path = pathOf(request)
		if (request.method() === 'GET' && paths.includes(path)) list.push(path)
	})
	return list
}

async function comments(owner, reader, project) {
	const title = 'Realtime shared task'
	const task = await owner.json(`/projects/${project.id}/tasks`, { title })
	const detail = '/tasks/' + task.id
	const path = commentPath(task)
	const { page } = reader
	const discussion = legacy ? page.locator('.comments') : page.getByRole('region', { name: 'Discussion' })
	const shown = (text) => discussion.getByText(text, { exact: false }).first()
	const add = (text) => owner.json(path, { comment: positive(text) })
	const get = reads(page, [detail, path])
	await reader.visit(detail, page.getByText(title, { exact: true }).first())
	await expect(discussion).toBeVisible()
	await reader.ready()

	step('online-comment-and-request-baseline')
	get.length = 0
	const firstAt = performance.now()
	const first = 'Remote initial comment'
	await add(first)
	await expect(shown(first)).toBeVisible()
	const elapsed = Math.round(performance.now() - firstAt)
	assert.ok(reader.pushes.some((packet) => packet.event === 'notification.created'))
	log(
		`First remote comment in ${elapsed} ms, comments GETs ${get.filter((v) => v === path).length}, task GETs ${get.filter((v) => v === detail).length}`,
	)
	await reader.samePage()

	step('slow-read-and-newer-events')
	const hold = Promise.withResolvers()
	const captured = Promise.withResolvers()
	let holding = false
	let overlap = 0
	let armed = true
	const matches = (url) => url.pathname === '/api/v2' + path
	const slow = async (route) => {
		if (route.request().method() !== 'GET') return route.fallback()
		if (!armed) {
			if (holding) overlap++
			return route.fallback()
		}
		armed = false
		holding = true
		const response = await route.fetch({ maxRedirects: 0 })
		captured.resolve()
		await hold.promise
		holding = false
		await route.fulfill({ response }).catch(() => {}) // The baseline can cancel this earlier read.
	}
	await page.route(matches, slow)
	get.length = 0
	try {
		await add('Remote comment before the slow read')
		await expect.poll(() => holding).toBe(true)
		await captured.promise
		for (const label of ['third', 'fourth', 'fifth'])
			await add(`Remote ${label} comment during the slow read`)
		await page.waitForTimeout(1700)
	} finally {
		hold.resolve()
	}
	await expect(shown('Remote fifth comment during the slow read')).toBeVisible()
	await page.unroute(matches, slow)
	log(
		`Held GET contained an earlier real snapshot. Three later writes converged with ${get.filter((v) => v === path).length} comment GETs, ${overlap} overlapping the held GET.`,
	)
	if (!legacy) {
		assert.equal(overlap, 0)
		assert.equal(get.filter((v) => v === path).length, 2)
	}
	await reader.samePage()

	step('missed-comment-resync')
	const receivedBefore = reader.pushes.length
	await reader.disconnect()
	const missed = 'Remote comment committed while offline'
	await add(missed)
	await expect(shown(missed)).toHaveCount(0)
	await reader.reconnect()
	await reader.ready('notification.created', 2)
	assert.equal(reader.pushes.length, receivedBefore, 'the socket is not an offline replay queue')
	await expect(shown(missed)).toBeVisible()
	assert.ok((await reader.json(path)).items.some((row) => row.comment.includes(missed)))
	await reader.samePage()
	await reader.shot('comments-recovered-390')
	log('Missed comment recovered through the authorized GET with the same document; zero replayed frames.')

	step('comment-scope-after-project-revocation')
	await reader.disconnect()
	await owner.json(`/projects/${project.id}/users/${username}`, undefined, 'DELETE')
	const forbidden = await reader.request(path)
	assert.ok([403, 404].includes(forbidden.status()))
	await reader.reconnect()
	await reader.ready('notification.created', 3)
	await expect(shown(missed)).toHaveCount(0)
	await reader.samePage()
	log(
		`Revoked project read returned ${forbidden.status()} and the previous comment disappeared from the open page.`,
	)
}

async function timers(reader, writer) {
	step('remote-timer-create-stop-delete')
	const project = await writer.json('/projects', { title: 'Realtime timer project' })
	const { page } = reader
	const ready = legacy ? page.locator('[data-cy="addTimeEntry"]') : button(page, 'Log time')
	const running = legacy ? page.locator('[data-cy="timerBadge"]') : page.locator('.summary .live')
	const get = []
	page.on('request', (request) => {
		if (request.method() !== 'GET' || pathOf(request) !== '/time-entries') return
		const filter = new URL(request.url()).searchParams.get('filter') ?? ''
		get.push(filter.includes('end_time = null') ? 'running timer' : 'visible list')
	})
	await reader.visit('/time-tracking', ready)
	const authorizedBefore = await reader.ready('timer.deleted')
	const name = 'Remote timer synchronized'
	const active = await writer.json('/time-entries', {
		project_id: project.id,
		start_time: new Date().toISOString(),
		comment: name,
	})
	assert.ok(!active.end_time, 'the persisted receipt represents a running timer')
	await expect
		.poll(() => reader.pushes.some((row) => row.event === 'timer.created' && row.id === active.id))
		.toBe(true)
	log('Real timer.created received.')
	await expect(running).toBeVisible()
	await expect(page.getByText(name, { exact: true }).first()).toBeVisible()
	const at = get.length
	const precondition = async (id) => {
		if (legacy) return undefined
		const result = await writer.request(`/time-entries/${id}`)
		assert.equal(result.status(), 200)
		const tag = result.headers().etag
		assert.ok(tag)
		return { 'If-Match': tag }
	}
	await writer.json('/time-entries/timer/stop', {}, 'POST', await precondition(active.id))
	await expect(running).toHaveCount(0)
	await expect(page.getByText(name, { exact: true }).first()).toBeVisible()
	assert.ok(reader.pushes.some((row) => row.event === 'timer.updated' && row.id === active.id))
	const stopReads = get.slice(at).sort()
	if (!legacy) assert.deepEqual(stopReads, ['running timer', 'visible list'])
	log(`Remote stop GETs: ${stopReads.join(', ') || '0'}.`)
	await writer.json(`/time-entries/${active.id}`, undefined, 'DELETE', await precondition(active.id))
	await expect(page.getByText(name, { exact: true }).first()).toHaveCount(0)
	assert.ok(reader.pushes.some((row) => row.event === 'timer.deleted' && row.id === active.id))

	step('missed-timer-resync')
	const count = reader.pushes.length
	const beforeGap = get.length
	await reader.disconnect()
	const lost = await writer.json('/time-entries', {
		project_id: project.id,
		start_time: new Date().toISOString(),
		comment: 'Timer written during socket outage',
	})
	await expect(running).toHaveCount(0)
	await reader.reconnect()
	await reader.ready('timer.deleted', authorizedBefore + 1)
	await expect(running).toBeVisible()
	await expect(page.getByText('Timer written during socket outage', { exact: true }).first()).toBeVisible()
	log(`Reconnect GETs before the next write: ${get.slice(beforeGap).sort().join(', ')}.`)
	assert.ok(reader.pushes.slice(count).every((packet) => packet.id !== lost.id))
	assert.ok(
		(await writer.json('/time-entries')).items.some((entry) => entry.id === lost.id && !entry.end_time),
	)
	await reader.samePage()
	await reader.shot('timer-recovered-390')
	await writer.json('/time-entries/timer/stop', {}, 'POST', await precondition(lost.id))
	await expect
		.poll(() =>
			reader.pushes.slice(count).some((packet) => packet.event === 'timer.updated' && packet.id === lost.id),
		)
		.toBe(true)
	await expect(running).toHaveCount(0)
	log(
		'Remote timer create, stop and delete worked. Offline timer recovered by HTTP; the new live subscription delivered its later stop.',
	)
}

await witness(async (actor) => {
	const owner = await actor('mapper')
	const reader = await actor(username, 390)
	const second = await actor(username)
	const project = await owner.json('/projects', { title: 'Realtime private project' })
	await owner.json(`/projects/${project.id}/users`, { username, permission: 1 })
	await comments(owner, reader, project)
	await timers(reader, second)
})
