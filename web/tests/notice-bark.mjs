import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { api, call, evidence, expect, flow, protect, response, users } from './sharing-flow-lab.mjs'

const btn = (loc, name) => loc.getByRole('button', { name, exact: true })
const endpoint = '/user/push/bark'
const location = '/user/settings/push'
const key = protect(randomUUID())
const loopback = protect('https://127.0.0.1:1')
const replacement = protect('https://127.0.0.1:2')
const settings = (actor) => call(actor.client, endpoint, { headers: actor.headers })

await flow('real Bark settings and contained delivery refusal', async (context) => {
	const owner = await context(320, users[0])
	const other = await context(390, users[1])
	const page = owner.page
	let tests = 0
	page.on('request', (request) => {
		if (new URL(request.url()).pathname === api + endpoint + '/test') tests++
	})
	await page.goto(location)
	await expect(page.getByRole('heading', { name: 'Mobile push' })).toBeVisible()
	const field = page.getByLabel('Device key', { exact: true })
	const url = page.getByLabel('Server URL', { exact: true })
	const enabled = page.getByLabel('Enable push delivery', { exact: true })
	const save = btn(page, 'Save settings')
	const test = btn(page, 'Send test')
	await expect(test).toBeDisabled()
	await expect(page.getByLabel('Show content previews')).not.toBeChecked()
	await url.fill(loopback)
	await enabled.check()
	await expect(save).toBeDisabled()
	await expect(page.getByText('Enter a device key for this server before enabling push.')).toBeVisible()
	await field.fill(key)
	const saved = response(page, 'POST', api + endpoint)
	await save.click()
	const recorded = await saved
	assert.equal(recorded.status(), 201)
	assert.match(recorded.headers()['cache-control'], /no-store/)
	assert.ok(!(await recorded.text()).includes(key))
	assert.equal((await recorded.json()).settings.has_key, true)
	await expect(field).toHaveValue('')
	await expect(test).toBeEnabled()
	assert.equal(tests, 0)
	await page.reload()
	await expect(field).toHaveValue('')
	await expect(field).toHaveAttribute('placeholder', /Saved/)
	await url.fill(replacement)
	await expect(test).toBeDisabled()
	await expect(page.getByText('Save these changes before testing.')).toBeVisible()
	await url.fill(loopback)
	await expect(test).toBeEnabled()
	const result = response(page, 'POST', api + endpoint + '/test')
	await test.click()
	const sent = await result
	assert.equal(sent.status(), 201)
	const replied = await sent.json()
	assert.ok(!(await sent.text()).includes(key))
	assert.equal(replied.deliveries[0].notification_id, 0)
	assert.equal(replied.deliveries[0].status, 'failed')
	await expect(page.getByText('Test · Failed', { exact: true })).toBeVisible()
	const failed = await page
		.getByText('Test delivery failed. Check the server URL and recent deliveries.')
		.count()
	const duplicate = response(page, 'POST', api + endpoint + '/test')
	await test.click()
	assert.equal((await duplicate).status(), 409)
	assert.equal(tests, 2)
	assert.equal((await settings(owner)).deliveries.length, 1)
	await other.page.goto(location)
	await expect(btn(other.page, 'Send test')).toBeDisabled()
	await expect(other.page.getByLabel('Device key', { exact: true })).toHaveValue('')
	await expect(other.page.getByText('No deliveries yet.')).toBeVisible()
	assert.equal((await settings(other)).settings.has_key, false)
	assert.equal((await settings(other)).deliveries.length, 0)
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
	await page.reload()
	await expect(field).toHaveValue('')
	await expect(page.getByText('Test · Failed', { exact: true })).toBeVisible()
	await page.screenshot({
		path: join(evidence, 'bark-delivery-result-320.png'),
		mask: [url, field, page.locator('.dispatch bdi').filter({ hasText: '/push' })],
	})
	assert.ok(!(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).includes(key))
	assert.equal(tests, 2)
	assert.ok(replied.deliveries[0].error)
	console.log('PASS real Bark revisions, private key, account isolation and no external transmission')
	assert.equal(failed, 1, 'The latest settled refusal should appear in the test result')

	// An accepted fixture response exercises presentation only. The real
	// candidate deliberately refuses the loopback destination above.
	await page.route(
		api + endpoint + '/test',
		(route) =>
			route.fulfill({
				status: 201,
				json: {
					...replied,
					deliveries: [{ ...replied.deliveries[0], status: 'accepted', error: '' }],
				},
			}),
		{ times: 1 },
	)
	await test.click()
	await expect(page.getByRole('status')).toContainText('Push service accepted the test')
	await expect(page.getByText('Test · Accepted', { exact: true })).toBeVisible()
	assert.equal((await settings(owner)).deliveries[0].status, 'failed')
	console.log('PASS accepted response fixture renders a provider receipt, with no device claim')
})
