import assert from 'node:assert/strict'

const date = '2026-11-03'
const description = 'Read the reserve battery meter before leaving the station.'
const sizes = [
	[2048, 1070, 'zh-CN', 200],
	[1440, 900, 'en', 220],
	[1280, 720, 'zh-CN', 260],
	[820, 900, 'en'],
	[768, 900, 'zh-CN'],
	[390, 844, 'zh-CN', 280],
	[320, 740, 'en', 280],
]

export async function calendarToolbar({ actor, go, shot, newProject, make, expect, legacy, step }) {
	const firstScreens = []
	let deepLink
	let desktop
	let touch
	for (const [label, width, locale] of [
		['mapper', 2048, 'zh-CN'],
		['mapper', 1440, 'en'],
		['calendar-touch-cn', 390, 'zh-CN'],
		['calendar-touch-cn', 320, 'en'],
	]) {
		const zh = locale === 'zh-CN'
		const mobile = width <= 768
		const reused = mobile ? touch : desktop
		const person = reused ? reused.person : await actor(label, width, locale)
		const { page, context } = person
		if (reused) await person.settings({ language: locale })
		let fixture = reused
		if (!fixture) {
			const project = await newProject(
				person,
				zh
					? '跨团队长期研发与个人安排——用于验证日历工具栏在长项目名称下仍可正常筛选与浏览'
					: 'Long-running research and personal planning across teams with an intentionally long project name',
			)
			const data = { start_date: date + 'T01:00:00Z', end_date: date + 'T02:00:00Z' }
			const ordinary = await make(person, project.id, {
				...data,
				title: 'Ordinary station sweep',
				priority: 1,
			})
			const high = await make(person, project.id, {
				...data,
				title: 'Reserve battery audit',
				description: `<p>${description}</p>`,
				priority: 4,
				done: true,
			})
			const other = await newProject(person, 'West wing')
			const unrelated = await make(person, other.id, {
				title: 'Separate project alarm',
				start_date: date + 'T03:00:00Z',
				end_date: date + 'T04:00:00Z',
				priority: 5,
			})
			fixture = { person, project, ordinary, high, unrelated }
			if (mobile) touch = fixture
			else desktop = fixture
		}
		const { project, ordinary, high, unrelated } = fixture
		const view = page.getByRole('combobox', {
			name: zh ? (legacy ? '日历视图' : '视图') : legacy ? 'Calendar view' : 'View',
			exact: true,
		})
		const filters = legacy
			? page.locator('.calendar-filter-toggle')
			: page.getByRole('button', { name: zh ? '筛选' : 'Filters', exact: true })
		const projectFilter = page.getByRole('combobox', {
			name: zh ? (legacy ? '日历项目筛选' : '按项目筛选') : legacy ? 'Calendar project' : 'Filter project',
			exact: true,
		})
		const displayName = zh ? '显示设置' : legacy ? 'Display options' : 'Display settings'
		const display = page.getByRole('button', { name: displayName, exact: true })
		const allProjects = projectFilter.locator('option:checked')
		const allProjectsText = zh ? '全部可访问项目' : legacy ? 'All accessible projects' : 'All projects'
		const hidden = page.getByRole('checkbox', {
			name: zh ? '隐藏已完成' : legacy ? 'Hide completed' : 'Hide done',
			exact: true,
		})
		const priority = page.getByRole('checkbox', {
			name: zh ? (legacy ? '只看高优先级' : '高优先级') : legacy ? 'High priority only' : 'High priority',
			exact: true,
		})
		const agenda = legacy ? '.calendar-agenda-events' : '.agenda-list [data-agenda-date]'
		const card = (id, tab = page) => tab.locator(`${agenda} [data-task-id="${id}"]`).first()
		const content = page.locator(
			mobile
				? legacy
					? '.calendar-date-panel'
					: '.calendar-screen .calendar-content'
				: legacy
					? '.calendar-time-scroll'
					: '.calendar-screen .viewport',
		)
		const actions = page.locator(legacy ? '.calendar-mobile-actions' : '.calendar-screen > footer.mobile')
		for (const [w, h, lang, maxTop] of sizes.filter(
			([w, , lang]) => lang === locale && w <= 768 === mobile,
		)) {
			step(`${w} ${lang} default view, first-screen schedule and long project name`)
			await page.setViewportSize({ width: w, height: h })
			const event = mobile
				? card(ordinary.id)
				: page
						.locator(
							legacy
								? `.calendar-time-body [data-task-id="${ordinary.id}"]`
								: `[data-event^="${ordinary.id}:range:"]`,
						)
						.first()
			await go(person, `/calendar?date=${date}`, () => expect(event).toBeVisible())
			if (legacy || mobile) await expect(view).toHaveValue(mobile ? 'agenda' : 'week')
			const top = () => content.evaluate((element) => element.getBoundingClientRect().top)
			const contentTop = await top()
			const geometry = await page.evaluate(() => ({
				width: innerWidth,
				scrollWidth: document.documentElement.scrollWidth,
				scrollY,
			}))
			assert.equal(geometry.width, w)
			assert.equal(geometry.scrollY, 0)
			assert.ok(geometry.scrollWidth <= w)
			if (maxTop)
				assert.ok(contentTop <= maxTop, `${w} first content starts at ${contentTop}px, expected ≤${maxTop}px`)
			await shot(page, `${w}-${lang}-initial`)
			const data = { width: w, language: lang, contentTop }
			const infinite = await content.evaluate(
				(element) =>
					element
						.getAnimations({ subtree: true })
						.filter(
							(animation) =>
								animation.playState === 'running' && animation.effect?.getTiming().iterations === Infinity,
						).length,
			)
			assert.equal(infinite, 0, 'idle schedule does not animate in reduced-motion mode')
			if (mobile) {
				const first = await event.boundingBox()
				const footer = await actions.boundingBox()
				assert.ok(first && footer)
				assert.ok(
					first.y >= 0 && first.y + first.height <= Math.min(h, footer.y),
					`${w} schedule ends at ${first.y + first.height}px and quick actions start at ${footer.y}px`,
				)
				await expect(filters).toHaveAttribute('aria-expanded', 'false')
				await expect(projectFilter).not.toBeVisible()
				const buttons = legacy
					? '.calendar-command-bar button:visible, .calendar-mobile-actions button:visible'
					: '.calendar-screen .cal-controls button:visible, .calendar-screen > footer.mobile button:visible'
				const touch = await page.locator(buttons).evaluateAll((elements) =>
					elements.map((element) => {
						const { width, height } = element.getBoundingClientRect()
						return Math.min(width, height)
					}),
				)
				assert.ok(touch.length > 2)
				data.minTarget = Math.min(...touch)
				assert.ok(data.minTarget >= 44, `${w} smallest toolbar touch target is ${data.minTarget}px`)
			} else {
				if (!(await projectFilter.isVisible())) await filters.click()
				await expect(projectFilter).toHaveCount(1)
				await expect(allProjects).toHaveText(allProjectsText)
				await projectFilter.selectOption(String(project.id))
				await expect(projectFilter).toHaveValue(String(project.id))
				const box = await projectFilter.boundingBox()
				assert.ok(box && box.x + box.width <= w)
				const before = await top()
				await display.click()
				const option = page.locator('#calendar-display-fields').getByRole('slider')
				await expect(
					legacy ? option : page.getByRole('dialog', { name: displayName, exact: true }),
				).toBeVisible()
				await expect.poll(top).toBeCloseTo(before, 1)
				await page.keyboard.press('Escape')
				await expect.poll(top).toBeCloseTo(before, 1)
				data.displayShift = (await top()) - before
			}
			firstScreens.push(data)
		}

		if (mobile) {
			step(`${width} ${locale} schedule filters and zoom survive a hard reload`)
			if (width === 390) {
				await view.selectOption('day')
				if (!(await display.isVisible())) await filters.tap()
				await display.tap()
				const sheet = page.getByRole('dialog', { name: displayName, exact: true })
				const slider = sheet.getByRole('slider', { name: /^时间轴缩放/ })
				await slider.press('Home')
				await expect(page).toHaveURL(/[?&]zoom=25(?:&|$)/)
				await shot(page, '390-zh-CN-display')
				await page.keyboard.press('Escape')
				await expect(sheet).toHaveCount(0)
				await display.tap()
				await expect(slider).toHaveValue('25')
				await page.keyboard.press('Escape')
			}
			await view.selectOption('month')
			await view.selectOption('agenda')
			if (!(await projectFilter.isVisible())) await filters.tap()
			await expect(projectFilter).toHaveCount(1)
			await expect(allProjects).toHaveText(allProjectsText)
			await projectFilter.selectOption(String(project.id))
			await priority.check()
			await hidden.uncheck()
			await filters.tap()
			const badge = filters.locator(legacy ? '.calendar-filter-count' : 'b')
			async function assertAgenda(tab = page) {
				for (const [key, value] of Object.entries({
					view: 'agenda',
					date,
					project: String(project.id),
					important: '1',
					done: 'all',
				})) {
					assert.equal(new URL(tab.url()).searchParams.get(key), value)
				}
				await expect(card(ordinary.id, tab)).toHaveCount(0)
				await expect(card(unrelated.id, tab)).toHaveCount(0)
				await expect(card(high.id, tab)).toBeVisible()
				if (!legacy && !zh) {
					await expect(tab.locator('.cal-controls .period')).toContainText(/\b1 task\b/)
					await expect(tab.locator('.agenda-list .stats')).toContainText(/\b1\s+event\b/)
				}
			}
			await expect(badge).toHaveText('3')
			await assertAgenda()
			step(`${width} ${locale} opens a filtered agenda after a hard reload`)
			await page.reload()
			await expect(badge).toHaveText('3')
			await assertAgenda()
			if (width === 390) assert.equal(new URL(page.url()).searchParams.get('zoom'), '25')
			await shot(page, `${width}-${locale}-filtered-agenda`)

			if (width === 320) {
				step('320 copied task URL opened in an independent browser tab')
				const marker = await page.evaluateHandle(() => document.documentElement)
				await card(high.id).tap()
				await expect(page.locator('dialog[open]').getByText(description, { exact: true })).toBeVisible()
				const { pathname, search } = new URL(page.url())
				const tab = await context.newPage()
				const viewport = page.viewportSize()
				assert.ok(viewport)
				await tab.setViewportSize(viewport)
				const detailText = tab.getByText(description, { exact: true })
				await go({ page: tab }, pathname + search, () => expect(detailText).toBeVisible())
				assert.equal(await tab.evaluate(() => innerWidth), 320)
				await shot(tab, '320-copied-task-link')
				if (legacy) {
					await expect(tab.locator('dialog[open]')).toHaveCount(0)
					await expect(tab.locator('.calendar-date-panel')).toHaveCount(0)
				} else {
					await expect(tab.locator('dialog[open]')).toBeVisible()
					await tab.keyboard.press('Escape')
					await expect(tab.locator('dialog[open]')).toHaveCount(0)
					await assertAgenda(tab)
				}
				await page.keyboard.press('Escape')
				await expect(page.locator('dialog[open]')).toHaveCount(0)
				await assertAgenda()
				assert.equal(await marker.evaluate((node) => node === document.documentElement), true)
				deepLink = { width, freshTab: true, agendaRetainedAfterClose: !legacy, originalSameDocument: true }
			}
		}
		assert.deepEqual(person.writes, [])
		assert.deepEqual(person.errors, [])
		if (reused) await context.close()
	}
	return { firstScreens, deepLink, browserWrites: 0 }
}
