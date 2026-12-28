import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import {
	base,
	browser,
	chats,
	english,
	evidence,
	login,
	model,
	sameOrigin,
	users,
} from './arona-flow-lab.mjs'

const recipient = { project_id: 7, user_id: 11, username: 'survey-recipient', permission: 'read' }
const now = '2026-12-27T12:00:00Z'
const grant = (id, args) => ({
	id,
	tool: 'share_project',
	status: 'prepared',
	project_ids: [7, 8, 9],
	units: 1,
	arguments: JSON.stringify(args),
	before: JSON.stringify({
		...recipient,
		project_title: 'Harbor archive',
		permission: 'none',
		effective_permission: 'none',
		descendant_count: 2,
	}),
	after: JSON.stringify({ permission: args.permission, may_notify: true }),
})

async function review(width, user) {
	const context = await browser.newContext({
		baseURL: base,
		viewport: { width, height: 800 },
		locale: 'en',
		serviceWorkers: 'block',
	})
	const page = await context.newPage()
	const errors = []
	await english(page, user.uid)
	await sameOrigin(context, errors)
	page.on('pageerror', (error) => errors.push(error.name))
	try {
		const headers = await login(context, user)
		await model(context, headers)
		const saved = await context.request.post(chats, { headers, data: { title: 'Review the survey' } })
		assert.equal(saved.status(), 201)
		const chat = await saved.json()
		const path = `${chats}/${chat.id}`
		const original = randomUUID()
		const revised = randomUUID()
		const turn = {
			id: randomUUID(),
			status: 'awaiting_approval',
			started: now,
			prompt: 'Share the survey archive.',
			result: {
				model: 'fixture',
				pending: grant(original, recipient),
				steps: [{ round: 1, text: 'Access can be granted in the archive settings.' }],
			},
		}
		const snapshot = { ...chat, unread: false, turns: [turn] }
		await page.route(`${base}${path}`, (route) => route.fulfill({ json: snapshot }))
		const decisions = []
		await page.route(`${base}${path}/review`, (route) => {
			const request = route.request().postDataJSON()
			const { decision, operation_id, turn_id } = request
			assert.equal(turn_id, turn.id)
			decisions.push([decision, operation_id])
			if (decision === 'edit') {
				assert.equal(operation_id, original)
				const changed = JSON.parse(request.arguments)
				assert.deepEqual(changed, { ...recipient, permission: 'write' })
				if (decisions.length === 1) return route.fulfill({ status: 503 })
				turn.result.pending = grant(revised, changed)
				return route.fulfill({ json: snapshot })
			}
			assert.equal(operation_id, revised)
			if (width < 760 && decision === 'approve') return route.fulfill({ status: 409 })
			turn.status = 'completed'
			const proposal = turn.result.pending
			delete turn.result.pending
			turn.result.reply = decision === 'approve' ? 'Project access was updated.' : 'The grant was declined.'
			if (decision === 'approve') {
				turn.result.operations = [{ ...proposal, status: 'succeeded', verified: true }]
				turn.result.actions = [
					{
						tool: proposal.tool,
						result_ref: revised,
						success: true,
						arguments: proposal.arguments,
						result: JSON.stringify({
							...recipient,
							permission: 'write',
							effective_permission: 'write',
							operation_id: revised,
							verified: true,
						}),
					},
				]
			}
			return route.fulfill({ json: snapshot })
		})
		await page.goto(`${base}/ai?chat=${chat.id}`, { waitUntil: 'domcontentloaded' })
		const open = () => page.getByRole('button', { name: 'Review changes', exact: true }).click()
		const dialog = page.getByRole('dialog', { name: 'Review changes', exact: true })
		const access = dialog.getByRole('combobox', { name: 'Proposed direct grant' })
		const approve = dialog.getByRole('button', { name: 'Approve', exact: true })
		const update = dialog.getByRole('button', { name: 'Update preview', exact: true })
		await open()
		await expect(dialog).toContainText('@survey-recipient')
		await expect(dialog).toContainText('Subprojects affected · 2')
		await expect(access).toHaveValue('read')
		await expect(dialog.locator('textarea')).toBeHidden()
		await access.selectOption('write')
		await expect(approve).toHaveCount(0)
		assert.deepEqual(decisions, [])
		await update.click()
		await expect(dialog.getByRole('alert')).toBeVisible()
		await expect(access).toHaveValue('write')
		await expect(approve).toHaveCount(0)
		await update.click()
		await expect(dialog).toBeHidden()
		await open()
		await expect(access).toHaveValue('write')
		await expect(dialog).toContainText('None → Edit')
		assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
		await page.screenshot({ path: join(evidence, `review-${width}.png`) })
		await approve.click()
		const receipt = page.locator('[data-receipt="grant"]')
		if (width < 760) {
			await expect(dialog.getByRole('alert')).toContainText('The conversation changed')
			await expect(receipt).toHaveCount(0)
			await dialog.getByRole('button', { name: 'Reject', exact: true }).click()
			await expect(page.getByText('The grant was declined.', { exact: true })).toBeVisible()
			await expect(receipt).toHaveCount(0)
		} else {
			await expect(receipt).toContainText('Effective access · Edit')
			await expect(receipt.getByRole('link')).toHaveAttribute('href', '/projects/7/settings/share')
		}
		assert.deepEqual(decisions, [
			['edit', original],
			['edit', original],
			['approve', revised],
			...(width < 760 ? [['reject', revised]] : []),
		])
		assert.equal((await (await context.request.get(path, { headers })).json()).turns?.length ?? 0, 0)
		assert.deepEqual(errors, [])
		console.log('PASS revised review binds to the new operation after a failed preview', width)
	} finally {
		await context.close()
	}
}

try {
	await review(1440, users[0])
	await review(320, users[1])
} finally {
	await browser.close()
}
