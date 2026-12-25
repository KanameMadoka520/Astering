import type {Page} from '@playwright/test'
import {test, expect} from '../../support/fixtures'

// No model runs here: a scripted conversation server holds one turn that is paused for review, and the review
// endpoint records each decision the card sends.

type Json = Record<string, unknown>

type ReviewBody = {
	turn_id: string
	operation_id: string
	decision: string
	arguments: string
	answer: string
}

type FixtureTurn = {
	id: string
	request_id: string
	prompt: string
	status: 'awaiting_approval' | 'paused' | 'completed'
	started: string
	result: {
		stage: string
		model: string
		reply: string
		pause?: 'review' | 'budget'
		pending?: Json
		budget: Json
		steps: Json[]
		actions: Json[]
	}
}

const OPERATION_ID = 'operation-delete-archive'
const DELETE_ARGS = JSON.stringify({project_id: 7, view_id: 28, bucket_id: 41})

// Shapes follow planDeleteBucket in pkg/routes/api/v2/tcy_ai_buckets.go. The snapshot describes the bucket and where
// its tasks go; the after object is the board once it is gone. Deleting a bucket never deletes its tasks.
const BEFORE = [{
	id: 41,
	title: 'Archive',
	bucket_id: 41,
	view_id: 28,
	project_id: 7,
	limit: 0,
	is_default_bucket: false,
	is_done_bucket: false,
	tasks_moved: 3,
	done_tasks_moved: 1,
	tasks_deleted: 0,
	move_to_bucket_id: 40,
	move_to_bucket_title: 'Done later',
	clears: [],
	task_done_state: 'unchanged',
	sample_tasks: [
		{id: 101, title: 'Draft FAQ', done: false},
		{id: 102, title: 'Polish release notes', done: false},
		{id: 103, title: 'Retire old mockups', done: true},
	],
	hidden_sample_tasks: 0,
}]
const AFTER = {
	deleted_bucket_id: 41,
	tasks_moved: 3,
	move_to_bucket_id: 40,
	default_bucket_id: 40,
	done_bucket_id: 0,
	tasks_deleted: 0,
}

function toolCall(id: string, name: string, args: string) {
	return {
		id,
		function: {
			name,
			arguments: args,
		},
	}
}

// A long run that has continued through many segments: the cumulative limits are far above the old 200/1000 ceiling.
function pausedTurn(): FixtureTurn {
	return {
		id: crypto.randomUUID(),
		request_id: crypto.randomUUID(),
		prompt: 'Tidy up the launch board',
		status: 'awaiting_approval',
		started: new Date().toISOString(),
		result: {
			stage: 'review',
			model: 'fixture',
			reply: '',
			pause: 'review',
			budget: {rounds: 388, round_limit: 400, operations: 36, operation_limit: 2000},
			pending: {
				id: OPERATION_ID,
				tool: 'delete_bucket',
				status: 'prepared',
				units: 1,
				project_ids: [7],
				version: 'fixture-version',
				arguments: DELETE_ARGS,
				before: JSON.stringify(BEFORE),
				after: JSON.stringify(AFTER),
			},
			steps: [{
				round: 388,
				model: 'fixture',
				streaming: true,
				duration_ms: 2100,
				text: 'The Archive bucket only holds old work; removing it keeps the board short.',
				tool_calls: [toolCall('call-388', 'delete_bucket', DELETE_ARGS)],
				usage: {reported: true, input: 52_000, output: 120},
			}],
			actions: [],
		},
	}
}

async function reviewServer(page: Page) {
	const turn = pausedTurn()
	const conversation = {
		id: crypto.randomUUID(),
		title: 'Tidy up the launch board',
		compactions: [],
		turns: [turn],
	}
	const reviews: ReviewBody[] = []
	await page.route('**/api/v2/ai/preferences', route => route.fulfill({json: {
		revision: 0,
		default_profile: 'ask',
		profiles: [],
	}}))
	await page.route('**/api/v2/ai/settings', route => route.fulfill({json: {
		connections: [{
			id: 'model',
			name: 'Fixture',
			kind: 'chat',
			protocol: 'openai-chat',
			base_url: 'https://fixture.example/v1',
			model: 'fixture',
			has_key: true,
		}],
		assistant: 'model',
		transcription: '',
		cleanup: '',
	}}))
	await page.route('**/api/v2/ai/prompt?*', route => route.fulfill({json: {
		system_prompt: 'Fixture prompt',
		tool_schema: '[]',
	}}))
	await page.route('**/api/v2/ai/conversations**', route => {
		const request = route.request()
		const [, id, action] = new URL(request.url()).pathname.split('/ai/conversations')[1].split('/')
		if (!id) {
			const items = [{
				id: conversation.id,
				title: conversation.title,
				turn_count: conversation.turns.length,
				running: false,
			}]
			return route.fulfill({json: {items, total: 1, total_pages: 1}})
		}
		if (id !== conversation.id) return route.fulfill({status: 404, json: {message: 'Not found'}})
		if (action === 'events') {
			const activity = {turn, compacting: false, compactions: []}
			return route.fulfill({
				status: 200,
				contentType: 'text/event-stream',
				body: `event: activity\ndata: ${JSON.stringify(activity)}\n\n`,
			})
		}
		if (action === 'review' && request.method() === 'POST') {
			const body = request.postDataJSON() as ReviewBody
			reviews.push(body)
			const op = turn.result.pending
			if (op && (op.tool === 'share_project' || op.tool === 'set_project_background')) {
				if (body.decision === 'edit' && body.operation_id === op.id) {
					const {permission} = JSON.parse(body.arguments)
					turn.result.pending = {
						...op,
						id: 'revised',
						arguments: body.arguments,
						after: JSON.stringify({permission, may_notify: true}),
					}
					return route.fulfill({json: conversation})
				}
				if (body.operation_id !== op.id) return route.fulfill({status: 409})
				const value = JSON.parse(String(op.arguments))
				const result = op.tool === 'share_project'
					? {...value, verified: true, effective_permission: value.permission}
					: {...value, drive_file_id: 104, file_name: 'harbor.jpg', has_background: true,
						content_id: 'b'.repeat(64), verified: true, reused: false}
				const approved = body.decision === 'approve'
				turn.status = 'completed'
				Object.assign(turn.result, {
					stage: 'completed',
					pending: undefined,
					pause: undefined,
					reply: approved ? 'Saved.' : 'Cancelled.',
					operations: [{...op, status: approved ? 'succeeded' : 'rejected', verified: approved}],
					actions: approved ? [{
						tool: op.tool,
						round: 388,
						result_ref: op.id,
						arguments: op.arguments,
						result: JSON.stringify(result),
						success: true,
					}] : [],
				})
				return route.fulfill({json: conversation})
			}
			if (body.decision === 'approve') {
				// The bucket was deleted and the run went on until this segment's round limit.
				turn.status = 'paused'
				Object.assign(turn.result, {
					stage: 'budget',
					pause: 'budget',
					pending: undefined,
					budget: {rounds: 400, round_limit: 400, operations: 37, operation_limit: 2000},
					actions: [{
						round: 388,
						tool: 'delete_bucket',
						arguments: DELETE_ARGS,
						result: JSON.stringify({deleted_bucket_id: 41, tasks_moved: 3, move_to_bucket_id: 40, tasks_deleted: 0}),
						success: true,
						duration_ms: 18,
					}],
				})
			}
			if (body.decision === 'continue') {
				turn.status = 'completed'
				Object.assign(turn.result, {
					stage: 'completed',
					pause: undefined,
					reply: 'Cleanup finished.',
					budget: {rounds: 403, round_limit: 420, operations: 37, operation_limit: 2100},
				})
			}
		}
		return route.fulfill({json: conversation})
	})
	return {conversation, turn, reviews}
}

for (const width of [1440, 390]) {
	test(`bucket deletion review shows where tasks go and a long run can still continue at ${width}px`, async ({
		authenticatedPage: page,
	}) => {
		const server = await reviewServer(page)
		await page.setViewportSize({width, height: 900})
		await page.goto(`/ai?chat=${server.conversation.id}`)
		const card = page.locator('section.agent-review')
		const impact = card.locator('section.bucket-impact')

		// The impact is visible without opening any JSON: tasks move, none are deleted.
		await expect(impact).toBeVisible()
		const moved = impact.locator('li[data-impact="tasks-moved"]')
		await expect(moved).toContainText('3')
		await expect(moved).toContainText('Done later')
		await expect(impact.locator('li[data-impact="tasks-deleted"]')).toHaveCount(1)
		// Bucket ids are not task fields: no generic task before/after table is built from them.
		await expect(card.getByRole('columnheader', {name: 'Field', exact: true})).toHaveCount(0)
		await expect(card.getByRole('cell', {name: /^(Destination project|project_id|view_id|bucket_id)$/})).toHaveCount(0)
		// The exact arguments stay available for checking.
		const exact = card.locator('details', {has: page.getByText('Show exact arguments', {exact: true})})
		await expect(exact).toHaveCount(1)
		await exact.locator('summary').click()
		await expect(exact.locator('pre')).toContainText('"bucket_id": 41')
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

		await card.getByRole('button', {name: 'Approve and continue', exact: true}).click()
		// Cumulative limits of 400 rounds and 2000 operations no longer block continuing.
		const next = card.getByRole('button', {name: 'Add budget and continue', exact: true})
		await expect(card).toContainText('400/400')
		await expect(next).toBeEnabled()
		await next.click()
		await expect(page.locator('.chat-markdown')).toHaveText('Cleanup finished.')
		expect(server.reviews.map(review => review.decision)).toEqual(['approve', 'continue'])
		expect(server.reviews[0]).toMatchObject({turn_id: server.turn.id, operation_id: OPERATION_ID})
		expect(server.reviews[1]).toMatchObject({turn_id: server.turn.id, decision: 'continue'})
	})
}

for (const width of [1440, 320]) {
	test(`project access uses the revised preview at ${width}px`, async ({authenticatedPage: page}) => {
		const {turn, conversation, reviews} = await reviewServer(page)
		await page.setViewportSize({width, height: 780})
		const member = {project_id: 7, user_id: 11, username: 'test-recipient', permission: 'read', request_review: true}
		const args = JSON.stringify(member)
		Object.assign(turn.result.pending!, {
			tool: 'share_project',
			arguments: args,
			before: JSON.stringify({
				...member,
				project_title: 'Harbor archive',
				permission: 'none',
				effective_permission: 'none',
				descendant_count: 2,
			}),
			after: JSON.stringify({permission: 'read', may_notify: true}),
		})
		turn.result.steps[0].tool_calls = [toolCall('share', 'share_project', args)]
		await page.goto(`/ai?chat=${conversation.id}`)
		const check = page.locator('.collaboration-review')
		await expect(check).toContainText('@test-recipient')
		await expect(check).toContainText('2 subprojects')
		await check.getByRole('combobox').selectOption('write')
		await expect(check.getByRole('combobox')).toHaveValue('write')
		expect(reviews.map(item => item.decision)).toEqual(['edit'])
		expect(JSON.parse(reviews[0].arguments)).toEqual({...member, permission: 'write'})
		expect(await check.evaluate(item => item.scrollWidth <= item.clientWidth + 1)).toBe(true)
		await page.getByRole('button', {name: 'Approve and continue', exact: true}).click()
		const receipt = page.locator('.collaboration-receipt')
		await expect(receipt).toContainText('Can edit')
		await expect(receipt.getByRole('link')).toHaveAttribute('href', '/projects/7/settings/share')
		expect(reviews[1]).toMatchObject({operation_id: 'revised', decision: 'approve'})
	})

	test(`project preview is local and only approval exposes a verified Drive link at ${width}px`, async ({authenticatedPage: page}) => {
		const {turn, conversation, reviews} = await reviewServer(page)
		await page.setViewportSize({width, height: 730})
		const external: string[] = []
		page.on('request', request => {
			if (request.url().startsWith('https://images.example.org/')) external.push(request.url())
		})
		const preview = await page.evaluate(() => {
			const image = document.createElement('canvas')
			image.width = 360
			image.height = 180
			const ctx = image.getContext('2d')!
			ctx.fillStyle = '#22446a'
			ctx.fillRect(0, 0, image.width, image.height)
			return image.toDataURL('image/jpeg').split(',')[1]
		})
		const source = 'a'.repeat(64)
		const args = JSON.stringify({project_id: 7, source_id: source, request_review: true})
		Object.assign(turn.result.pending!, {
			tool: 'set_project_background',
			arguments: args,
			before: JSON.stringify({project_id: 7, project_title: 'Harbor archive', has_background: false}),
			after: JSON.stringify({
				preview_jpeg: preview,
				has_background: true,
				file_name: 'harbor.jpg',
				source_id: source,
				content_id: 'b'.repeat(64),
				source: 'web',
				host: 'images.example.org',
				width: 1024,
				height: 512,
				reused: false,
				size: 45678,
			}),
		})
		turn.result.steps[0].tool_calls = [toolCall('picture', 'set_project_background', args)]
		await page.goto(`/ai?chat=${conversation.id}`)
		const check = page.locator('.collaboration-review')
		await expect(check).toContainText('Harbor archive')
		await expect(check).toContainText('images.example.org')
		await expect.poll(() => check.getByRole('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(360)
		expect(await check.evaluate(item => item.scrollWidth <= item.clientWidth + 1)).toBe(true)
		await expect(page.locator('.collaboration-receipt')).toHaveCount(0)
		if (width === 320) {
			await page.getByRole('button', {name: 'Reject this operation'}).click()
			await expect(page.locator('.chat-markdown')).toHaveText('Cancelled.')
			await expect(page.locator('.collaboration-receipt')).toHaveCount(0)
			expect(reviews[0].decision).toBe('reject')
		} else {
			await page.getByRole('button', {name: 'Approve and continue'}).click()
			const receipt = page.locator('.collaboration-receipt')
			await expect(receipt.getByRole('link', {name: /harbor\.jpg/})).toHaveAttribute('href', '/drive?file=104')
			await expect(receipt.getByRole('link', {name: /View background/})).toHaveAttribute('href', '/projects/7/settings/background')
			expect(reviews[0].decision).toBe('approve')
		}
		expect(external).toEqual([])
	})
}
