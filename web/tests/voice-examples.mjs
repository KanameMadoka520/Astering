import assert from 'node:assert/strict'

// Mirrors .81 voice-navigation:56, :367 and :408. The test speaks through
// the editable field or one visible sample, never through an ASR substitute.
export async function destinations({
	page,
	api,
	base,
	width,
	zh,
	legacy,
	expect,
	inside,
	shot,
	mode,
	alpha,
	board,
	panel,
	field,
	open,
	say,
	arrive,
}) {
	const shortcuts = mode === 'spoken-shortcuts'
	const space = shortcuts
		? null
		: await api('/compass/spaces', {
				title: 'Voice notebook',
				theme: 'nebula',
				introduction: '',
				motto: '',
				team_id: 0,
			})
	await page.goto(base + '/')
	const origin = await page.evaluate(() => performance.timeOrigin)
	const press = (el) => (width < 840 ? el.tap() : el.click())
	async function settle() {
		if (legacy) await expect(panel).toBeHidden()
		else await expect(panel).toHaveClass(/minimal/)
	}
	async function visit(words, path, query = {}) {
		console.log('visit', width, words, path)
		await say(words)
		await arrive(path)
		for (const [key, value] of Object.entries(query))
			await expect(page).toHaveURL((url) => url.searchParams.get(key) === value)
		await settle()
	}
	if (shortcuts) {
		for (const row of [
			['我的笔记', '/notes'],
			['打开网盘', '/drive'],
			['所有项目', '/projects'],
			['打开星海的看板', board],
			['打开当前项目的历史版本', '/projects/' + alpha.id + '/versions'],
			['去年完成的项目', '/projects/history', { tab: 'lifecycle' }],
			['打开近期', '/tasks/by/upcoming'],
			['打开星图', '/compass'],
			['查看自动化', '/automations'],
			['我的团队', '/teams'],
			['标签', '/labels'],
			['打开设置', legacy ? '/user/settings/general' : '/user/settings'],
			['显示我的头像', '/user/settings/avatar'],
			['邮箱地址', '/user/settings/email-update'],
			['打开公开主页', '/user/settings/showcase'],
			['打开通知设置', '/user/settings/push'],
			['查看存储空间', '/user/settings/storage'],
			['打开我的登录设备', '/user/settings/sessions'],
			['打开模型设置', '/user/settings/ai', { tab: 'chat' }],
			['打开阿罗娜', '/ai'],
			['回到工作台', '/'],
		])
			await visit(...row)
	} else {
		const swap = panel.locator('[data-navigation-swap]')
		const sample = (key) => panel.locator('[data-navigation-example="' + key + '"]')
		const time = page.locator(legacy ? '.calendar-focus-time' : '[data-voice-time]')
		const viewport = page.locator(
			legacy ? '.calendar-time-scroll' : 'main .viewport:has([data-timeline-date])',
		)
		const position = () => viewport.evaluate((el) => el.scrollTop)
		async function visibleTime(value) {
			await expect(time).toHaveText(value)
			await expect(time).toBeInViewport()
			if (!legacy) {
				await expect
					.poll(() =>
						time.evaluate((el) => {
							const rect = el.getBoundingClientRect()
							const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
							return !!hit && (hit === el || el.contains(hit))
						}),
					)
					.toBe(true)
				await expect(time).toHaveAttribute('datetime', /Z$/)
			}
		}
		await open()
		await expect(sample('calendar')).toBeVisible()
		await inside(panel, width, 'panel')
		if (!legacy) {
			await field.fill('草稿')
			await expect(swap).toHaveCount(0)
			await field.fill('')
		}
		await shot('voice-examples')
		for (const key of ['clock', 'sliders', 'star', 'calendar', 'calendar-check']) {
			await press(swap)
			await expect(sample(key)).toBeVisible()
			await expect(panel.locator('[data-navigation-example] svg')).toHaveCount(4)
			for (const item of await panel.locator('[data-navigation-example]').all()) {
				await inside(item, width, 'sample label')
				if (!legacy) assert.ok((await item.boundingBox()).height >= 44)
			}
			assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
		}
		await press(sample('calendar-check'))
		await settle()
		await visibleTime('15:00')
		await shot('voice-time')
		await visit('打开星海的看板', board)
		await expect(page.locator(legacy ? '.kanban' : '[data-board]')).toBeVisible()
		await visit(zh ? '二〇二七年一月三日的日历' : 'Calendar for 2027-01-03', '/calendar', {
			view: 'day',
			date: '2027-01-03',
		})
		await visit('2027年1月3日晚上九点半', '/calendar', { at: '21:30' })
		await visibleTime('21:30')
		const evening = await position()
		await visit('Calendar 2027-01-03 06:30', '/calendar', { at: '06:30' })
		await visibleTime('06:30')
		await expect.poll(position).toBeLessThan(evening)
		await visit('2027年1月4日下午三点一刻', '/calendar', { at: '15:15' })
		await visibleTime('15:15')
		await shot('voice-time-quarter')
		await say('回到顶部')
		await expect.poll(position).toBe(0)
		await say('往下翻一屏')
		await expect.poll(position).toBeGreaterThan(0)
		await expect(page).toHaveURL((url) => url.searchParams.get('at') === '15:15')
		const library = '/compass/spaces/' + space.id
		if (!legacy) {
			await visit('我之前给自己定的那些规矩', library, { kind: 'principle' })
			await expect(page.locator('#compass-library')).toBeVisible()
			await visit('打开网盘', '/drive')
		}
		await visit(zh ? '星图里的原则' : 'show my principles', library, { kind: 'principle' })
		await expect(page).toHaveURL((url) => url.hash === '#compass-library')
		await expect(page.locator('#compass-library')).toBeVisible()
		await visit('打开星图里的行动纲领', library, { kind: 'action' })
		await visit('打开语音识别设置', '/user/settings/ai', { tab: 'transcription' })
		await visit('M C P', '/user/settings/ai', { tab: 'mcp' })
		await visit('回到工作台', '/')
		await visit('我的逾期任务', '/', { view: 'overdue' })
	}
	assert.equal(await page.evaluate(() => performance.timeOrigin), origin)
}
