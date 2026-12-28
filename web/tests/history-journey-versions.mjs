import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
	actor,
	button,
	expect,
	legacy,
	report,
	response,
	shot,
	step,
	visit,
	witness,
} from './history-journey-fixture.mjs'

const save = legacy ? 'Save checkpoint' : 'Save snapshot'
const remove = legacy ? 'Delete checkpoint' : 'Delete snapshot'
const restore = legacy ? 'Restore this checkpoint' : 'Restore this version'
const restoreDialog = legacy ? restore : 'Review restore'
const restoreSubmit = legacy ? restore : 'Restore now'
const heading = (page, name) => page.getByRole('heading', { name, exact: true })
const summary = (page) => page.locator(legacy ? '.project-versions__detail' : '.version-detail')
const points = (page) => page.locator(legacy ? '[data-cy="version-point"]' : '.catalogue .point')
const layout = legacy ? '.project-versions' : '.version-ui, .version-detail'
const modal = (page, name) => page.getByRole('dialog', { name, exact: true })
const snapshot = (owner, versions, name) => owner.json(versions, { name, request_id: randomUUID() })

async function seed(owner, name) {
	const project = await owner.json('/projects', { title: name })
	const root = `/projects/${project.id}`
	return { root, versions: root + '/versions' }
}

async function lastPage(owner) {
	step('last-page-create-fixtures')
	const { page, json } = owner
	const { versions } = await seed(owner, 'Journey snapshot pagination')
	const first = await snapshot(owner, versions, 'Final row to remove')
	const requested = response(page, versions)
	await visit(page, versions, points(page).first())
	const list = await (await requested).json()
	const perPage = list.per_page
	assert.ok(perPage > 1 && perPage <= 50)
	for (let index = 2; index <= perPage + 1; index++)
		await snapshot(owner, versions, `Synthetic snapshot ${index}`)

	step('last-page-confirmation')
	await visit(page, versions + '?page=2', points(page).first())
	await expect(points(page)).toHaveCount(1)
	await expect(points(page)).toContainText(first.name)
	await points(page).click()
	await visit(page, `${versions}?page=2&version=${first.id}`, heading(page, first.name))
	await button(page, remove).click()
	const confirmation = modal(page, remove)
	const input = confirmation.getByLabel(
		legacy ? 'Enter the exact checkpoint name to confirm' : 'Enter the exact snapshot name to confirm',
	)
	const submit = button(confirmation, legacy ? remove : 'Delete permanently')
	await input.fill('Incorrect name')
	await expect(submit).toBeDisabled()
	assert.equal((await json(versions)).total, perPage + 1)
	await input.fill(first.name)
	await shot(page, 'last-page-delete-confirmation', layout)
	const deleted = response(page, `${versions}/${first.id}`, 'DELETE')
	await submit.click()
	assert.ok((await deleted).ok())
	await expect(confirmation).toBeHidden()
	await expect.poll(() => Number(new URL(page.url()).searchParams.get('page') ?? 1)).toBe(1)
	await expect(points(page)).toHaveCount(perPage)
	assert.equal((await json(versions)).total, perPage)
	assert.equal((await owner.request(`${versions}/${first.id}`)).status(), 404)
	report(
		`Deleting the only snapshot on page two returns to a full page one (${perPage} entries). Incorrect names are rejected in the dialog.`,
	)
}

async function archiving(owner) {
	step('archived-project-seed')
	const { page, json, request } = owner
	const { root, versions } = await seed(owner, 'Journey archived snapshots')
	const schedule = versions + '/schedule'
	const projectTask = await json(root + '/tasks', { title: 'Archived project fixture task' })
	await json(root, { is_archived: true }, 'PATCH')
	assert.equal((await json(root)).is_archived, true)
	await visit(page, versions, button(page, save))
	await button(page, save).click()
	const prompt = modal(page, save)
	const name = 'Saved while archived'
	await prompt.getByLabel(legacy ? 'Checkpoint name' : 'Snapshot name', { exact: true }).fill(name)
	const saved = response(page, versions, 'POST')
	await button(prompt, save).click()
	const result = await saved
	assert.ok(result.ok())
	const point = await result.json()
	await expect(heading(page, name)).toBeVisible()
	assert.equal(point.task_count, 1)
	await expect(button(page, restore)).toBeDisabled()
	const apiPlan = await json(`${versions}/${point.id}/preview`)
	assert.equal(apiPlan.can_restore, false)
	const forced = await request(`${versions}/${point.id}/restore`, {
		request_id: randomUUID(),
		expected_current_hash: apiPlan.current_hash,
		plan_hash: apiPlan.plan_hash,
	})
	assert.equal(forced.status(), 409)
	assert.equal((await json(`/tasks/${projectTask.id}`)).title, projectTask.title)
	assert.equal((await json(versions)).total, 1)

	step('archived-project-schedule-and-explanation')
	await visit(page, versions, points(page).first())
	if (!legacy) await page.locator('.daily summary').click()
	const action = button(page, legacy ? 'Enable daily checkpoints' : 'Enable daily snapshots')
	const settings = await json(schedule)
	assert.equal(settings.enabled, false)
	assert.equal((await request(schedule, { enabled: true }, 'PUT')).status(), 412)
	await shot(page, 'archived-daily-disabled', layout)
	await expect(action).toHaveCount(0)
	await points(page).first().click()
	await expect(summary(page)).toContainText(/unarchive.*before restor/i)
	if (!legacy) await expect(summary(page)).not.toContainText('No restore is needed.')
	await expect(button(page, restore)).toBeDisabled()
	await shot(page, 'archived-manual-snapshot', layout)

	step('archived-project-paused-and-disable')
	await json(root, { is_archived: false }, 'PATCH')
	await json(schedule, { enabled: true }, 'PUT')
	await json(root, { is_archived: true }, 'PATCH')
	await visit(page, versions, points(page).first())
	if (!legacy) await page.locator('.daily summary').click()
	await expect(page.locator(legacy ? '.version-schedule' : '.daily')).toContainText(/paused/i)
	const stopped = response(page, schedule, 'PUT')
	await button(page, legacy ? 'Disable daily checkpoints' : 'Disable daily snapshots').click()
	assert.equal((await stopped).status(), 200)
	assert.equal((await json(schedule)).enabled, false)
	await expect(action).toHaveCount(0)
	report(
		'Archived projects allow manual snapshots. Restore and daily enable are excluded. Existing daily schedules can be disabled while paused.',
	)
}

async function restoreFacts(owner) {
	step('facts-create-project-and-accounts')
	const { page, json } = owner
	const { root, versions } = await seed(owner, 'Journey restoration facts')
	const editor = await actor('editor')
	const reader = await actor('reader', { width: 390 })
	await json(root + '/users', { username: 'editor', permission: 1 })
	const original = 'Recorded task before change'
	const current = 'Current task after change'
	const { id } = await json(root + '/tasks', {
		title: original,
		description: '<p>Recorded fixture body.</p>',
	})
	const task = '/tasks/' + id
	const { revision } = await json(task + '/routine')
	const { routine } = await json(task + '/routine', { enabled: true, timezone: 'UTC', revision }, 'PUT')
	const saved = await snapshot(owner, versions, 'Saved task before change')
	const path = versions + '/' + saved.id
	await json(root + '/users', { username: 'reader', permission: 0 })
	await editor.json(task, { title: current, description: '<p>Current fixture body.</p>' }, 'PATCH')
	await editor.json(task + '/comments', { comment: '<p>Independent observation after saving.</p>' })
	await editor.json(task + '/routine/check-in', {
		date: routine.date,
		revision: routine.revision,
		completed: true,
	})
	const plan = await json(path + '/preview')
	assert.equal(plan.preserved.comments, 1)
	assert.equal(plan.preserved.checkins, 1)
	assert.equal(plan.preserved.permissions, true)

	step('reader-view-and-no-authority')
	await visit(reader.page, `${versions}?version=${saved.id}`, heading(reader.page, saved.name))
	await expect(button(reader.page, restore)).toHaveCount(0)
	await expect(button(reader.page, remove)).toHaveCount(0)
	assert.equal((await reader.json(path + '/preview')).can_restore, false)
	assert.equal(
		(
			await reader.request(path + '/restore', {
				request_id: randomUUID(),
				expected_current_hash: plan.current_hash,
				plan_hash: plan.plan_hash,
			})
		).status(),
		403,
	)
	await shot(reader.page, 'reader-preview-390', layout)

	step('compare-and-confirm-restore')
	await visit(page, `${versions}?version=${saved.id}`, heading(page, saved.name))
	const change = legacy
		? page.locator('.project-versions__changes summary').filter({ hasText: original })
		: page.locator('.version-detail .entity .fold').filter({ hasText: original })
	await change.click()
	await expect(summary(page)).toContainText('Recorded fixture body.')
	await expect(summary(page)).toContainText('Current fixture body.')
	await shot(page, 'version-change-preview', layout)
	await button(page, restore).click()
	const prompt = modal(page, restoreDialog)
	await expect(prompt).toContainText(/check-ins/i)
	await expect(prompt).toContainText(/permissions/i)
	await shot(page, 'restore-protected-facts', layout)
	const restored = response(page, path + '/restore', 'POST')
	await button(prompt, restoreSubmit).click()
	const result = await restored
	assert.equal(result.status(), 200)
	assert.equal((await result.json()).verified, true)
	await expect(prompt).toBeHidden()
	assert.equal((await json(task)).title, original)
	assert.equal((await json(task + '/comments')).total, 1)
	assert.equal((await editor.json(task + '/routine')).completed_period, true)
	assert.equal((await reader.json(root)).max_permission, 0)
	assert.equal((await editor.json(root)).max_permission, 1)
	assert.equal((await json(versions)).total, 3)

	step('reader-revocation')
	await json(root + '/users/reader', undefined, 'DELETE')
	assert.equal((await reader.request(path)).status(), 403)
	await visit(reader.page, `${versions}?version=${saved.id}`)
	await expect(reader.page.getByText(/access|permission|not found|unavailable/i).first()).toBeVisible()
	await expect(heading(reader.page, saved.name)).toHaveCount(0)
	await reader.context.close()
	await editor.context.close()
	report(
		'Reviewed both saved and current task bodies. Verified restore retains an intervening comment, editor check-in and current membership. Revocation removes reader access.',
	)
}

await witness(async () => {
	const owner = await actor('mapper', { width: 390 })
	await lastPage(owner)
	await restoreFacts(owner)
	await archiving(owner)
	await owner.context.close()
})
