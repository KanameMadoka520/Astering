import {test, expect} from '../../support/fixtures'
import {updateUserSettings} from '../../support/updateUserSettings'
import {ProjectViewFactory} from '../../factories/project_view'
import {ProjectFactory} from '../../factories/project'
import {BucketFactory} from '../../factories/bucket'
import {TaskFactory} from '../../factories/task'
import {TaskBucketFactory} from '../../factories/task_buckets'
import {SessionFactory} from '../../factories/session'
import {createProjects} from '../project/prepareProjects'

test('phone session cards keep browser details, an IPv6 address and revocation readable at large type', async ({
	authenticatedPage: page, currentUser, apiContext, userToken,
}) => {
	await updateUserSettings(apiContext, userToken, {language: 'zh-CN'})
	await page.setViewportSize({width: 320, height: 700})
	const address = '2001:0db8:0042:0000:0000:8a2e:0370:7334'
	const agent = 'Mozilla/5.0 (Android 13; wv) Version/4.0 Chrome/121.0 Mobile Safari/537.36'
	await SessionFactory.create(1, {
		user_id: currentUser.id,
		device_info: agent,
		ip_address: address,
	}, false)
	await page.goto('/user/settings/sessions')
	await page.addStyleTag({content: 'html {font-size:20px!important}'})
	const row = page.locator('.session-list tbody tr').filter({hasText: address})
	const summary = row.locator('summary')
	await expect(summary).toHaveText('Android · WebView 121')
	await summary.click()
	await expect(row.getByText(agent, {exact: true})).toBeVisible()
	await expect(row.locator('.session-network bdi')).toHaveText(address)
	await expect(row.locator('.session-actions button')).toHaveCSS('white-space', 'nowrap')
	expect(await row.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
	await row.locator('.session-actions button').click()
	await expect(page.locator('dialog[open]')).toContainText(address)
	await page.keyboard.press('Escape')
	await expect(row).toBeVisible()
})

test('the mobile table reserves space for Chinese task titles without widening the page', async ({
	authenticatedPage: page, apiContext, userToken,
}) => {
	await updateUserSettings(apiContext, userToken, {language: 'zh-CN'})
	await page.setViewportSize({width: 390, height: 770})
	await createProjects()
	const title = '调研可供选择的语音识别方案与现场离线识别的可行性'
	await TaskFactory.create(1, {project_id: 1, title})
	await page.goto('/projects/1/3')
	const cell = page.locator('.project-table tbody .task-title-column')
	await expect(cell).toContainText(title)
	expect((await cell.boundingBox())!.width).toBeGreaterThanOrEqual(175)
	const scroll = page.locator('.project-table-scroll')
	expect(await scroll.evaluate(el => el.clientWidth < el.scrollWidth)).toBe(true)
	await expect(page.locator('[data-table-pan="left"]')).toBeDisabled()
	await page.locator('[data-table-pan="right"]').click()
	await expect.poll(() => scroll.evaluate(el => el.scrollLeft)).toBeGreaterThan(30)
	await page.locator('[data-navigation-trigger="header"]').click()
	const command = page.locator('[data-navigation-input]')
	await command.fill('向左翻')
	await command.press('Enter')
	await expect.poll(() => scroll.evaluate(el => el.scrollLeft)).toBeLessThan(2)
	await expect(page.locator('[data-table-pan="left"]')).toBeDisabled()
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

for (const width of [320, 390, 1440]) {
	test(`Drive keeps ownership, upload and selection in reach at ${width}px`, async ({authenticatedPage: page}) => {
		await page.setViewportSize({width, height: 740})
		await page.emulateMedia({colorScheme: 'light'})
		await page.goto('/drive')
		const access = page.locator('.drive-access')
		const select = page.getByRole('button', {name: 'Select files', exact: true})
		await expect(page.locator('.drive-first-use')).toBeVisible()
		await expect(select).toHaveCount(0)
		await expect(access.locator('summary')).toContainText('Your drive is private.')
		await access.locator('summary').click()
		await expect(access.locator('p')).toBeVisible()
		await access.locator('summary').press('Enter')
		await expect(access.locator('p')).not.toBeVisible()
		const upload = page.locator('.drive-heading .button')
		const title = page.locator('.drive-heading h1')
		expect((await upload.boundingBox())!.y).toBeLessThan((await title.boundingBox())!.y + 15)
		await page.locator('.drive-browser input[type=file]').setInputFiles({
			name: 'Observations-from-the-prototype-user-interview.txt',
			mimeType: 'text/plain',
			buffer: Buffer.from('Ideas'),
		})
		await expect(select).toBeInViewport()
		await expect(page.locator('.drive-card')).toBeInViewport()
		if (width === 320) await page.addStyleTag({content: 'html {font-size:20px!important}'})
		await select.click()
		await page.locator('.drive-card-selection input').click()
		await expect(page.locator('.drive-batch')).toContainText('1 selected')
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
	})
}

test('daylight follows the active view and leaves the board and its task dialog alone', async ({authenticatedPage: page}) => {
	await page.setViewportSize({width: 1440, height: 900})
	await page.emulateMedia({colorScheme: 'light'})
	await ProjectFactory.create(1, {id: 1, title: 'Release notes'})
	await ProjectViewFactory.create(1, {
		id: 1,
		title: 'List',
		project_id: 1,
		view_kind: 0,
	})
	await ProjectViewFactory.create(1, {
		id: 4,
		title: 'Board',
		project_id: 1,
		view_kind: 3,
		bucket_configuration_mode: 1,
	}, false)
	await BucketFactory.create(1, {id: 1, title: 'Open', project_view_id: 4})
	await TaskFactory.create(1, {id: 1, title: 'Read through', project_id: 1})
	await TaskBucketFactory.create(1, {task_id: 1, bucket_id: 1, project_view_id: 4})
	const body = page.locator('body')
	const card = page.locator('.kanban .bucket .tasks .task').first()
	await page.goto('/projects/1/1')
	await expect(body).toHaveClass(/has-daylight/)
	// Two short, deterministic view names keep the switcher inline at this width.
	await page.locator('.switch-view-button[href^="/projects/1/4"]').click()
	await expect(card).toBeVisible()
	await expect(body).not.toHaveClass(/has-daylight/)
	await card.click()
	await expect(page).toHaveURL(/\/tasks\/1/)
	await expect(body).not.toHaveClass(/has-daylight/)
	await page.goBack()
	await expect(card).toBeVisible()
	await expect(body).not.toHaveClass(/has-daylight/)
	await page.goBack()
	await expect(page).toHaveURL(/\/projects\/1\/1/)
	await expect(body).toHaveClass(/has-daylight/)
})

for (const width of [320, 768, 1280]) {
	test(`light theme keeps the header, date and microphone usable at 125% type and ${width}px`, async ({
		authenticatedPage: page, apiContext, userToken,
	}) => {
		await page.setViewportSize({width, height: 680})
		await page.emulateMedia({colorScheme: 'light', reducedMotion: 'reduce'})
		await updateUserSettings(apiContext, userToken, {language: 'zh-CN'})
		await page.goto('/calendar')
		await page.addStyleTag({content: 'html {font-size:20px!important}'})
		const date = page.locator('.calendar-date-input')
		await expect(date).toBeVisible()
		await expect(page.locator('body')).toHaveClass(/has-daylight/)
		await expect(page.locator('.navbar .project-title')).toHaveText('日历')
		expect(await page.locator('.navbar .project-title').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
		expect(await date.evaluate(el => el.getBoundingClientRect().width)).toBeGreaterThanOrEqual(130)
		const mic = page.locator('[data-navigation-trigger="header"]')
		await mic.click()
		await expect(page.locator('[data-navigation-input]')).toBeVisible()
		await page.locator('[data-navigation-options] > summary').click()
		await page.locator('[data-navigation-done]').click()
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
		await page.keyboard.press('Escape')
		await expect(page.locator('[data-navigation-panel]')).not.toBeVisible()
		await expect(mic).toBeFocused()
	})
}
