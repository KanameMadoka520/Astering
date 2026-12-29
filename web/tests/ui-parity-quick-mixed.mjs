import { expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { account, api, base, browser, errors, folder, project } from './ui-parity-context.mjs'

try {
	const { ctx, p: page, headers } = await account(390, 'mapper')
	const request = async (path, data) => {
		const response = await ctx.request.fetch(api + path, { method: data ? 'POST' : 'GET', headers, data })
		assert.equal(response.status(), data ? 201 : 200)
		return response.json()
	}
	const source = await request('/projects/' + project)
	const target = await request('/projects', { title: 'Second quick-entry project', identifier: 'MIXB' })
	const board = source.views.find(({ view_kind }) => view_kind === 'kanban')
	const sourceTitle = 'Stored, missing confirmation'
	const targetTitle = 'Rejected before write'
	const attempts = []
	let storedSource
	let storedTarget
	let rejectTarget = true
	const endpoint = (id) => '/projects/' + id + '/tasks'
	for (const { id } of [source, target]) {
		await page.route(api + endpoint(id), async (route) => {
			if (route.request().method() !== 'POST') return route.continue()
			attempts.push(id)
			if (id === target.id && rejectTarget)
				return route.fulfill({ status: 409, json: { status: 409 } })
			const saved = await route.fetch()
			assert.equal(saved.status(), 201)
			if (id === source.id) {
				storedSource = await saved.json()
				return route.abort('failed')
			}
			storedTarget = await saved.json()
			return route.fulfill({ response: saved })
		})
	}

	await page.goto(base + '/projects/' + source.id + '/' + board.id)
	await page.getByRole('button', { name: 'Open navigation', exact: true }).tap()
	await page.locator('[data-global-search]').filter({ visible: true }).tap()
	await page.getByRole('option', { name: /^New task/ }).tap()
	const editor = page.getByRole('dialog', { name: 'New task', exact: true })
	await editor.getByLabel('Destination project').selectOption(String(source.id))
	await editor.locator('textarea').fill(sourceTitle + '\n' + targetTitle + ' +' + target.identifier)
	await editor.locator('textarea').press('Control+Enter')
	const review = page.getByRole('dialog', { name: 'Review quick entry', exact: true })
	await review.getByRole('checkbox').check()
	await review.getByRole('button', { name: /^Create/ }).tap()
	await expect(review.getByText('Creation rejected, retry available')).toBeVisible()
	await expect(review.getByRole('alert')).toContainText('Unconfirmed creation')
	assert.deepEqual(attempts, [source.id, target.id])
	const ids = async (id, title) =>
		(await request(endpoint(id) + '?per_page=50')).items.filter((task) => task.title === title).map((task) => task.id)
	assert.deepEqual(await ids(source.id, sourceTitle), [storedSource.id])
	assert.deepEqual(await ids(target.id, targetTitle), [])
	await page.screenshot({ path: folder + '/mixed-outcomes.png' })
	console.log('Before retry: source 201 stored and dropped, target 409 with zero rows, two POST attempts.')

	rejectTarget = false
	await review.getByRole('button', { name: 'Retry unfinished entries', exact: true }).tap({ timeout: 5000 })
	const partial = page.getByRole('dialog', { name: 'Batch partially saved', exact: true })
	await expect(partial.getByRole('alert')).toContainText('Unconfirmed creation')
	await expect(partial.getByRole('link', { name: /Check project in a new tab/ }))
		.toHaveAttribute('href', '/projects/' + source.id)
	await expect(partial.getByRole('button', { name: 'Retry unfinished entries', exact: true })).toHaveCount(0)
	await expect(partial.getByRole('button', { name: 'End recovery', exact: true })).toBeVisible()
	assert.deepEqual(attempts, [source.id, target.id, target.id])
	assert.deepEqual(await ids(source.id, sourceTitle), [storedSource.id])
	assert.deepEqual(await ids(target.id, targetTitle), [storedTarget.id])
	await page.screenshot({ path: folder + '/only-rejected-group-retried.png' })
	assert.deepEqual(errors, [])
	console.log('After retry: only the rejected project receives a second POST; both actual task IDs are unique.')
	await ctx.close()
} finally {
	await browser.close()
}
