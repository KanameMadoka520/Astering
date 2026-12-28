import assert from 'node:assert/strict'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { api, base, browser, chats, english, evidence, login, sameOrigin, users } from './arona-flow-lab.mjs'

const image = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nGOQqV5GU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAOZ69D1JDQfDAAAAAElFTkSuQmCC',
	'base64',
)
const name = 'fixture-background.png'
const accepted = 'The project now uses the approved fixture image.'
const declined = 'The project background was left empty after you declined.'

async function checkApproval(width, approve) {
	const context = await browser.newContext({
		baseURL: base, locale: 'en', viewport: { width, height: 900 }, serviceWorkers: 'block',
	})
	const outsider = await browser.newContext({ baseURL: base })
	const page = await context.newPage()
	const problems = []
	page.on('pageerror', (error) => problems.push(error.name))
	page.setDefaultTimeout(12000)
	await sameOrigin(context, problems)
	await english(page, users[0].uid)
	try {
		const headers = await login(context, users[0])
		const otherHeaders = await login(outsider, users[1])
		async function call(path, body) {
			const response = await context.request.fetch(path, { headers, method: body ? 'POST' : 'GET', data: body })
			assert.ok([200, 201].includes(response.status()), `${path} HTTP ${response.status()}`)
			return response.json()
		}
		const project = await call(api + '/projects', { title: `Fixture background ${width}` })
		const setting = `/projects/${project.id}/settings/background`
		const background = `${api}/projects/${project.id}/background`
		const stored = () => context.request.get(background, { headers })
		const conversation = await call(chats, { title: `Project background review ${width}` })
		const detail = `${chats}/${conversation.id}`
		const preferences = api + '/ai/preferences'
		await call(preferences, {
			revision: (await call(preferences)).revision,
			default_profile: 'custom-background-review',
			profiles: [{ id: 'custom-background-review', name: 'Review the fixture background', options: {
				connection_id: 'arona-fixture', mode: 'write', approval: 'review', max_rounds: 9,
				max_operations: 8, timeout_seconds: 45,
				tool_modules: { notes: 'off', compass: 'off', project_tasks: 'write' },
			} }],
		})
		const chatPage = `${base}/ai?chat=${conversation.id}`
		await page.goto(chatPage, { waitUntil: 'domcontentloaded' })
		const form = page.locator('input[autocomplete=username]')
		const composer = page.getByRole('textbox', { name: 'Message Arona', exact: true })
		await form.or(composer).waitFor()
		if (await form.isVisible()) {
			await form.fill(users[0].username)
			await page.locator('#password').fill(users[0].password)
			await page.locator('button[type=submit]').click()
		}
		await page.locator('.ar-draft input[type="file"]').setInputFiles({ name, mimeType: 'image/png', buffer: image })
		await page.getByRole('button', { name: 'Upload originals', exact: true }).click()
		await expect(page.locator('.ar-draft .ar-file')).toContainText(name)
		const [attachment] = (await call(detail)).draft_attachments
		assert.match(attachment.id, /^[a-f0-9]{64}$/)
		let stream = false
		page.on('response', (response) => {
			if (response.url().startsWith(base + detail + '/events') && response.status() === 200 &&
				response.headers()['content-type']?.startsWith('text/event-stream')) stream = true
		})
		const turn = async () => (await call(detail)).turns?.at(-1)
		await composer.fill(`Set the fixture chat image as the background for project ${project.id}.`)
		await page.getByRole('button', { name: 'Send', exact: true }).click()
		await page.getByRole('button', { name: 'Review changes', exact: true }).click()
		const review = page.getByRole('dialog', { name: 'Review changes', exact: true })
		const imageReview = review.locator('.ar-image-review')
		const preview = imageReview.getByRole('img', { name })
		await expect(preview).toHaveAttribute('src', /^data:image\/jpeg;base64,/)
		await expect.poll(() => preview.evaluate((image) => image.naturalWidth)).toBeGreaterThan(0)
		await expect(imageReview).toContainText('People who can see this project will see the image.')
		assert.ok(await review.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth + 1))
		const pending = (await turn()).result.pending
		assert.equal(pending.tool, 'set_project_background')
		assert.deepEqual(JSON.parse(pending.arguments), {
			project_id: project.id, source_id: attachment.id, request_review: true,
		})
		const previewState = JSON.parse(pending.after)
		assert.deepEqual([previewState.width, previewState.height], [32, 32])
		assert.equal((await stored()).status(), 404)
		const receipt = page.locator('[data-receipt="background"]')
		await expect(receipt).toHaveCount(0)
		await page.screenshot({ path: join(evidence, `background-preview-${width}.png`) })
		await review.getByRole('button', { name: approve ? 'Approve' : 'Reject', exact: true }).click()
		await expect(page.getByText(approve ? accepted : declined, { exact: true })).toBeVisible()
		const completed = await turn()
		const operation = completed.result.operations.find((row) => row.id === pending.id)
		assert.equal(operation.status, approve ? 'succeeded' : 'rejected')
		if (approve) {
			assert.equal(operation.verified, true)
			const action = completed.result.actions.find((row) => row.result_ref === pending.id)
			const proof = JSON.parse(action.result)
			assert.equal(proof.source_id, attachment.id)
			const driveLink = '/drive?file=' + proof.drive_file_id
			await expect(receipt.getByRole('link', { name: /fixture-background\.png/ })).toHaveAttribute('href', driveLink)
			await expect(receipt.getByRole('link', { name: /Check project background/ })).toHaveAttribute('href', setting)
			const backgroundImage = await stored()
			assert.equal(backgroundImage.status(), 200)
			assert.deepEqual(await backgroundImage.body(), image)
			const driveURL = `${api}/drive/files/${proof.drive_file_id}/download`
			const download = await context.request.get(driveURL, { headers })
			assert.equal(download.status(), 200)
			assert.deepEqual(await download.body(), image)
			assert.ok([403, 404].includes((await outsider.request.get(driveURL, { headers: otherHeaders })).status()))
			await page.screenshot({ path: join(evidence, 'background-receipt.png') })
		} else {
			await expect(receipt).toHaveCount(0)
			assert.equal((await stored()).status(), 404)
			await page.screenshot({ path: join(evidence, 'background-refused.png') })
		}
		assert.ok([403, 404].includes((await outsider.request.get(background, { headers: otherHeaders })).status()))
		assert.ok([403, 404].includes((await outsider.request.get(`${detail}/attachments/${attachment.id}`, { headers: otherHeaders })).status()))
		assert.equal(stream, true)
		assert.deepEqual(problems, [])
		console.log('PASS real Rust background preview, action, and image privacy', width, approve ? 'approved' : 'refused')
	} catch (error) {
		await page.screenshot({ path: join(evidence, `background-failure-${width}.png`) })
		throw error
	} finally {
		await context.close()
		await outsider.close()
	}
}

try {
	await checkApproval(1440, true)
	await checkApproval(320, false)
} finally {
	await browser.close()
}
