import {test, expect} from '../../support/fixtures'
import {updateUserSettings} from '../../support/updateUserSettings'

for (const mode of ['unavailable', 'slow', 'changed'] as const) {
	test('the app can start when the browser language is ' + mode, async ({authenticatedPage: page, apiContext, userToken}) => {
		await page.setViewportSize({width: 390, height: 844})
		await updateUserSettings(apiContext, userToken, {language: mode === 'changed' ? 'en' : 'zh-CN'})
		await page.addInitScript(() => {
			Object.defineProperty(navigator, 'language', {value: 'zh-Hans-CN'})
		})
		let attempts = 0
		let release!: () => void
		const hold = new Promise<void>(resolve => { release = resolve })
		await page.route('**/assets/virtual_intlify-*.js', async route => {
			const response = await route.fetch()
			if (!(await response.text()).includes('语音导航')) return route.fulfill({response})
			attempts++
			if (mode === 'unavailable') return route.abort('internetdisconnected')
			await hold
			await route.fulfill({response})
		})
		try {
			await page.goto('/', {waitUntil: 'domcontentloaded'})
			await expect.poll(() => attempts).toBeGreaterThan(0)
			await expect(page.locator('.workspace-capture')).toBeVisible({timeout: 10000})
			await expect(page.locator('[data-navigation-trigger="home"]')).toHaveText('Voice navigation')
		} finally {
			release()
		}
		if (mode === 'slow') {
			await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
			await expect(page.locator('[data-navigation-trigger="home"]')).toHaveText('语音导航')
		} else {
			await page.locator('[data-navigation-trigger="home"]').click()
			await expect(page.locator('#nav-title')).toHaveText('Voice navigation')
			await expect(page.locator('html')).toHaveAttribute('lang', 'en')
		}
		expect(attempts).toBeLessThanOrEqual(2)
	})
}
