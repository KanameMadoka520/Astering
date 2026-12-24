import {test, expect} from '../../support/fixtures'
import {UserFactory} from '../../factories/user'
import {setupApiUrl} from '../../support/authenticateUser'
import {TEST_PASSWORD} from '../../support/constants'

async function loginViaBrowser(page, username: string) {
	await setupApiUrl(page)

	await page.goto('/login')
	await page.locator('input[id=username]').fill(username)
	await page.locator('input[id=password]').fill(TEST_PASSWORD)
	await page.locator('.button').filter({hasText: 'Login'}).click()
	await expect(page).toHaveURL('/')
	await expect(page.locator('main h1')).toContainText(username)
}

test.describe('Session refresh and retry interceptor', () => {
	let username: string

	test.beforeEach(async ({apiContext}) => {
		const [user] = await UserFactory.create(1)
		username = user.username
	})

	test('a fresh session survives rapid document changes without spending a refresh cookie', async ({page}) => {
		let renewals = 0
		page.on('request', request => {
			if (new URL(request.url()).pathname.endsWith('/user/token/refresh')) renewals++
		})
		await loginViaBrowser(page, username)
		await page.goto('/user/settings/sessions')
		await expect(page.locator('.tag.is-primary')).toBeVisible()
		await page.reload()
		await expect(page.locator('.tag.is-primary')).toBeVisible()
		await page.goto('/')
		await expect(page.locator('main h1')).toContainText(username)
		expect(renewals).toBe(0)
	})

	test('Transparently retries a request and rotates the JWT when a 401 with code 11 is returned', async ({page}) => {
		await loginViaBrowser(page, username)

		// The login and renewal JWTs contain timestamps in whole seconds.
		await page.waitForTimeout(1100)
		const tokenBefore = await page.evaluate(() => localStorage.getItem('token'))
		expect(tokenBefore).not.toBeNull()

		// Spy on the refresh endpoint
		let refreshCalled = false
		await page.route(/\/api\/v2\/user\/token\/refresh$/, async (route) => {
			refreshCalled = true
			await route.continue()
		})

		// Intercept the first GET to /user/sessions with 401 code 11.
		// Navigating to the sessions page triggers this call.
		const sessionsAuthHeaders: (string | null)[] = []
		let interceptedIndex = -1
		await page.route(/\/api\/v2\/user\/sessions/, async (route) => {
			const request = route.request()
			if (request.method() !== 'GET') {
				await route.continue()
				return
			}

			const index = sessionsAuthHeaders.length
			sessionsAuthHeaders.push(await request.headerValue('authorization'))

			if (interceptedIndex === -1) {
				interceptedIndex = index
				await route.fulfill({
					status: 401,
					contentType: 'application/json',
					body: JSON.stringify({
						code: 11,
						message: 'missing, malformed, expired or otherwise invalid token provided',
					}),
				})
				return
			}

			await route.continue()
		})

		await page.goto('/user/settings/sessions')

		// The sessions page should load after transparent retry
		await expect(page.locator('.tag.is-primary')).toBeVisible({timeout: 10000})

		expect(interceptedIndex).toBe(0)
		expect(refreshCalled).toBe(true)

		// The retried GET must carry a rotated JWT, not the one the 401 rejected.
		await expect.poll(() => sessionsAuthHeaders.length, {timeout: 10000}).toBeGreaterThan(interceptedIndex + 1)
		expect(sessionsAuthHeaders[interceptedIndex]).not.toBeNull()
		expect(sessionsAuthHeaders[interceptedIndex + 1]).not.toBeNull()
		expect(sessionsAuthHeaders[interceptedIndex + 1]).not.toBe(sessionsAuthHeaders[interceptedIndex])

		// The JWT in localStorage should have been rotated
		const tokenAfter = await page.evaluate(() => localStorage.getItem('token'))
		expect(tokenAfter).not.toBeNull()
		expect(tokenAfter).not.toBe(tokenBefore)
	})

	test('Does not retry 401 with non-JWT error code', async ({page}) => {
		await loginViaBrowser(page, username)

		// Track refresh calls that happen AFTER the fake 401 is returned.
		let projectsFailed = false
		let refreshAfterFailure = false

		await page.route(/\/api\/v2\/user\/token\/refresh$/, async (route) => {
			if (projectsFailed) {
				refreshAfterFailure = true
			}
			await route.continue()
		})

		// Return 401 with a non-JWT error code for all project GETs.
		await page.route(/\/api\/v2\/projects(\?|$)/, async (route) => {
			if (route.request().method() === 'GET') {
				projectsFailed = true
				await route.fulfill({
					status: 401,
					contentType: 'application/json',
					body: JSON.stringify({
						code: 1002,
						message: 'Wrong username or password.',
					}),
				})
			} else {
				await route.continue()
			}
		})

		await page.reload()
		await expect.poll(() => projectsFailed).toBe(true)
		await page.waitForTimeout(1000)

		// The interceptor should NOT have triggered a refresh for a non-JWT 401
		expect(refreshAfterFailure).toBe(false)
	})

	test('Current session appears on the sessions settings page', async ({page}) => {
		await loginViaBrowser(page, username)

		await page.goto('/user/settings/sessions')

		// The sessions table should have at least one row with the "Current" tag
		await expect(page.locator('.tag.is-primary')).toBeVisible({timeout: 5000})
	})
})
