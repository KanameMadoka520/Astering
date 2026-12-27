import { expect } from '@playwright/test'
// Only replace the authorized read response for an isolated fixture. The Rust
// domain suite tests the proposed and committed changes in the real database.
export async function boardReview(p, base, shot, name, id) {
	const version = '8'.repeat(64),
		view = { project_id: 31, view_id: 19 }
	const args = { ...view, bucket_id: 7, task_ids: [75, 13], order_version: version }
	const old = {
		...view,
		bucket_id: 7,
		order_version: version,
		items: [
			{ id: 13, project_id: 31, title: '复查设备', rank: 4, next_rank: 8 },
			{ id: 75, project_id: 31, title: '沿岸调查 · 风速记录和仪器校正', rank: 8, next_rank: 7 },
		],
	}
	const item = {
		id: '0c1ea877-d724-48fa-b9c2-1826918ed527',
		status: 'prepared',
		project_ids: [31],
		version,
		approved: false,
		verified: false,
	}
	let pending = {
		...item,
		tool: 'reorder_view_tasks',
		arguments: JSON.stringify(args),
		before: JSON.stringify(old),
		after: JSON.stringify(args),
	}
	const path = '**/api/v2/ai/conversations/' + id
	await p.route(path, async (route) => {
		if (route.request().method() !== 'GET') return route.continue()
		const response = await route.fetch()
		expect(response.ok()).toBe(true)
		const data = await response.json()
		data.turns = [
			{
				id: '66eced74-77b0-400c-b84c-0da1f66a6b93',
				started: '2026-03-01T04:05:06Z',
				status: 'awaiting_approval',
				prompt: '请核对安排。',
				result: { pending, stage: 'review' },
			},
		]
		await route.fulfill({ response, json: data })
	})
	const range = p.locator('.ar-config[open] .ar-board-review')
	const menu = p.locator('.ar-config[open]')
	const open = async () => {
		await p.goto(base + 'ai?chat=' + id)
		await p.locator('.ar-waiting button.solid').click()
		await expect(range).toBeVisible()
		expect(await menu.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
	}
	await open()
	await expect(range.locator('tbody tr')).toHaveCount(2)
	await expect(range.locator('tbody tr').first()).toContainText('#75')
	await expect(range.locator('tbody tr').first().locator('td').first()).toHaveText('8')
	await expect(range.locator('tbody tr').first().locator('td:nth-child(2)')).toHaveText('7')
	expect(
		await range
			.locator('thead th')
			.first()
			.evaluate((h) => h.offsetHeight < 50),
	).toBe(true)
	await expect(menu.locator('button.solid')).toBeInViewport()
	await shot(p, name + '-manual-ranks')
	await menu.locator('summary').click()
	await expect(menu.locator('pre').first()).toContainText('next_rank')
	await menu.locator('textarea').fill('{}')
	await expect(range).toHaveCount(0)
	await expect(menu.locator('button.solid')).toHaveCount(0)
	await p.keyboard.press('Escape')
	const saved = { project_id: -8, view_id: 20 }
	const target = { ...saved, task_id: 15, bucket_id: 8 }
	pending = {
		...item,
		project_ids: [],
		tool: 'move_task_to_bucket',
		arguments: JSON.stringify(target),
		before: JSON.stringify({
			...saved,
			bucket_id: 3,
			bucket_title: '待办',
			done_bucket_id: 8,
			task: { id: 15, title: '每周例会', project_id: 31, done: false, repeat_after: 604800 },
		}),
		after: JSON.stringify({
			...target,
			bucket_title: '已完成',
			target_bucket_id: 3,
			target_title: '待办',
			effect: 'advance',
			other_board_count: 2,
			done: false,
		}),
	}
	await open()
	await expect(range).toContainText(/重复任务|recurring task/)
	await expect(range).toContainText(/个人筛选|Personal filter/)
	await expect(range).toContainText('#31')
	await expect(range).toContainText(/另外 2 个看板|2 other boards/)
	await shot(p, name + '-weekly')
	await p.keyboard.press('Escape')
	await p.unroute(path)
	console.log('Board order preview, stale edited arguments and saved-filter recurring return OK', name)
}
