import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { expect as baseExpect } from '@playwright/test'
import {
	api,
	base,
	browser,
	chats,
	english,
	engine,
	evidence,
	login,
	sameOrigin,
	users,
} from './arona-flow-lab.mjs'

const expect = baseExpect.configure({ timeout: 12000 })
const host = 'images.example.org'
const file = 'harbor.jpg'
const source = 'a'.repeat(64)
const content = 'b'.repeat(64)
const tool = 'set_project_background'
const unreached = 'The image source was unavailable. The project is unchanged.'

async function check(width, user) {
	const desktop = width === 1440
	const reply = desktop ? 'The background was saved.' : 'The proposal was declined.'
	const context = await browser.newContext({
		baseURL: base,
		locale: 'en',
		viewport: { width, height: 730 },
		hasTouch: !desktop,
		isMobile: !desktop && engine !== 'firefox',
		serviceWorkers: 'block',
	})
	const page = await context.newPage()
	const problems = []
	page.setDefaultTimeout(12000)
	page.on('pageerror', (error) => problems.push(error.name))
	await sameOrigin(context, problems)
	await english(page, user.uid)
	try {
		const headers = await login(context, user)
		async function call(path, data) {
			const response = await context.request.fetch(path, { headers, method: data ? 'POST' : 'GET', data })
			assert.ok([200, 201].includes(response.status()), `${path} HTTP ${response.status()}`)
			return response.json()
		}
		const project = await call(api + '/projects', { title: 'Harbor archive' })
		const background = `${api}/projects/${project.id}/background`
		const setting = `/projects/${project.id}/settings/background`
		const drive = api + '/drive/files'
		const withoutImage = async () => {
			assert.equal((await context.request.get(background, { headers })).status(), 404)
			const listing = await call(drive)
			assert.deepEqual(listing.files, [])
			assert.equal(listing.total, 0)
		}
		await withoutImage()
		const input = page.locator('.ar-composer textarea')
		const form = page.locator('input[autocomplete=username]')
		const navigate = async (id, ready = input) => {
			await page.goto('/ai?chat=' + id, { waitUntil: 'domcontentloaded' })
			await form.or(ready).first().waitFor()
			if (await form.isVisible()) {
				await form.fill(user.username)
				await page.locator('#password').fill(user.password)
				await page.locator('button[type=submit]').click()
			}
			await expect(ready).toBeVisible()
		}
		const open = page.getByRole('button', { name: 'Review changes', exact: true })
		const review = page.getByRole('dialog', { name: 'Review changes', exact: true })
		const receipt = page.locator('[data-receipt="background"]')

		if (desktop) {
			const live = await call(chats, { title: 'Unavailable image source' })
			const detail = `${chats}/${live.id}`
			const prefs = api + '/ai/preferences'
			await call(prefs, {
				revision: (await call(prefs)).revision,
				default_profile: 'custom-image-review',
				profiles: [
					{
						id: 'custom-image-review',
						name: 'Review project images',
						options: {
							connection_id: 'arona-fixture',
							mode: 'write',
							approval: 'review',
							search_mode: 'auto',
							max_rounds: 9,
							max_operations: 8,
							timeout_seconds: 45,
							tool_modules: { notes: 'off', compass: 'off', project_tasks: 'write' },
							write_project_ids: [project.id],
						},
					},
				],
			})
			let streamed = false
			page.on('response', (response) => {
				if (
					new URL(response.url()).pathname === detail + '/events' &&
					response.status() === 200 &&
					response.headers()['content-type']?.startsWith('text/event-stream')
				)
					streamed = true
			})
			await navigate(live.id)
			await input.fill(
				`Try the local fixture image for project ${project.id}: https://127.0.0.1/astering-fixture.jpg`,
			)
			await page.getByRole('button', { name: 'Send', exact: true }).click()
			await expect(page.getByText(unreached, { exact: true })).toBeVisible()
			const [actual] = (await call(detail)).turns
			assert.equal(actual.status, 'completed')
			assert.ok(!actual.result.pending)
			assert.ok(!actual.result.operations?.some((op) => op.verified))
			const attempted = actual.result.actions.find((action) => action.tool === tool)
			assert.equal(attempted.success, false)
			assert.equal(JSON.parse(attempted.result).error_code, 'RESOURCE_UNAVAILABLE')
			assert.equal(streamed, true)
			await expect(open).toHaveCount(0)
			await expect(receipt).toHaveCount(0)
			await withoutImage()
			console.log(
				'PASS real Rust SSE rejects the loopback image and unlisted source before modifying the project or Drive',
			)
		}

		// Match the old browser test with a strictly local, scripted web-source proposal.
		const chat = await call(chats, { title: 'Web source approval preview' })
		const path = `${chats}/${chat.id}`
		const args = JSON.stringify({ project_id: project.id, source_id: source, request_review: true })
		const image = await page.evaluate(() => {
			const canvas = document.createElement('canvas')
			canvas.width = 360
			canvas.height = 180
			const ctx = canvas.getContext('2d')
			ctx.fillStyle = '#22446a'
			ctx.fillRect(0, 0, canvas.width, canvas.height)
			return canvas.toDataURL('image/jpeg').split(',')[1]
		})
		const proposal = {
			id: randomUUID(),
			tool,
			status: 'prepared',
			project_ids: [project.id],
			units: 1,
			arguments: args,
			before: JSON.stringify({ project_id: project.id, project_title: project.title, has_background: false }),
			after: '',
		}
		const after = {
			has_background: true,
			source_id: source,
			content_id: content,
			source: 'web',
			host,
			file_name: file,
			width: 1024,
			height: 512,
			reused: false,
			size: 45678,
		}
		const operation = (preview_jpeg) => ({ ...proposal, after: JSON.stringify({ ...after, preview_jpeg }) })
		const now = new Date().toISOString()
		const turn = {
			id: randomUUID(),
			started: now,
			status: 'awaiting_approval',
			prompt: 'Use the web image as the harbor project background.',
			result: { model: 'fixture', pending: operation(desktop ? image : `https://${host}/${file}`) },
		}
		const snapshot = { ...chat, unread: false, turns: [turn] }
		const choices = []
		await page.route(base + path, (route) => route.fulfill({ json: snapshot }))
		await page.route(base + path + '/review', (route) => {
			const { decision, operation_id, turn_id } = route.request().postDataJSON()
			assert.equal(operation_id, proposal.id)
			assert.equal(turn_id, turn.id)
			choices.push(decision)
			turn.status = 'completed'
			turn.finished = now
			delete turn.result.pending
			turn.result.reply = reply
			if (decision === 'approve') {
				turn.result.operations = [{ ...operation(image), status: 'succeeded', verified: true }]
				turn.result.actions = [
					{
						tool,
						arguments: args,
						result_ref: proposal.id,
						success: true,
						result: JSON.stringify({
							...after,
							project_id: project.id,
							drive_file_id: 104,
							operation_id: proposal.id,
							verified: true,
						}),
					},
				]
			}
			return route.fulfill({ json: snapshot })
		})
		await navigate(chat.id, open)
		await open.click()
		const preview = review.locator('.ar-image-review')
		await expect(preview).toContainText(project.title)
		if (!desktop) {
			await expect(preview.getByRole('img')).toHaveCount(0)
			await expect(receipt).toHaveCount(0)
			assert.deepEqual(problems, [])
			turn.result.pending = operation(image)
			await page.reload({ waitUntil: 'domcontentloaded' })
			await open.click()
		}
		await expect(preview).toContainText(host)
		await expect(preview).toContainText('1024 × 512')
		await expect(preview).toContainText('People who can see this project will see the image.')
		const rendered = preview.getByRole('img', { name: file })
		await expect(rendered).toHaveAttribute('src', /^data:image\/jpeg;base64,/)
		await expect.poll(() => rendered.evaluate((element) => element.naturalWidth)).toBe(360)
		assert.ok(await review.evaluate((node) => node.scrollWidth <= node.clientWidth + 1))
		await expect(receipt).toHaveCount(0)
		await page.screenshot({ path: join(evidence, `web-image-preview-${width}.png`) })
		await review.getByRole('button', { name: desktop ? 'Approve' : 'Reject', exact: true }).click()
		await expect(page.getByText(reply, { exact: true })).toBeVisible()
		if (desktop) {
			await expect(receipt.getByRole('link', { name: /harbor\.jpg/ })).toHaveAttribute(
				'href',
				'/drive?file=104',
			)
			await expect(receipt.getByRole('link', { name: /Check project background/ })).toHaveAttribute(
				'href',
				setting,
			)
			await page.screenshot({ path: join(evidence, 'web-image-approved-fixture.png') })
		} else {
			await expect(receipt).toHaveCount(0)
		}
		assert.deepEqual(choices, [desktop ? 'approve' : 'reject'])
		await withoutImage()
		assert.deepEqual((await call(path)).turns ?? [], [])
		assert.deepEqual(problems, [])
		console.log(
			`PASS ${width}px scripted web-source proposal displays a local preview with no external requests or actual writes, then ${choices[0]}`,
		)
	} catch (error) {
		await page.screenshot({ path: join(evidence, `web-image-failure-${width}.png`) }).catch(() => {})
		throw error
	} finally {
		await context.close()
	}
}

try {
	await check(1440, users[0])
	await check(320, users[1])
} finally {
	await browser.close()
}
