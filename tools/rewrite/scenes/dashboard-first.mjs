import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'

const {
	LAB_ORIGIN: origin,
	LAB_DATABASE,
	LAB_LOGIN,
	ENGINE = 'chromium',
	BROWSER_PATH,
	SCENE_EVIDENCE,
} = process.env
assert.match(origin ?? '', /^http:\/\/127\.0\.0\.1:\d+$/)
assert.match(LAB_DATABASE ?? '', /^rehearsal_[0-9a-f]{12}_b$/)
assert.ok(LAB_LOGIN)

const browser = await { chromium, firefox, webkit }[ENGINE].launch({
	executablePath: BROWSER_PATH,
	args: ENGINE === 'chromium' ? ['--enable-unsafe-swiftshader'] : [],
})
const expect = baseExpect.configure({ timeout: 15000 })

// Measure before any Playwright action is allowed to scroll the page.
async function firstScreen(locator) {
	const point = await locator.evaluate((node) => {
		const box = node.getBoundingClientRect()
		const view = window.visualViewport
		const x = box.left + box.width / 2
		const y = box.top + box.height / 2
		const fits =
			box.width > 0 &&
			box.height > 0 &&
			box.left >= 0 &&
			box.top >= 0 &&
			box.right <= view.width &&
			box.bottom <= view.height
		return { fits, x, y, hit: node.contains(document.elementFromPoint(x, y)) }
	})
	assert.ok(point.fits && point.hit, `Outside the first screen or obscured: ${JSON.stringify(point)}`)
	return point
}

try {
	for (const zh of [true, false]) {
		const narrow = { width: 320, height: 640 }
		const context = await browser.newContext({
			viewport: narrow,
			locale: zh ? 'zh-CN' : 'en-US',
			hasTouch: true,
			isMobile: ENGINE !== 'firefox',
			serviceWorkers: 'block',
		})
		try {
			const username = 'ShortDesk' + (zh ? 'Zh' : 'En') + Date.now()
			const auth = { username, password: LAB_LOGIN }
			const registration = await context.request.post(origin + '/api/v2/register', {
				data: {
					...auth,
					email: username.toLowerCase() + '@example.test',
					language: zh ? 'zh-CN' : 'en',
				},
				maxRedirects: 0,
			})
			assert.ok(registration.ok(), `Fixture registration returned ${registration.status()}`)
			const login = await context.request.post(origin + '/api/v2/login', {
				data: auth,
				maxRedirects: 0,
			})
			assert.ok(login.ok(), `Fixture login returned ${login.status()}`)
			const headers = { authorization: 'Bearer ' + (await login.json()).token }
			const user = await context.request.get(origin + '/api/v2/user', {
				headers,
				maxRedirects: 0,
			})
			assert.ok(user.ok())
			const project = await context.request.post(origin + '/api/v2/projects', {
				headers,
				data: {
					title: zh ? '北岸观测记录' : 'Northern Infrastructure and Equipment Inventory',
					is_favorite: true,
				},
				maxRedirects: 0,
			})
			assert.ok(project.ok())
			const title = zh
				? '复核北岸引桥的三角测量记录'
				: 'Review northern infrastructure and equipment inventory'
			const task = await context.request.post(
				origin + `/api/v2/projects/${(await project.json()).id}/tasks`,
				{
					headers,
					data: {
						title,
						due_date: new Date(Date.now() - 3_600_000).toISOString(),
					},
					maxRedirects: 0,
				},
			)
			assert.ok(task.ok())
			const page = await context.newPage()
			await page.route('**/*', (route) =>
				new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
			)
			await page.addInitScript(
				({ id, lang }) => {
					for (const option of ['auto', 'zh-CN', 'en'])
						localStorage.setItem(`astering.ui.person.${id}.lang.${option}`, lang)
				},
				{ id: (await user.json()).id, lang: zh ? 'zh-CN' : 'en' },
			)
			await page.goto(origin)
			const openMap = page.getByRole('button', {
				name: zh ? '展开项目地图' : 'Show project map',
				exact: true,
			})
			const closeMap = page.getByRole('button', {
				name: zh ? '收起项目地图' : 'Hide project map',
				exact: true,
			})
			const map = page.locator('[data-terrain]')
			const install = page.locator('[data-home-install="home"] .action')
			const guide = page.locator('.desk .welcome .learn')
			const add = page.locator('.agenda button.add')
			const first = page.locator('.agenda a.next').first()
			await expect(first).toContainText(title)
			await expect(openMap).toHaveAttribute('aria-expanded', 'false')
			await expect(map).toHaveCount(0)
			await page.evaluate(() => document.fonts.ready)
			for (const control of [install, guide, add, first]) await firstScreen(control)
			await page.screenshot({
				path: join(SCENE_EVIDENCE, zh ? '320-dashboard-zh.png' : '320-dashboard-en.png'),
				animations: 'disabled',
			})

			const tap = async (control) => {
				const { x, y } = await firstScreen(control)
				await page.touchscreen.tap(x, y)
			}
			await tap(add)
			const composer = page.locator('dialog[open] .composer textarea')
			await expect(composer).toBeVisible()
			await page.keyboard.press('Escape')
			await expect(add).toBeFocused()
			await tap(first)
			await expect(page.locator('dialog.detail[open]')).toBeVisible()
			await page.goBack()
			await expect(first).toBeFocused()

			await openMap.press('Enter')
			await expect(closeMap).toBeFocused()
			await expect(map).toHaveAttribute('data-terrain', 'static')
			const enable3D = map.getByRole('button', {
				name: zh ? '打开三维地图' : 'Enable 3D',
				exact: true,
			})
			await Promise.all([
				page.waitForRequest((request) =>
					/\/assets\/engine-[\w-]+\.js$/.test(new URL(request.url()).pathname),
				),
				enable3D.press('Enter'),
			])
			const fallback = zh ? '三维不可用' : '3D unavailable'
			await expect
				.poll(() => map.getByRole('status').textContent())
				.toMatch(ENGINE === 'chromium' ? /^3D$/ : new RegExp('^(3D|' + fallback + ')$'))
			await closeMap.press('Enter')
			await expect(openMap).toBeFocused()
			await expect(map).toHaveCount(0)

			const settings = page.getByRole('button', {
				name: zh ? '地图设置' : 'Map settings',
				exact: true,
			})
			await settings.press('Enter')
			const quality = page
				.getByRole('dialog', { name: zh ? '地图设置' : 'Map settings' })
				.getByRole('combobox', { name: zh ? '画质' : 'Quality', exact: true })
			await expect(quality).toBeVisible()
			assert.deepEqual(await quality.locator('option').evaluateAll((opts) => opts.map((o) => o.value)), [
				'preview',
				'auto',
				'fine',
				'standard',
				'eco',
				'static',
			])
			await quality.selectOption('static')
			await page.keyboard.press('Escape')
			await page.setViewportSize({ width: 640, height: 780 })
			await expect(closeMap).toHaveAttribute('aria-expanded', 'true')
			const directory = map.getByRole('button', {
				name: zh ? '项目列表' : 'Project list',
				exact: true,
			})
			await directory.focus()
			await expect(directory).toBeFocused()
			await page.setViewportSize(narrow)
			await expect(openMap).toBeFocused()
			await expect(map).toHaveCount(0)
			await page.reload()
			await expect(first).toContainText(title)
			await tap(install)
			await expect(install).toHaveAttribute('aria-expanded', 'true')
			await tap(install)
			await tap(guide)
			await expect(page.locator('[data-guide-overlay][open]')).toBeVisible()
			console.log('PASS', ENGINE, zh ? 'zh-CN' : 'en', '320x640 dashboard first screen')
		} finally {
			await context.close()
		}
	}
} finally {
	await browser.close()
}
