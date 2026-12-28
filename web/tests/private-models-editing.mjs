import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium, expect, firefox, webkit } from '@playwright/test'

const { base, password, output, engine, width, suite } = JSON.parse(readFileSync(0, 'utf-8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:[0-9]+$/)
assert.ok(['editing', 'reproduce'].includes(suite))
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const errors = []
const settings = '/user/settings/ai'

try {
	const context = await browser.newContext({ viewport: { width, height: 780 }, serviceWorkers: 'block' })
	await context.route('**/*', (route) => {
		if (new URL(route.request().url()).origin === base) return route.continue()
		errors.push('external request')
		return route.abort()
	})
	await context.routeWebSocket('**/*', (socket) => {
		if (socket.url().startsWith(base.replace(/^http/, 'ws') + '/')) socket.connectToServer()
		else {
			errors.push('external socket')
			void socket.close()
		}
	})
	async function page() {
		const result = await context.newPage()
		result.setDefaultTimeout(13_000)
		result.on('pageerror', (err) => errors.push(err.name))
		await result.goto(base + settings, { waitUntil: 'domcontentloaded' })
		return result
	}
	const source = await page()
	await source.locator('input[autocomplete=username]').fill('mapper')
	await source.locator('#password').fill(password)
	await source.locator('button[type=submit]').click()
	await expect(source.locator('[data-default-role=assistant]')).toHaveValue('text')
	const second = await page()
	await expect(second.locator('[data-default-role=cleanup]')).toHaveValue('retained')
	const editor = source.locator('dialog[open]')
	const candidate = '[data-arona-connection=text]'
	const independent = '[data-arona-connection=retained]'
	await source.locator(candidate + ' [data-edit]').click()
	const model = editor.locator('input[name=model]')
	const name = editor.locator('input[name=name]')
	const contextLimit = editor.locator('[data-model-context]')
	const outputLimit = editor.locator('[data-model-output]')
	const media = editor.locator('[data-model-input]')
	const hints = editor.locator('[data-model-hints]')
	await editor.getByText('Context, output & compaction', { exact: true }).click()
	async function catalog() {
		await editor.locator('[data-list-models]').click()
		await expect(editor.locator('[data-listed-model]')).toHaveCount(2)
		await expect(hints).toContainText('1048576')
		await expect(hints).toContainText('32768')
	}
	await catalog()
	await editor.locator('[data-model-search]').fill('spectrum multimodal')
	await expect(editor.locator('[data-listed-model]')).toHaveCount(1)
	await editor.locator('[data-listed-model=lab-text]').click()
	await expect(model).toHaveValue('lab-text')
	await hints.getByRole('button', { name: 'Apply to draft' }).click()
	await expect(contextLimit).toHaveValue('1048576')
	await expect(outputLimit).toHaveValue('32768')
	await expect(media).toHaveValue('image')
	await contextLimit.fill('1000000')
	await outputLimit.fill('24576')
	await editor.getByLabel('Auto-compact threshold').fill('24000')
	await catalog()
	await expect(contextLimit).toHaveValue('1000000')
	await expect(outputLimit).toHaveValue('24576')
	await expect(media).toHaveValue('image')
	await name.fill('Unsaved spectrum')
	await expect(editor.locator('input[name=api_key]')).toHaveValue('')
	console.log('PASS provider capability hints, explicit apply, override retained after fetching again')

	await second.locator(candidate + ' [data-copy]').click()
	const copy = second.locator('dialog[open]')
	await expect(copy).toContainText('reuse the saved key at the same endpoint')
	await expect(copy.locator('input[name=api_key]')).toHaveValue('')
	await copy.locator('input[name=name]').fill('Shared copy')
	await copy.locator('input[name=model]').fill('manual-model')
	await copy.locator('[data-connection-save]').click()
	await expect(copy).toHaveCount(0)
	await expect(second.getByText('Shared copy', { exact: true })).toBeVisible()
	await expect(second.locator('[data-default-role=assistant]')).toHaveValue('text')
	await expect(name).toHaveValue('Unsaved spectrum')
	await second.locator(independent + ' [data-edit]').click()
	await copy.locator('input[name=name]').fill('Independent updated')
	await copy.locator('[data-connection-save]').click()
	await expect(copy).toHaveCount(0)
	await expect(second.locator(independent)).toContainText('Independent updated')
	console.log('PASS one edited connection and one duplicate persisted in separate tab; first draft intact')

	const conflict = source.waitForResponse(
		(response) => response.url().endsWith('/api/v2/ai/settings') && response.request().method() === 'POST',
	)
	await editor.locator('[data-connection-save]').click()
	assert.equal((await conflict).status(), 409)
	const alert = editor.getByRole('alert')
	await expect(alert).toContainText('Refresh and retry')
	await expect(name).toHaveValue('Unsaved spectrum')
	const refresh = editor.getByRole('button', { name: 'Refresh settings', exact: true })
	if (suite === 'reproduce') {
		await expect(refresh).toHaveCount(0)
		await editor.locator('[data-connection-save]').click()
		await expect(alert).toContainText('Refresh and retry')
		console.log('REPRODUCED 409 retains typed fields, but the dialog has no refresh path to save them')
	} else {
		await refresh.click()
		await expect(name).toHaveValue('Unsaved spectrum')
		await expect(contextLimit).toHaveValue('1000000')
		await expect(outputLimit).toHaveValue('24576')
		await expect(editor.getByLabel('Auto-compact threshold')).toHaveValue('24000')
		assert.ok(await editor.evaluate((element) => element.scrollWidth <= element.clientWidth + 2))
		await source.screenshot({ path: `${output}/conflict-${width}.png`, animations: 'disabled' })
		await editor.locator('[data-connection-save]').click()
		await expect(editor).toHaveCount(0)
		await expect(source.locator(candidate)).toContainText('Unsaved spectrum')
		await expect(source.locator(independent)).toContainText('Independent updated')
		await expect(source.getByText('Shared copy', { exact: true })).toBeVisible()
		console.log(
			'PASS explicit refresh retained draft; retry wrote only its connection and kept concurrent changes',
		)
		await second.reload({ waitUntil: 'domcontentloaded' })
		await source.locator(candidate + ' [data-edit]').click()
		await expect(name).toHaveValue('Unsaved spectrum')
		await name.fill('Would overwrite')
		await second.locator(candidate + ' [data-edit]').click()
		await copy.locator('input[name=name]').fill('Saved in second tab')
		await copy.locator('[data-connection-save]').click()
		await expect(copy).toHaveCount(0)
		await editor.locator('[data-connection-save]').click()
		await expect(refresh).toBeVisible()
		await refresh.click()
		await expect(alert).toContainText('This connection changed or was removed elsewhere')
		await expect(name).toHaveValue('Would overwrite')
		await expect(editor.locator('[data-connection-save]')).toBeDisabled()
		await expect(second.locator(candidate)).toContainText('Saved in second tab')
		console.log('PASS refresh preserves blocked draft when another tab changed the same saved connection')
	}
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
