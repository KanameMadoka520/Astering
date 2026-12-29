import assert from 'node:assert/strict'

const date = '2026-11-03'
const local = (hour, minute = 0) => new Date(Date.UTC(2026, 10, 3, hour - 8, minute)).toISOString()
const cases = [
	{ title: '短时间点 Start marker', start_date: local(2) },
	{ title: '一分钟安排 Brief meeting', start_date: local(5), end_date: local(5, 1) },
	{ title: '截止节点 Deadline marker', due_date: local(8) },
	{ title: '并行安排 Alpha overlap', start_date: local(11), end_date: local(11, 5) },
	{ title: '并行安排 Bravo overlap', start_date: local(11, 1), end_date: local(11, 6) },
	{ title: '并行安排 Charlie overlap', start_date: local(11, 2), end_date: local(11, 7) },
	{ title: '结束节点 End marker', end_date: local(15) },
]
const appearances = [
	[0, ['02:00']],
	[1, ['05:00', '05:01']],
	[2, ['08:00']],
	[6, ['15:00']],
]

async function textMetrics(card, selectors) {
	return card.evaluate((element, parts) => {
		const frame = element.getBoundingClientRect()
		return parts.map((selector) => {
			const text = element.querySelector(selector)
			if (!text) return { selector, missing: true }
			const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT)
			let glyph
			for (let node = walker.nextNode(); node; node = walker.nextNode()) {
				const offset = node.textContent?.search(/\S/) ?? -1
				if (offset < 0) continue
				const range = document.createRange()
				range.setStart(node, offset)
				range.setEnd(node, offset + 1)
				glyph = range.getBoundingClientRect()
				break
			}
			const box = text.getBoundingClientRect()
			return {
				selector,
				rendered: !!glyph?.height,
				line: Number.parseFloat(getComputedStyle(text).lineHeight),
				height: box.height,
				clip: glyph
					? Math.max(
							frame.top - glyph.top,
							glyph.bottom - frame.bottom,
							frame.left - glyph.left,
							glyph.right - frame.right,
						)
					: null,
			}
		})
	}, selectors)
}

export async function shortEvents({ actor, go, shot, newProject, make, expect, legacy, step }) {
	const reports = []
	for (const [width, language, username] of [
		[1440, 'en', 'reader'],
		[2048, 'en', 'editor'],
		[390, 'zh-CN', 'mapper'],
		[320, 'en', 'visitor'],
	]) {
		const person = await actor(username, width, language, 'Asia/Shanghai')
		const project = await newProject(person, 'Survey instruments')
		for (const row of cases) await make(person, project.id, row)
		const { page } = person
		const days = page.locator('[data-timeline-date]')
		const track = page.locator('[data-timeline-date="' + date + '"]')
		const cards = track.locator(legacy ? '.calendar-event' : '.event')
		const overflow = track.locator(legacy ? '.calendar-time-overflow' : '.overflow')
		const press = (node) => (width < 500 ? node.tap() : node.click())
		let reads = 0
		page.on('request', (request) => {
			if (request.method() === 'GET' && new URL(request.url()).pathname === '/api/v2/tasks/calendar') reads++
		})
		for (const zoom of width === 320 ? [100, 25, 250] : [100, 25]) {
			step('weekly short events ' + width + ' px / ' + zoom + '%')
			await go(
				person,
				'/calendar?' +
					new URLSearchParams({ view: 'week', date, project: String(project.id), zoom: String(zoom) }),
				async () => {
					await expect(days).toHaveCount(7)
				},
			)
			const previousReads = reads
			const measurements = []
			for (const [index, times] of appearances) {
				const card = cards.filter({ hasText: cases[index].title })
				await expect(card).toHaveCount(1)
				await card.scrollIntoViewIfNeeded()
				for (const time of times) await expect(card).toContainText(time)
				const metrics = await textMetrics(
					card,
					legacy ? ['.calendar-event-title', '.calendar-event-time'] : ['b', 'small'],
				)
				for (const metric of metrics) {
					const label = cases[index].title + ' ' + metric.selector
					assert.equal(metric.rendered, true, label + ' has visible text')
					assert.ok(metric.height + 1 >= metric.line, label + ' has a full line')
					assert.ok(metric.clip <= 1, label + ' first glyph is inside the card')
				}
				measurements.push({ title: cases[index].title, metrics })
				if (index === 1) await shot(page, width + '-short-' + zoom)
			}
			const collapsed = await overflow.count()
			assert.ok(collapsed <= 1)
			const groupedCount = collapsed
				? Number(
						legacy
							? await overflow.getAttribute('data-overflow-count')
							: (await overflow.getAttribute('aria-label')).match(/\d+$/)?.[0],
					)
				: 0
			const visible = await cards.filter({ hasText: /overlap/ }).count()
			assert.equal(visible + groupedCount, 3)
			if (collapsed) await press(overflow)
			else if (legacy)
				await press(
					page.locator('.calendar-time-date').filter({ has: page.locator('time[datetime="' + date + '"]') }),
				)
			else {
				const header = page.locator('.calendar-screen .heads button[aria-pressed="true"]').first()
				await header.dblclick()
			}
			if (!legacy) {
				const showFull = page.getByRole('button', {
					name: language === 'en' ? 'Show full day' : '查看当天全部安排',
					exact: true,
				})
				if (await showFull.isVisible()) await press(showFull)
			}
			const selected = page
				.locator(legacy ? '#calendar-selected-day' : 'dialog[open]')
				.locator('[data-agenda-date="' + date + '"]')
			await expect(selected).toBeVisible()
			for (const row of cases) await expect(selected).toContainText(row.title)
			assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
			assert.equal(reads, previousReads)
			assert.deepEqual(person.writes, [])
			await shot(page, width + '-short-full-day-' + zoom)
			reports.push({ width, zoom, measurements, groupedCount, visible })
		}
		await person.context.close()
	}
	console.log(
		legacy ? '.81' : 'candidate',
		'nine short-event week cases with real schedule, no writes or range reads while inspecting',
	)
	return reports
}
