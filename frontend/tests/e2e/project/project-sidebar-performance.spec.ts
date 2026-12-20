import {test, expect} from '../../support/fixtures'
import {ProjectFactory} from '../../factories/project'

for (const width of [1440, 390]) {
	test(`large project trees keep menus usable at ${width}px`, async ({authenticatedPage: page}) => {
		await ProjectFactory.create(90, {
			title: (i: number) => 'Project ' + i,
			parent_project_id: (i: number) => i % 5 === 1 ? 0 : i - (i - 1) % 5,
			position: (i: number) => i,
		})
		await page.setViewportSize({width, height: 900})
		await page.goto('/')
		await expect(page.locator('.workspace-capture')).toBeVisible()
		const sidebar = page.locator('#app-sidebar')
		const rows = sidebar.locator('.list-menu')
		if (width < 769) {
			await expect(rows).toHaveCount(0)
			await page.locator('.menu-show-button').click()
		}
		await expect(rows).toHaveCount(90)
		await expect(sidebar.locator('.list-menu menu')).toHaveCount(18)
		const parent = sidebar.locator('li[data-project-id="1"]')
		const child = parent.locator('li[data-project-id="2"]')
		const collapse = parent.locator('.collapse-project-button')
		await collapse.click()
		await expect(child).toHaveCount(0)
		await sidebar.locator('.filter-toggle').click()
		const search = sidebar.locator('.project-filter input')
		await expect(search).toBeFocused()
		await search.fill('Project 24')
		await expect(rows).toHaveCount(1)
		await expect(rows).toContainText('Project 24')
		await expect(rows.locator('.drag-handle')).toHaveCount(0)
		await search.press('Escape')
		await expect(sidebar.locator('.filter-toggle')).toBeFocused()
		await expect(child).toHaveCount(0)
		await collapse.click()
		await expect(child).toBeVisible()
		const trigger = child.locator('.menu-list-dropdown-trigger')
		await trigger.focus()
		await page.keyboard.press('Enter')
		await expect(child.locator('.dropdown-menu')).toBeVisible()
		await expect(trigger).toBeFocused()
		await page.keyboard.press('Escape')
		await expect(child.locator('.dropdown-menu')).toBeHidden()
		await expect(trigger).toBeFocused()
		await trigger.click()
		await expect(child.locator('.dropdown-menu')).toBeVisible()
		await sidebar.locator('.nav-group-label').last().click()
		await expect(child.locator('.dropdown-menu')).toBeHidden()
	})
}
