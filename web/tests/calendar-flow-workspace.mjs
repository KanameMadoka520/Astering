import assert from 'node:assert/strict'

export async function workspace({ actor, go, shot, newProject, make, expect, legacy }) {
	const states = []
	for (const { width, theme } of [
		{ width: 320, theme: 'dark' },
		{ width: 390, theme: 'light' },
	]) {
		const person = await actor('calendar-workspace-' + width, width, 'zh-CN')
		const { page } = person
		await page.emulateMedia({ colorScheme: theme === 'dark' ? 'light' : 'dark' })
		await person.settings({ frontend_settings: { color_schema: theme } })
		const project = await newProject(person, '实地观察与值班记录')
		const title = '湿地监测手机复核 ' + width
		await make(person, project.id, { title, due_date: new Date(Date.now() - 1000).toISOString() })
		await go(person, '/')
		if (legacy) await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`))
		else await expect(page.locator('html')).toHaveAttribute('data-tone', theme)
		const welcome = page.locator(legacy ? '.guide-welcome' : '.desk .welcome')
		await expect(welcome).toBeVisible()
		const card = await welcome.boundingBox()
		const action = legacy ? welcome.locator('.guide-button.primary') : welcome.locator('button.learn')
		const hit = await action.boundingBox()
		assert.ok(card && hit && card.x >= 0 && card.x + card.width <= width + 1)
		assert.ok(hit.width > card.width * 0.6)
		if (!legacy) assert.ok(hit.height >= 44)
		await shot(page, width + '-' + theme + '-welcome')
		const dismissal = legacy ? '不再显示首次提示' : '收起指南提示'
		await welcome.getByRole('button', { name: dismissal, exact: true }).tap()
		await expect(welcome).toHaveCount(0)
		await expect(page.getByText(title, { exact: true }).first()).toBeVisible()
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
		await shot(page, width + '-' + theme + '-workspace')
		if (!legacy) {
			const row = page.locator('.agenda .item').filter({ hasText: title })
			const label = row.getByText('已过截止时间', { exact: true })
			await expect(label).toBeVisible()
			const lines = await label.evaluate((element) => {
				const range = document.createRange()
				range.selectNodeContents(element)
				return new Set([...range.getClientRects()].map((rect) => rect.y)).size
			})
			assert.equal(lines, 1, 'elapsed deadline label should stay on one line at ' + width)
			await expect(row.getByRole('button', { name: '标记完成 · ' + title })).toBeVisible()
		}

		const opener = legacy
			? page.locator('button.menu-show-button:visible')
			: page.getByRole('button', { name: '打开导航', exact: true })
		await opener.tap()
		const drawer = legacy
			? page.locator('.menu-container')
			: page.locator('dialog[open]').filter({ has: page.locator('a[href="/tasks/by/upcoming"]') })
		await expect(drawer.getByRole('link', { name: '工作台', exact: true })).toHaveAttribute(
			'aria-current',
			'page',
		)
		await expect(drawer.getByRole('link', { name: '近期', exact: true })).toBeVisible()
		if (legacy) {
			await expect(drawer.getByText('记录与回顾', { exact: true })).toBeVisible()
			await expect(drawer.getByText('整理', { exact: true })).toBeVisible()
		}
		await shot(page, width + '-' + theme + '-navigation')
		await page.keyboard.press('Escape')
		await expect(opener).toBeFocused()
		if (legacy) {
			await expect
				.poll(() => drawer.evaluate((element) => getComputedStyle(element).visibility))
				.toBe('hidden')
		} else await expect(drawer).toHaveCount(0)
		for (let press = 0; press < 8; press++) {
			await page.keyboard.press('Tab')
			assert.ok(
				await page.evaluate(
					() => !document.activeElement?.closest('.menu-container, dialog[open] [href="/tasks/by/upcoming"]'),
				),
			)
		}
		await opener.tap()
		await drawer.getByRole('link', { name: '近期', exact: true }).tap()
		await expect(page).toHaveURL(/\/tasks\/by\/upcoming/)
		assert.deepEqual(person.writes, [])
		assert.deepEqual(person.errors, [])
		states.push({ width, theme, oppositeSystemTheme: true, focusReturned: true, visitedUpcoming: true })
		await person.context.close()
	}
	return states
}
