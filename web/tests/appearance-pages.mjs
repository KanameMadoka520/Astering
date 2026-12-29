/** Visual and functional comparisons on disposable, seeded copies only. */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, firefox, webkit, expect as baseExpect } from '@playwright/test'

const {
	LAB_ORIGIN: base,
	LAB_DATABASE: db,
	APP_EVIDENCE: folder,
	APP_VERSION: variant,
	APP_FLOW: mode,
	SYNTHETIC_LAB_LOGIN: password,
	ENGINE: engine,
} = process.env
assert.ok(!process.env.DATABASE_URL && password && folder)
assert.match(db, /^rehearsal_[0-9a-f]{12}_b$/)
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(['legacy', 'candidate'].includes(variant))
delete process.env.SYNTHETIC_LAB_LOGIN
const legacy = variant === 'legacy'
const expect = baseExpect.configure({ timeout: 12500 })
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const repository = 'https://github.com/KanameMadoka520/Astering'
async function viewport(width, height, zh, options = {}, account) {
	const mobile = width < 840
	const context = await browser.newContext({
		locale: zh ? 'zh-CN' : 'en',
		viewport: { width, height },
		timezoneId: 'Asia/Shanghai',
		hasTouch: mobile,
		isMobile: mobile && engine !== 'firefox',
		colorScheme: 'light',
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
		...options,
	})
	const username = account ?? (zh ? 'arcadia' : 'meridian')
	if (legacy)
		await context.addInitScript((base) => {
			if (location.origin === base) localStorage.setItem('API_URL', base)
		}, base)
	const page = await context.newPage()
	page.setDefaultTimeout(15500)
	const errors = []
	page.on('pageerror', (err) => errors.push(err.name))
	page.on('response', (res) => {
		const path = new URL(res.url()).pathname
		if (res.status() >= 400 && path.startsWith('/api/')) console.log('server status', path, res.status())
	})
	page.on('request', (req) => {
		const url = new URL(req.url())
		if (['http:', 'https:'].includes(url.protocol) && url.origin !== base)
			errors.push('external ' + req.resourceType())
	})
	page.on('requestfailed', (req) => {
		if (['script', 'stylesheet'].includes(req.resourceType()))
			console.log('load failure', new URL(req.url()).pathname, req.failure()?.errorText)
	})
	const shot = (name) =>
		page.screenshot({
			path: join(folder, width + '-' + (zh ? 'zh' : 'en') + '-' + name + '.png'),
			animations: 'disabled',
		})
	const finish = async (label) => {
		assert.deepEqual(errors, [])
		console.log('PASS', variant, engine, width, zh ? 'zh' : 'en', label)
		await context.close()
	}
	return { context, username, page, shot, finish }
}
async function inside(locator, width, name) {
	await expect(locator).toBeVisible()
	const box = await locator.boundingBox()
	assert.ok(
		box.x >= -1 && box.x + box.width <= width + 1,
		name + ' outside ' + width + ' ' + JSON.stringify(box),
	)
	assert.equal(
		await locator.evaluate(
			(el) => el.scrollWidth <= el.clientWidth + 1 || getComputedStyle(el).display === 'inline',
		),
		true,
		name + ' clipped',
	)
}
async function brand(width, zh) {
	const { page, username, shot, finish } = await viewport(width, 844, zh)
	const subtitle = zh ? 'Aster的AI集成工业系统' : 'Aster’s AI-integrated industrial system'
	await page.goto(base + '/login', { waitUntil: 'domcontentloaded' })
	const login = legacy ? page.locator('.noauth-logo .logo') : page.locator('main.entry header .brand')
	await inside(login, width, 'login mark')
	await expect(page).toHaveTitle(/Astering/)
	await inside(page.getByText(subtitle, { exact: true }).first(), width, 'login subtitle')
	const repo = page.getByRole('link', { name: zh ? 'Astering 开源仓库' : 'Astering on GitHub', exact: true })
	await expect(repo).toHaveAttribute('href', repository)
	if (!legacy) {
		await expect(repo).toHaveAttribute('target', '_blank')
		await expect(repo).toHaveAttribute('rel', /noopener/)
	}
	const href = await page.locator('link[rel=manifest]').getAttribute('href')
	assert.ok(href)
	const url = new URL(href, base)
	assert.equal(url.origin, base)
	const manifest = await page.request.get(url.href)
	assert.equal(manifest.status(), 200)
	const names = await manifest.json()
	assert.equal(names.name, 'Astering')
	assert.equal(names.short_name, 'Astering')
	await shot('login')
	await page.locator(legacy ? '#username' : 'input[autocomplete=username]').fill(username)
	await page.locator('#password').fill(password)
	const signed = page.waitForResponse(
		(r) => new URL(r.url()).pathname === '/api/v2/login' && r.request().method() === 'POST',
	)
	await page
		.locator(legacy ? '.login-submit' : 'button[type=submit].primary')
		.first()
		.click()
	assert.equal((await signed).status(), 200)
	await expect(page).toHaveURL(base + '/')
	let root = page.locator(legacy ? '.navbar' : '.mast')
	if (width < 840) {
		await page
			.locator(legacy ? 'button.menu-show-button:visible' : 'button[data-open-navigation]:visible')
			.first()
			.click()
		root = page.locator(legacy ? '#app-sidebar.is-active' : '#mobile-menu[open]')
		await expect(root).toBeVisible()
		await expect.poll(() => root.evaluate((el) => Math.round(el.getBoundingClientRect().left))).toBe(0)
	}
	await inside(root.locator(legacy ? '.brand-logo .logo' : '.brand').first(), width, 'main mark')
	await inside(root.getByText(subtitle, { exact: true }).first(), width, 'main subtitle')
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
	await shot('navigation')
	await finish('login, manifest, repository and navigation')
}

async function signedIn(width, height, zh, options, account) {
	const session = await viewport(width, height, zh, options, account)
	const { context, username } = session
	const login = await context.request.post(base + '/api/v2/login', { data: { username, password } })
	assert.equal(login.status(), 200)
	const { token } = await login.json()
	assert.ok(token)
	const headers = { Authorization: 'Bearer ' + token }
	if (legacy)
		await context.addInitScript(
			({ token, base }) => {
				if (location.origin === base) localStorage.setItem('token', token)
			},
			{ base, token },
		)
	async function api(path, data, method = data ? 'POST' : 'GET') {
		assert.match(path, /^\/[a-z]/)
		const response = await context.request.fetch(base + '/api/v2' + path, { method, headers, data })
		assert.ok(response.ok(), method + ' ' + path + ' ' + response.status())
		return response.json()
	}
	const me = await api('/user')
	assert.equal(me.username, username)
	return { ...session, api, me, headers }
}

async function night(width, zh) {
	const { page, api, finish, shot } = await signedIn(width, width === 1440 ? 1000 : 844, zh)
	const path = '/user/settings/general'
	const scheme = page.getByRole('combobox', {
		name: legacy ? (zh ? '配色方案' : 'Color Scheme') : zh ? '主题' : 'Theme',
		exact: true,
	})
	const current = async () => (await api('/user')).settings.frontend_settings?.color_schema
	const root = page.locator('html')
	const tone = async (v) => {
		if (legacy) {
			await expect(root).toHaveClass(new RegExp('\\b' + (v === 'stars' ? 'theme-starlight' : v) + '\\b'))
		} else await expect(root).toHaveAttribute('data-tone', v)
	}
	async function save(value) {
		await scheme.selectOption(value)
		const button = legacy
			? page.locator('.general-settings-form .sticky-save__actions').getByRole('button').last()
			: page.locator('.account-general').getByRole('button', { name: zh ? '保存设置' : 'Save', exact: true })
		await expect(button).toBeEnabled()
		const [wrote] = await Promise.all([
			page.waitForResponse(
				(r) =>
					r.request().method() === 'PATCH' && new URL(r.url()).pathname === '/api/v2/user/settings/general',
			),
			button.click(),
		])
		assert.ok(wrote.ok())
		await expect.poll(current).toBe(value)
		await tone(value === 'starlight' ? 'stars' : value === 'auto' ? 'light' : value)
	}
	await page.goto(base + path, { waitUntil: 'domcontentloaded' })
	await expect(scheme).toBeVisible()
	const old = await current()
	await scheme.selectOption('starlight')
	await tone('light')
	assert.equal(await current(), old)
	await expect(scheme).toHaveAccessibleDescription(
		zh ? /项目和星图.*优先/ : /project and Compass backgrounds stay in front/,
	)
	await save('starlight')
	await page.reload({ waitUntil: 'domcontentloaded' })
	await expect(scheme).toHaveValue('starlight')
	await tone('stars')
	const sky = page.locator('body')
	await expect(sky).toHaveCSS('background-image', /url\(/)
	if (!legacy) {
		const url = await sky.evaluate((el) => {
			const match = /url\("([^"]+)"\)/.exec(getComputedStyle(el).backgroundImage)
			return match?.[1]
		})
		const tile = new URL(url)
		assert.equal(tile.origin, base)
		assert.match(tile.pathname, /^\/assets\/starlight-[\w-]+\.svg$/)
		const image = await page.request.get(url)
		assert.equal(image.status(), 200)
		const vector = await image.text()
		assert.ok(vector.length < 8192 && !/<(?:script|animate|image|foreignObject)/i.test(vector))
	}
	await shot('night-settings')
	await page.emulateMedia({ media: 'print' })
	await expect(sky).toHaveCSS('background-image', 'none')
	await expect(sky).toHaveCSS('background-color', 'rgb(255, 255, 255)')
	await page.emulateMedia({ media: 'screen' })
	if (!legacy) {
		// A fallback hint should survive the gap before the profile arrives.
		// The profile takes precedence. Denial of local storage must also work.
		const read = page.waitForRequest((r) => new URL(r.url()).pathname === '/api/v2/user')
		let resume
		const hold = new Promise((resolve) => (resume = resolve))
		await page.route('**/api/v2/user', async (route) => {
			await hold
			await route.continue()
		})
		await page.evaluate(() => {
			localStorage.removeItem('astering.ui.startup')
			localStorage.setItem('vikunja-color-scheme', 'light')
		})
		await page.reload({ waitUntil: 'domcontentloaded' })
		await read
		try {
			await tone('light')
		} finally {
			resume()
		}
		await expect(scheme).toHaveValue('starlight')
		await tone('stars')
		await page.unroute('**/api/v2/user')
		await page.addInitScript(() => {
			for (const method of ['getItem', 'setItem']) {
				const original = Storage.prototype[method]
				Storage.prototype[method] = function (name, ...rest) {
					if (name === 'astering.ui.startup' || name === 'vikunja-color-scheme' || name.includes('.theme.'))
						throw new DOMException('Denied', 'SecurityError')
					return original.call(this, name, ...rest)
				}
			}
		})
		await page.reload({ waitUntil: 'domcontentloaded' })
		await expect(scheme).toHaveValue('starlight')
		await tone('stars')
		await page.goto(base + '/ai', { waitUntil: 'domcontentloaded' })
		await expect(page.locator('.ar-page .ar-desk')).toHaveCSS('background-image', /starlight-/)
		await shot('night-chat')
		await page.goto(base + path, { waitUntil: 'domcontentloaded' })
		await expect(scheme).toHaveValue('starlight')
	}
	for (const value of ['light', 'dark', 'auto']) {
		await save(value)
		await expect(sky).not.toHaveCSS('background-image', /url\(/)
	}
	await page.emulateMedia({ colorScheme: 'dark' })
	await tone('dark')
	await page.emulateMedia({ colorScheme: 'light' })
	await tone('light')
	await finish('night theme, startup, durable settings, automatic mode, print')
}

async function readable(locator, label) {
	await expect(locator).toBeVisible()
	const paint = await locator.evaluate((element) => {
		const style = getComputedStyle(element)
		const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
		const levels = (color) => {
			c.clearRect(0, 0, 1, 1)
			c.fillStyle = color
			c.fillRect(0, 0, 1, 1)
			const [r, g, b, a] = Array.from(c.getImageData(0, 0, 1, 1).data, (x) => x / 255)
			const linear = (x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
			return { l: 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b), a }
		}
		const bg = levels(style.backgroundColor),
			fg = levels(style.color)
		return {
			opacity: Number(style.opacity) * bg.a * fg.a,
			ratio: (Math.max(bg.l, fg.l) + 0.05) / (Math.min(bg.l, fg.l) + 0.05),
		}
	})
	console.log('contrast', label, paint.opacity, paint.ratio.toFixed(2))
	assert.equal(paint.opacity, 1, label + ' transparent text or paper')
	assert.ok(paint.ratio >= 4.5, label + ' text contrast')
}

async function setupTheme(actor, theme) {
	const { api, me } = actor
	await api(
		'/user/settings/general',
		{ ...me.settings, frontend_settings: { ...me.settings.frontend_settings, color_schema: theme } },
		'PATCH',
	)
	assert.equal((await api('/user')).settings.frontend_settings.color_schema, theme)
}
async function projectSample(api) {
	const project = await api('/projects', { title: 'NORTH / 雪线观测站', hex_color: '00a984' })
	const path = '/projects/' + project.id
	const task = await api(path + '/tasks', {
		title: 'Starlight review',
		priority: 3,
		due_date: new Date(Date.now() + 3600000).toISOString(),
	})
	const live = await api(path)
	return { path, task, view: (kind) => path + '/' + live.views.find((x) => x.view_kind === kind).id }
}

async function paper(width, zh) {
	const actor = await signedIn(width, zh ? 844 : 1000, zh)
	const { page, context, headers, shot, api, finish } = actor
	await setupTheme(actor, 'starlight')
	const { path, view, task } = await projectSample(api)
	const goto = async (route) => {
		await page.goto(base + route, { waitUntil: 'domcontentloaded' })
		if (legacy) await expect(page.locator('html')).toHaveClass(/theme-starlight/)
		else await expect(page.locator('html')).toHaveAttribute('data-tone', 'stars')
	}
	await goto('/user/settings/general')
	await readable(page.locator(legacy ? '.general-settings' : '.account-general section').first(), 'settings')
	await goto('/')
	await expect(page.locator(legacy ? '.workspace' : '.desk .primary-block')).toBeVisible()
	await shot('night-home')
	await goto(view('kanban'))
	const card = page
		.locator(legacy ? '.kanban-card' : '[data-card="' + task.id + '"]')
		.filter({ hasText: task.title })
	await readable(card, 'board')
	if (!legacy) await expect(page.locator('.ba-board')).toHaveCSS('background-image', /starlight-/)
	await shot('night-board')
	await goto(view('table'))
	await expect(page.getByRole('table').first()).toContainText(task.title)
	await readable(page.locator(legacy ? '.project-table-card' : '.table-wrap table').first(), 'table')
	await goto('/calendar')
	const create = page
		.getByRole('button', { name: zh ? '新建安排' : legacy ? 'New schedule' : 'Schedule', exact: true })
		.filter({ visible: true })
		.first()
	await expect(create).toBeVisible()
	await shot('night-calendar')
	await create.click()
	await readable(page.locator(legacy ? '.calendar-create' : 'dialog.drive-ui[open]').first(), 'calendar')
	await page.keyboard.press('Escape')
	await goto('/ai')
	const main = page.locator(legacy ? '.tcy-assistant:not(.is-embedded) .chat-main' : '.ar-page .ar-desk')
	await expect(main).toHaveCSS('background-image', /linear-gradient.*url\(/)
	await readable(
		page.locator(legacy ? '.tcy-assistant:not(.is-embedded) .composer' : '.ar-page .ar-composer').first(),
		'assistant',
	)
	await shot('night-chat')

	const bytes = await readFile(new URL('../../frontend/tests/fixtures/image-blue.png', import.meta.url))
	const photo = { name: 'NORTH-sky.png', mimeType: 'image/png', buffer: bytes }
	const bg = await context.request.put(base + '/api/v2' + path + '/backgrounds/upload', {
		headers,
		multipart: { background: photo },
	})
	assert.ok(bg.ok(), 'project photo ' + bg.status())
	await goto(view('kanban'))
	await expect(card).toBeVisible()
	if (legacy) {
		await expect(page.locator('.app-container-background')).toHaveClass(/is-visible/)
	} else {
		const bg = page.locator('.backdrop-bound.papered .backdrop-picture img')
		await expect(bg).toBeVisible()
		await expect.poll(() => bg.evaluate((el) => el.complete && el.naturalWidth > 0)).toBe(true)
		await expect(page.locator('.papered .ba-board')).toHaveCSS('background-image', 'none')
	}
	await shot('night-project-photo')
	const upload = await context.request.post(base + '/api/v2/drive/files', {
		headers,
		multipart: { file: photo },
	})
	assert.ok(upload.ok(), 'space photo ' + upload.status())
	const { file_id } = await upload.json()
	const space = await api('/compass/spaces', {
		title: 'My sky',
		theme: 'nebula',
		introduction: '',
		motto: '',
		team_id: 0,
	})
	await api(
		'/compass/spaces/' + space.id,
		{ ...space, background_file_id: file_id, background_focus_x: 50, background_focus_y: 50 },
		'PUT',
	)
	await goto('/compass/spaces/' + space.id)
	const image = page.locator(legacy ? '.compass-backdrop__image' : '.poster[data-theme="nebula"] img').first()
	await expect(image).toBeVisible()
	await expect.poll(() => image.evaluate((el) => el.complete && el.naturalWidth > 0)).toBe(true)
	await expect(image).toHaveCSS('opacity', '1')
	await shot('night-compass-photo')
	await page.emulateMedia({ media: 'print' })
	await expect(image).toBeHidden()
	await expect(page.locator('body')).toHaveCSS('background-image', 'none')
	await finish('opaque surfaces & foreground contrast, personal backgrounds, paper')
}

// Wait for the route's actual content, never count a shell or a loader as a page.
async function inspectLayout(page, width, checkMotion) {
	return page.evaluate(
		async ({ width, checkMotion }) => {
			await document.fonts.ready
			await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
			const problems = new Set()
			const root = document.documentElement
			if (root.scrollWidth > innerWidth) problems.add('document +' + (root.scrollWidth - innerWidth))
			if (Math.abs(innerWidth - width) > 1) problems.add('viewport ' + innerWidth)
			const identify = (el) =>
				el.localName +
				'.' +
				[...el.classList]
					.filter((x) => !x.startsWith('svelte-'))
					.slice(0, 2)
					.join('.')
			if (width < 500) {
				for (const field of document.querySelectorAll(
					'input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]), select, textarea',
				)) {
					if (field.offsetParent === null) continue
					const size = parseFloat(getComputedStyle(field).fontSize)
					if (size < 16)
						problems.add(identify(field) + ' in ' + identify(field.parentElement) + ' ' + size + 'px')
				}
			}
			if (checkMotion) {
				const sizing =
					/^(?:all|top|left|right|bottom|inset|margin|padding|(?:min-|max-)?(?:width|height|inline-size|block-size))(?:-|$)/
				for (const el of document.querySelectorAll('body *')) {
					const style = getComputedStyle(el)
					const durations = style.transitionDuration
						.split(',')
						.map((d) => parseFloat(d) * (d.trim().endsWith('ms') ? 1 : 1000))
					style.transitionProperty.split(',').forEach((raw, i) => {
						const duration = durations[i % durations.length],
							property = raw.trim()
						if (duration > 0 && (duration > 250 || sizing.test(property)))
							problems.add(identify(el) + ' ' + property + ' ' + duration + 'ms')
					})
				}
			}
			return [...problems]
		},
		{ width, checkMotion },
	)
}
async function tour(width) {
	const issues = []
	for (const dark of [false, true]) {
		// Each real page navigation exercises discovery on the old host.
		// Respect its minute-long allowance before logging in another user.
		if (dark && legacy) await new Promise((resolve) => setTimeout(resolve, 61000))
		const zh = width === 390 ? !dark : dark
		const scheme = dark ? 'dark' : 'light'
		const checkMotion = width === 1440 && !dark
		const actor = await signedIn(width, { 320: 568, 390: 844, 1440: 900 }[width], zh, {
			colorScheme: scheme,
			reducedMotion: checkMotion ? 'no-preference' : 'reduce',
		})
		const { page, api, finish, shot } = actor
		await setupTheme(actor, scheme)
		const { task, view, path } = await projectSample(api)
		const when = (offset) => new Date(Date.now() + offset * 86400000).toISOString()
		for (const [name, from, to] of [
			['选择着陆站 · Choose a station', -1, 4],
			['Print a field guide / 整理实测笔记', 0, 1],
			['Landsat / 检查档案', -3, -1],
		])
			await api(path + '/tasks', {
				title: name,
				start_date: when(from),
				end_date: when(to),
				done: to < 0,
				due_date: when(to),
				percent_done: to < 0 ? 1 : 0.4,
			})
		await api('/projects', { title: 'Flight control / 轨道测绘', hex_color: '397dec' })
		await api('/labels', { title: 'Fieldwork / 观测', hex_color: '52a677' })
		const views = [
			['home', '/', '.workspace', '.desk .primary-block'],
			['upcoming', '/tasks/by/upcoming', '.upcoming', '.calendar-screen .cal-controls'],
			['projects', '/projects', '.project-grid .project-card', 'article[data-row]'],
			['list', view('list'), 'ul.tasks > [data-task-id]', '.list ol [data-row]'],
			['gantt', view('gantt'), '.gantt-container', '.chart'],
			['table', view('table'), '.project-table-card', '.table-wrap table'],
			['kanban', view('kanban'), '.kanban-card', '[data-card]'],
			['task', '/tasks/' + task.id, '.task-view', 'dialog.detail[open],.detail .tools'],
			['timeline', '/projects/history', '.project-timeline .timeline-stats', 'main .panel .stats'],
			['chat', '/ai', '.tcy-assistant .chat-main', '.ar-page .ar-desk'],
			['drive', '/drive', '.drive-browser .empty-state', 'main .drive-ui.browser :is(.stage,.first) h2'],
			['general', '/user/settings/general', '.general-settings', '.account-general'],
			['models', '/user/settings/ai', '.tcy-settings .model-tabs', '.ar-settings .ar-setup'],
			['labels', '/labels', '.labels-page', '.sheet .tools'],
			['calendar', '/calendar', '.calendar-command-bar', '.calendar-content'],
		]
		if (!legacy)
			views.push(
				['notes', '/notes', null, 'main .directory'],
				['compass', '/compass', null, 'main .cs h1'],
				['automation', '/automations', null, '.dispatch h1'],
				['team', '/teams', null, 'main h1'],
				['storage', '/user/settings/storage', null, 'main .storage-ui h1'],
				['mcp', '/user/settings/mcp', null, 'main h1'],
			)
		for (const [name, route, old, current] of views) {
			const id = scheme + '-' + name
			await page.goto(base + route, { waitUntil: 'domcontentloaded' })
			const view = page.locator(legacy ? old : current).first()
			const found = await view.waitFor({ state: 'visible', timeout: 6500 }).then(
				() => true,
				() => false,
			)
			if (!found) {
				console.log(
					'MISSING',
					id,
					new URL(page.url()).pathname,
					await page.evaluate(() =>
						[...document.querySelectorAll('main h1, main>*,dialog[open], .app-container>*')]
							.slice(0, 7)
							.map((x) => x.localName + '.' + x.className)
							.join('/'),
					),
				)
				issues.push([id, 'missing page'])
			}
			if (legacy) await expect(page.locator('html')).toHaveClass(new RegExp('\\b' + scheme + '\\b'))
			else await expect(page.locator('html')).toHaveAttribute('data-tone', scheme)
			if (name === 'home') {
				const dismiss = page
					.locator('.guide-welcome button')
					.filter({ hasText: /Dismiss|不再显示/ })
					.first()
				if (await dismiss.isVisible()) await dismiss.click()
			}
			const faults = await inspectLayout(page, width, checkMotion)
			if (faults.length) {
				console.log('FIT', id, faults)
				issues.push([id, ...faults])
			}
			await shot(id)
		}
		await finish('inspected ' + views.length + ' views ' + scheme)
	}
	assert.deepEqual(issues, [])
}

async function accountMenu(zh) {
	assert.ok(!legacy)
	const actor = await signedIn(zh ? 390 : 320, zh ? 844 : 568, zh)
	const { page, shot, finish } = actor
	await page.goto(base + '/user/settings/general', { waitUntil: 'domcontentloaded' })
	const more = page.locator('.profile-layout .more-toggle')
	const dir = page.locator('.profile-layout .more')
	const input = page.locator('.account-general section input').first()
	await expect(input).toBeVisible()
	const steps = [
		[320, 568, 100],
		[360, 720, 125],
		[390, 844, 150],
		[430, 932, 200],
		[768, 1024, 100],
		[1024, 630, 100],
		[1440, 900, 100],
		[1920, 1080, 125],
		[2560, 1080, 200],
		[844, 390, 125],
	]
	for (const [width, height, zoom] of steps) {
		await page.setViewportSize({ width, height })
		await page.evaluate((z) => {
			document.documentElement.style.fontSize = z + '%'
		}, zoom)
		const issues = await inspectLayout(page, width, true)
		assert.deepEqual(issues, [])
		const space = await page.locator('.profile-page').evaluate((node) => node.clientWidth)
		if (space <= 790) {
			await inside(more, width, 'account menu')
			await expect(more).toHaveAttribute('aria-expanded', 'false')
			await expect(dir).toBeHidden()
			if (width > height) await input.scrollIntoViewIfNeeded()
			const editing = await input.boundingBox()
			assert.ok(editing.y + editing.height <= height, JSON.stringify({ width, height, zoom, editing }))
			if (width === 390 || width === 320) await shot('compact-menu-' + width)
			await more.tap()
			await expect(more).toHaveAttribute('aria-expanded', 'true')
			for (const link of await dir.getByRole('link').all()) {
				await inside(link, width, 'setting link')
			}
			await more.focus()
			await more.press('Tab')
			await expect(dir.getByRole('link').first()).toBeFocused()
			await more.tap()
			await expect(dir).toBeHidden()
		} else {
			await expect(dir).toBeVisible()
			await expect(more).toBeHidden()
			if (!zh) {
				const split = await page.locator('#rail:not(.expanded) a').evaluateAll((nodes) =>
					nodes.flatMap((a) => {
						const walker = document.createTreeWalker(a, NodeFilter.SHOW_TEXT)
						let item = walker.nextNode(),
							broken = []
						while (item) {
							for (const match of item.textContent.matchAll(/[A-Za-z]+/g)) {
								const r = new Range()
								r.setStart(item, match.index)
								r.setEnd(item, match.index + match[0].length)
								if (r.getClientRects().length > 1) broken.push(match[0])
							}
							item = walker.nextNode()
						}
						return broken
					}),
				)
				assert.deepEqual(split, [])
			}
		}
		console.log('fit', width, height, zoom)
	}
	await page.evaluate(() => document.documentElement.style.removeProperty('font-size'))
	await page.setViewportSize({ width: 320, height: 568 })
	await more.tap()
	await dir.locator('a[href="/user/settings/storage"]').tap()
	await expect(page.locator('.storage-ui h1')).toBeVisible()
	await page.goBack()
	await expect(input).toBeVisible()
	await finish('account drawer, focus, route/back and sidebar, 10 mixed viewports')
}

async function pageFits(page, width, reason) {
	const geometry = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth])
	assert.equal(geometry[1], width, reason + ' resized')
	assert.ok(geometry[0] <= width + 1, reason + ' overflow ' + JSON.stringify(geometry))
}
async function daylight() {
	const { page, api, finish, shot } = await signedIn(320, 700, true)
	const address = '2001:0db8:0042:0000:0000:8a2e:0370:7334'
	const agent = 'Mozilla/5.0 (Android 13; wv) Version/4.0 Chrome/121.0 Mobile Safari/537.36'
	await page.goto(base + '/user/settings/sessions')
	await page.addStyleTag({ content: 'html {font-size:20px!important}' })
	const target = page
		.locator(legacy ? '.session-list tbody tr' : '.profile-content section li')
		.filter({ hasText: address })
	const summary = target.locator('summary')
	await expect(summary).toHaveText('Android · WebView 121')
	await summary.click()
	await expect(target.getByText(agent, { exact: true })).toBeVisible()
	await expect(
		target.locator(legacy ? '.session-network bdi' : 'small bdi').filter({ hasText: address }),
	).toHaveText(address)
	const button = target.getByRole('button')
	await expect(button).toHaveCSS('white-space', 'nowrap')
	assert.ok(await target.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
	await button.scrollIntoViewIfNeeded()
	await pageFits(page, 320, 'session')
	await shot('ipv6')
	await button.click()
	const prompt = page.locator('dialog[open]')
	await expect(prompt).toContainText(address)
	if (!legacy) {
		await inside(prompt.getByText(address, { exact: true }), 320, 'full IPv6')
		await expect(prompt.getByText(agent, { exact: true })).toBeVisible()
	}
	await pageFits(page, 320, 'revoke')
	await shot('revoke')
	await page.keyboard.press('Escape')
	await expect(prompt).toBeHidden()
	await expect(target).toBeVisible()
	if (!legacy) await expect(button).toBeFocused()
	console.log('PASS', variant, engine, '320 session IPv6 125% type and cancel')
	const { path, view } = await projectSample(api)
	const title = '调研可供选择的语音识别方案与现场离线识别的可行性'
	await api(path + '/tasks', { title })
	await page.setViewportSize({ width: 390, height: 770 })
	await page.goto(base + view('table'))
	const cell = page
		.locator(legacy ? '.project-table tbody .task-title-column' : '.table-wrap td')
		.filter({ hasText: title })
	await expect(cell).toBeVisible()
	assert.ok((await cell.boundingBox()).width >= 175)
	const region = page.locator(legacy ? '.project-table-scroll' : '.table-wrap .scroll')
	assert.ok(await region.evaluate((el) => el.clientWidth < el.scrollWidth))
	const pan = (dir, zh) =>
		page.locator(legacy ? '[data-table-pan="' + dir + '"]' : '.table-wrap [aria-label="' + zh + '"]')
	const previous = pan('left', '向左滚动')
	await expect(previous).toBeDisabled()
	await pan('right', '向右滚动').click()
	const x = () => region.evaluate((el) => el.scrollLeft)
	await expect.poll(x).toBeGreaterThan(30)
	await voiceButton(page).click()
	const input = voiceInput(page)
	await input.fill('向左翻')
	await input.press('Enter')
	await expect.poll(x, { timeout: 3500 }).toBeLessThan(2)
	await expect(previous).toBeDisabled()
	await pageFits(page, 390, 'spoken pan')
	await shot('table-pan')
	await finish('390px Chinese task width and table pan through the real text command entry')
}
function voiceButton(page) {
	return page.locator(
		legacy ? '[data-navigation-trigger="header"]' : '.mast button[aria-label="语音控制"]:visible',
	)
}
function voiceInput(page) {
	return page.locator(legacy ? '[data-navigation-input]' : 'dialog.voice-unit input[aria-label="输入指令"]')
}
async function largeType() {
	const { page, finish, shot } = await signedIn(320, 680, true)
	await page.goto(base + '/calendar')
	await page.addStyleTag({ content: 'html {font-size:20px!important}' })
	for (const width of [320, 768, 1280]) {
		await page.setViewportSize({ width, height: 680 })
		const date = page.locator(legacy ? '.calendar-date-input' : '.cal-controls .steps input')
		await expect(date).toBeVisible()
		await page.evaluate(() => document.fonts.ready)
		await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
		const box = await date.boundingBox()
		console.log('calendar', variant, width, 'date width', box.width)
		await shot('date-' + width)
		// Native date editors report extra internal picker width even when
		// every segment is visible. Measure the input and page separately.
		assert.ok(box.x >= 0 && box.x + box.width <= width + 1)
		console.log(
			'date element',
			await date.evaluate((el) => [el.clientWidth, el.scrollWidth, el.value.length]),
		)
		await pageFits(page, width, 'calendar')
		assert.ok(box.width >= 130, 'date ' + box.width)
		if (legacy) {
			await expect(page.locator('.navbar .project-title')).toHaveText('日历')
			await expect(page.locator('body')).toHaveClass(/has-daylight/)
		} else {
			await expect(page.locator('html')).toHaveAttribute('data-tone', 'light')
			await inside(page.locator('.cal-controls h1'), width, 'calendar period')
		}
		const trigger = voiceButton(page)
		await inside(trigger, width, 'voice')
		await trigger.click()
		await expect(voiceInput(page)).toBeVisible()
		const config = page.locator(
			legacy ? '[data-navigation-options] > summary' : 'dialog.voice-unit [aria-label="语音设置"]',
		)
		if (!legacy) await expect(config).toBeEnabled()
		if (legacy || (await config.getAttribute('aria-expanded')) !== 'true') await config.click()
		const panel = page.locator(legacy ? '[data-navigation-panel]' : 'dialog.voice-unit')
		if (!legacy) {
			await expect(config).toHaveAttribute('aria-expanded', 'true')
			await expect(panel.locator('select').first()).toBeVisible()
			await inside(panel, width, 'speech settings')
		}
		await shot('voice-' + width)
		if (legacy) await page.locator('[data-navigation-done]').click()
		else {
			await config.click()
			await expect(config).toHaveAttribute('aria-expanded', 'false')
		}
		await pageFits(page, width, 'voice')
		await page.keyboard.press('Escape')
		await expect(panel).not.toBeVisible()
		await expect(trigger).toBeFocused()
	}
	await finish('calendar, dates, voice options and focus at 320, 768, 1280 with 125% type')
}
async function driveAccess(width) {
	const { page, finish, shot } = await signedIn(width, 740, false, {}, 'archive' + width)
	await page.goto(base + '/drive')
	const drive = page.locator(legacy ? '.drive-browser' : '.drive-ui.browser')
	const first = drive.locator(legacy ? '.drive-first-use' : '.first')
	await expect(first).toBeVisible()
	const btn = (root, name) => root.getByRole('button', { name, exact: true })
	const select = btn(drive, legacy ? 'Select files' : 'Select')
	await expect(select).toHaveCount(0)
	const access = drive.locator(legacy ? '.drive-access' : 'details.access')
	const summary = access.locator('summary')
	await expect(summary).toContainText('Your drive is private.')
	await summary.click()
	await expect(access.locator('p')).toBeVisible()
	await pageFits(page, width, 'explain ownership')
	await shot('drive-access')
	await summary.press('Enter')
	await expect(access.locator('p')).toBeHidden()
	const heading = drive.locator(legacy ? '.drive-heading' : '.mast')
	const upload = heading.locator(legacy ? '.button' : 'button.add')
	const title = heading.locator('h1')
	await expect(upload).toBeVisible()
	assert.ok((await upload.boundingBox()).y < (await title.boundingBox()).y + 15)
	await pageFits(page, width, 'first upload')
	await shot('drive-empty')
	const name = 'Observations-from-the-prototype-user-interview.txt'
	const item = { name, mimeType: 'text/plain', buffer: Buffer.from('Ideas') }
	if (legacy) await drive.locator('input[type=file]').setInputFiles(item)
	else {
		const [picker] = await Promise.all([page.waitForEvent('filechooser'), btn(first, 'Choose files').click()])
		await picker.setFiles(item)
		const dialog = page.getByRole('dialog')
		await btn(dialog, 'Start upload').click()
		await expect(dialog.getByRole('status')).toContainText('Uploaded 1 / 1')
		await btn(dialog, 'Done').click()
	}
	await expect(select).toBeInViewport()
	const card = drive.locator(legacy ? '.drive-card' : '[data-file]').filter({ hasText: name })
	await expect(card).toBeInViewport()
	if (width === 320) await page.addStyleTag({ content: 'html {font-size:20px!important}' })
	await pageFits(page, width, 'uploaded')
	await select.click()
	if (legacy) {
		const checkbox = drive.locator('.drive-card-selection input')
		// The old floating upload panel can cover the first checkbox at 390px.
		// Record this separately instead of forcing a click through the overlay.
		const usable = await checkbox.click({ trial: true, timeout: 1700 }).then(
			() => true,
			() => false,
		)
		if (usable) await checkbox.click()
		else {
			await expect(page.locator('.upload-center')).toBeVisible()
			console.log('legacy upload panel, keyboard selection', width)
			await checkbox.focus()
			await checkbox.press('Space')
		}
	} else await card.click()
	await expect(drive.locator(legacy ? '.drive-batch' : '.bulk .count strong')).toContainText(
		legacy ? '1 selected' : 'Selected 1 / 1',
	)
	await pageFits(page, width, 'bulk')
	await shot('drive-selected')
	if (!legacy) {
		for (const text of ['Cancel', 'Upload']) {
			const control = btn(heading, text)
			await inside(control, width, text)
			assert.ok(
				await control.evaluate((el) => {
					const range = document.createRange()
					range.selectNodeContents(el)
					return range.getBoundingClientRect().height <= parseFloat(getComputedStyle(el).fontSize) * 1.6
				}),
				text + ' wrapped',
			)
		}
		for (const control of await drive.locator('.commands .action').all())
			await inside(control, width, 'batch button')
		await btn(drive, 'Cancel').click()
		await expect(select).toBeVisible()
		await expect(access.locator('summary')).toBeVisible()
		await expect(first).toHaveCount(0)
		await btn(drive, 'Pinned').click()
		await expect(drive.getByText('Nothing pinned')).toBeVisible()
		await expect(first).toHaveCount(0)
		await btn(drive, 'Files').click()
		await expect(card).toBeVisible()
	}
	await finish('Drive private access, first upload and selection')
}
async function dayBoard(width = 1440) {
	const touch = width < 840
	for (const scheme of ['light', 'dark']) {
		const actor = await signedIn(width, touch ? 844 : 900, scheme === 'dark', {
			colorScheme: touch ? (scheme === 'light' ? 'dark' : 'light') : scheme,
		})
		const { page, api, finish, shot } = actor
		await setupTheme(actor, scheme)
		const { task, view } = await projectSample(api)
		const list = view('list'),
			board = view('kanban')
		let navigations = 0
		page.on('request', (request) => {
			if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++
		})
		const checkTheme = async (inBoard) => {
			await pageFits(page, width, inBoard ? 'board' : 'list')
			if (!legacy) {
				await expect(page.locator('html')).toHaveAttribute('data-tone', scheme)
				const boardScope = page.locator(inBoard ? '[data-board]' : '.views[data-view=list]')
				await expect(boardScope).toBeVisible()
				await expect(boardScope).toHaveCSS('background-image', 'none')
				await readable(boardScope, scheme + ' ' + (inBoard ? 'board' : 'list'))
			} else {
				await expect(page.locator('html')).toHaveClass(new RegExp('\\b' + scheme + '\\b'))
				const body = expect(page.locator('body'))
				if (!inBoard && scheme === 'light') await body.toHaveClass(/has-daylight/)
				else await body.not.toHaveClass(/has-daylight/)
			}
		}
		await page.goto(base + list)
		const boardLink = page.locator('.switch-view-nav a[href="' + board + '"]:visible').first()
		const dropdown = page.locator('.switch-view-dropdown-trigger:visible').first()
		const select = page.locator('.views .ba-tools select').first()
		const switcher = legacy ? boardLink.or(dropdown).first() : select
		await expect(switcher).toBeVisible()
		await checkTheme(false)
		const press = (target) => (touch ? target.tap() : target.click())
		if (legacy) {
			if (await dropdown.count()) await press(dropdown)
			await press(boardLink)
		} else await select.selectOption(board.split('/').pop())
		const card = page
			.locator(legacy ? '.kanban-card__title-link' : '[data-card="' + task.id + '"] [data-open]')
			.first()
		await expect(card).toBeVisible()
		await expect.poll(() => new URL(page.url()).pathname).toBe(board)
		await checkTheme(true)
		await press(card)
		const surface = page.locator(legacy ? '.task-view' : 'dialog.detail[open]')
		await expect(surface).toBeVisible()
		if (legacy) await expect.poll(() => new URL(page.url()).pathname).toBe('/tasks/' + task.id)
		else {
			const active = new URL(page.url())
			assert.equal(active.pathname, board)
			assert.equal(active.searchParams.get('task'), String(task.id))
		}
		await checkTheme(true)
		await shot('task-from-' + scheme + '-board')
		await page.goBack()
		await expect(surface).toHaveCount(0)
		await expect(card).toBeVisible()
		await expect.poll(() => new URL(page.url()).pathname).toBe(board)
		assert.ok(!new URL(page.url()).searchParams.has('task'))
		await checkTheme(true)
		await page.goBack()
		await expect(switcher).toBeVisible()
		await expect.poll(() => new URL(page.url()).pathname).toBe(list)
		await checkTheme(false)
		assert.equal(navigations, 1, 'unexpected document reload on view switch')
		await finish(scheme + ' list / board / task / board / list without document reload')
	}
}

try {
	if (mode === 'brand') {
		for (const width of [1440, 320]) {
			// A new browser profile also reads the unauthenticated discovery
			// routes. Give .81 its full per-minute allowance between pairs.
			if (width === 320 && legacy) await new Promise((resolve) => setTimeout(resolve, 61000))
			for (const zh of [false, true]) await brand(width, zh)
		}
	} else if (mode === 'night') {
		await night(1440, false)
		await night(390, true)
	} else if (mode === 'paper') {
		await paper(1440, false)
		await paper(390, true)
	} else if (mode === 'tour') {
		await tour(1440)
	} else if (mode === 'tour390') {
		await tour(390)
	} else if (mode === 'tour320') {
		await tour(320)
	} else if (mode === 'accountMenu') {
		await accountMenu(false)
		await accountMenu(true)
	} else if (mode === 'daylight') {
		await daylight()
	} else if (mode === 'largeType') {
		await largeType()
	} else if (mode === 'driveAccess') {
		for (const width of [320, 390, 1440]) await driveAccess(width)
	} else if (mode === 'driveWait') {
		assert.equal(engine, 'chromium')
		const { transferJourney } = await import('./transfer-journey.mjs')
		for (const width of [1440, 390]) {
			const zh = width === 390
			const actors = await signedIn(width, 900, zh)
			await transferJourney({ ...actors, base, width, zh, legacy, expect, inside })
			await actors.finish('directory wait, editable search, private download in dialog and verified bytes')
		}
	} else if (mode === 'dayBoard') {
		await dayBoard()
	} else if (mode === 'dayBoard390') {
		await dayBoard(390)
	} else if (mode === 'workspace-controls') {
		const { workspaceControls } = await import('./workspace-appearance.mjs')
		const actor = await signedIn(1440, 900, false)
		await workspaceControls({ ...actor, base, expect, legacy })
	} else if (mode === 'workspace-agenda') {
		const { workspaceAgenda } = await import('./workspace-appearance.mjs')
		const actor = await signedIn(1440, 900, false)
		await workspaceAgenda({ ...actor, base, expect, legacy })
	} else if (mode === 'workspace-recent' || mode === 'workspace-recent390') {
		const { workspaceRecent } = await import('./workspace-appearance.mjs')
		const owner = await signedIn(1440, 900, true)
		const touch = mode === 'workspace-recent390'
		const member = await signedIn(touch ? 390 : 1440, touch ? 844 : 900, false)
		await workspaceRecent({ owner, member, base, expect, legacy, touch })
	} else if (mode === 'workspace-title') {
		const { workspaceProjectTitle } = await import('./workspace-appearance.mjs')
		for (const width of [1024, 1440, 320, 390]) {
			const zh = width === 320
			const actor = await signedIn(width, width === 320 ? 568 : 900, zh)
			await workspaceProjectTitle({ ...actor, base, expect, width, zh })
		}
	} else if (mode === 'spoken-notes' || mode === 'spoken-recordings') {
		const { spokenNotes } = await import('./voice-notes.mjs')
		for (const width of [1440, 390]) {
			const zh = width === 390
			const actor = await signedIn(width, zh ? 844 : 900, zh)
			const lookup = mode === 'spoken-recordings'
			await spokenNotes({ ...actor, base, width, zh, legacy, expect, inside, lookup })
			await actor.finish(
				lookup
					? 'account dates, repaired choices, transcript match and recording order'
					: 'note order, page boundary, active reading pane and transcript',
			)
		}
	} else if (mode === 'spoken-preferences') {
		const { voicePreferences } = await import('./voice-preferences.mjs')
		for (const width of [1440, 390, 320]) {
			const zh = width === 390
			const actor = await signedIn(width, width === 320 ? 730 : 844, zh)
			await voicePreferences({ ...actor, base, width, zh, legacy, expect, inside })
			await actor.finish('voice opens preferences in place and preserves the unsent draft on return')
		}
	} else if (mode === 'spoken-draft') {
		const { voiceDraft } = await import('./voice-draft.mjs')
		for (const width of [320, 390]) {
			const zh = width === 390
			const actor = await signedIn(width, zh ? 844 : 730, zh)
			await voiceDraft({ ...actor, base, width, zh, legacy, expect, inside })
			await actor.finish('explicit unsent draft, optional visible link, no action and no hidden page content')
		}
	} else if (mode === 'spoken-aliases') {
		const { spokenAliases } = await import('./voice-aliases.mjs')
		const owner = await signedIn(1440, 900, false, {}, 'aliasowner')
		const created = await owner.api('/projects', { title: '星海独立课堂' })
		const project = await owner.api('/projects/' + created.id)
		const widths = process.env.APP_ALIAS_WIDTH ? [Number(process.env.APP_ALIAS_WIDTH)] : [1440, 390, 320]
		for (const width of widths) {
			const zh = width !== 320
			const actor = await signedIn(width, width === 320 ? 670 : 840, zh, {}, `alias${width}`)
			await spokenAliases({ actor, owner, project, base, width, zh, legacy, expect, inside })
			await actor.finish('personal project shortcut, cold reload, revocation and concurrent revisions')
		}
		await owner.finish('private voice-shortcut project created through its real project API')
	} else if (mode === 'spoken-opening') {
		const { opening } = await import('./voice-opening.mjs')
		for (const width of [1366, 320]) {
			const zh = width === 320
			const actor = await signedIn(width, zh ? 730 : 900, zh)
			await opening({ ...actor, base, width, zh, legacy, expect })
			await actor.finish('real site recognition, cold panel, no recording and deferred personal choices')
		}
	} else if (mode === 'spoken-examples' || mode === 'spoken-shortcuts') {
		const { spoken } = await import('./voice-commands.mjs')
		const shortcuts = mode === 'spoken-shortcuts'
		for (const width of shortcuts ? [390] : [1440, 390, 320]) {
			const zh = width === 390
			const actor = await signedIn(
				width,
				width === 320 ? 650 : zh ? 844 : 900,
				zh,
				{},
				width === 320 ? 'atlasvoice' : undefined,
			)
			await spoken({ ...actor, base, width, zh, legacy, expect, inside, mode })
			await actor.finish(
				shortcuts
					? '21 in-app voice destinations without document reload'
					: 'local examples, exact time, viewport scroll and contextual routes',
			)
		}
	} else if (mode === 'spoken') {
		const { spoken } = await import('./voice-commands.mjs')
		for (const width of [1366, 390]) {
			const zh = width === 390
			const actor = await signedIn(width, zh ? 844 : 900, zh)
			await spoken({ ...actor, base, width, zh, legacy, expect, inside })
			await actor.finish('spoken repairs, scoped matches, relative calendar and Drive views')
		}
	} else throw new Error('Unknown appearance journey')
} catch (error) {
	for (const context of browser.contexts())
		for (const page of context.pages()) {
			console.log('interrupted', new URL(page.url()).pathname)
			await page.screenshot({ path: join(folder, 'interrupted.png') }).catch(() => {})
		}
	throw error
} finally {
	await browser.close()
}
