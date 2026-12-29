import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect as baseExpect, firefox, webkit } from '@playwright/test'
import { paint, ratio } from './reading-contrast-paint.mjs'

const {
	LAB_ORIGIN: origin,
	ENGINE: engine,
	CONTRAST_OUTPUT: output,
	CONTRAST_THEME: selectedTheme,
	CONTRAST_WIDTH: selectedWidth,
	CONTRAST_VIEW: selectedView,
	CONTRAST_SEARCH_LAYOUT: searchLayout,
	CONTRAST_ISOLATED_PAGES: isolatedPages,
} = process.env
assert.ok(origin && origin.startsWith('http://127.0.0.1:') && output && !process.env.DATABASE_URL)
const expect = baseExpect.configure({ timeout: 5000 })
const api = origin + '/api/v2'
const date = '2039-10-26'
const prior = '2039-10-25'
const titles = {
	project: 'Station pressure log',
	note: 'Instrument reference note',
	entry: 'Station calibration record',
	task: 'Verify the pressure gauge',
}
const noteText = 'Set the reference gauge before reading the station measurement.'
const entryText = 'The comparison uses a fixed reading so it can be checked in each view.'
const rows = []
const scenarios = []
const apiRequest = async (path, method, data, status, token, context) => {
	const headers = {
		'Content-Type': method === 'PATCH' ? 'application/merge-patch+json' : 'application/json',
		...(token ? { Authorization: 'Bearer ' + token } : {}),
	}
	const response = context
		? await context.request.fetch(api + path, { method, headers, data, maxRedirects: 0 })
		: await fetch(api + path, { method, headers, body: JSON.stringify(data), redirect: 'error' })
	assert.equal(
		typeof response.status === 'function' ? response.status() : response.status,
		status,
		method + ' ' + path,
	)
	return status === 204 ? undefined : response.json()
}

async function fixture() {
	const username = 'contrast-' + randomUUID().slice(0, 9)
	const credentials = { username, password: randomUUID() + randomUUID() }
	await apiRequest('/register', 'POST', { ...credentials, email: username + '@example.test' }, 201)
	const { token } = await apiRequest('/login', 'POST', credentials, 200)
	const create = (path, data) => apiRequest(path, 'POST', data, 201, token)
	const project = await create('/projects', { title: titles.project })
	const task = await create('/projects/' + project.id + '/tasks', {
		title: titles.task,
		start_date: date + 'T09:00:00+08:00',
		end_date: date + 'T10:00:00+08:00',
		priority: 4,
	})
	const note = await create('/notes', { title: titles.note, content: '## Reference setting\n\n' + noteText })
	const space = await create('/compass/spaces', { title: 'Calibration notebook', theme: 'aurora' })
	const entry = await create('/compass/spaces/' + space.id + '/entries', {
		title: titles.entry,
		theme: 'inherit',
		kind: 'memory',
		state: 'active',
		tags: ['reference'],
		category: 'Station log',
		subtitle: 'A controlled synthetic reading',
		quote: 'Read once, then verify the setting.',
		content:
			'<h2>Reference setting</h2><p>' +
			entryText +
			'</p><h2>Read again</h2><p>Confirm the result against the log.</p>',
	})
	return { credentials, token, project, task, note, entry }
}

const button = (root, name) => root.getByRole('button', { name, exact: true })
const visual = (root, text) => root.getByText(text, { exact: true })
const serialize = (value) => (value === undefined ? undefined : Number(value.toFixed(3)))
const save = (page, prefix, name) =>
	page.screenshot({ path: join(output, prefix + '-' + name + '.png'), animations: 'disabled' })
function requestCategory(url) {
	const path = new URL(url).pathname
	const group = path.match(
		/^\/api\/v2\/(notes|compass|tasks|projects|user|notifications|events)(?:\/|$)/,
	)?.[1]
	const asset = path.match(/^\/assets\/([\w-]+-[\w-]{8,}\.(?:js|css))$/)?.[1]
	return group ? 'api/' + group : (asset ?? 'other')
}
function errorCategory(error) {
	const summary = error.name + ': ' + error.message
	if (summary.includes('ResizeObserver')) return 'ResizeObserver loop'
	const fetch = summary.match(/Fetch API cannot load\s+(https?:\s*\/\/[^\s)]+)/)
	if (fetch) {
		try {
			return 'Fetch API cannot load ' + requestCategory(fetch[1].replace(/\s/g, ''))
		} catch {
			return 'Fetch API cannot load'
		}
	}
	return /^(?:[A-Za-z]*Error)$/.test(error.name) ? error.name : 'PageError'
}
function record(prefix, name, category, value, limit, detail, status) {
	rows.push({
		scenario: prefix,
		name,
		category,
		ratio: serialize(value),
		minimum: limit,
		status: status ?? (value === undefined ? 'review' : value >= limit ? 'pass' : 'fail'),
		...detail,
	})
}
async function rasterBackdrop(locator, ink) {
	await locator.evaluate((node) => node.setAttribute('data-reading-contrast-sample', ''))
	let png
	try {
		png = await locator.screenshot({
			scale: 'css',
			animations: 'disabled',
			style:
				'[data-reading-contrast-sample] { -webkit-text-fill-color: transparent !important; text-shadow: none !important }',
		})
	} finally {
		await locator.evaluate((node) => node.removeAttribute('data-reading-contrast-sample'))
	}
	const colors = await locator.page().evaluate(async (encoded) => {
		const bitmap = await createImageBitmap(
			new Blob([Uint8Array.from(atob(encoded), (byte) => byte.charCodeAt(0))]),
		)
		const canvas = document.createElement('canvas')
		canvas.width = bitmap.width
		canvas.height = bitmap.height
		const ctx = canvas.getContext('2d')
		ctx.drawImage(bitmap, 0, 0)
		bitmap.close()
		const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
		const unique = new Map()
		for (let i = 0; i < data.length; i += 4) {
			const color = [data[i], data[i + 1], data[i + 2]]
			const key = color.join(',')
			if (!unique.has(key)) unique.set(key, color)
		}
		return [...unique.values()]
	}, png.toString('base64'))
	return { rasterColors: colors.length, minimum: Math.min(...colors.map((color) => ratio(ink, color))) }
}
async function text(prefix, name, locator, part) {
	await expect(locator).toBeVisible()
	if (part === 'placeholder') {
		await expect(locator).toHaveValue('')
		if (prefix.startsWith('320-dark-') || prefix.startsWith('320-light-'))
			await locator
				.locator('..')
				.screenshot({ path: join(output, prefix + '-search.png'), animations: 'disabled' })
	}
	const detail = await locator.evaluate(paint, part)
	const large = detail.font >= 24 || (detail.font >= 18.6667 && detail.weight >= 700)
	const limit = large ? 3 : 4.5
	if (name === 'timezone' && detail.foreground && !detail.background) {
		const measured = await rasterBackdrop(locator, detail.foreground)
		record(
			prefix,
			name,
			'text-raster',
			measured.minimum,
			limit,
			{ ...detail, rasterColors: measured.rasterColors },
			measured.minimum < limit ? 'review' : 'pass',
		)
	} else record(prefix, name, 'text', ratio(detail.foreground, detail.background), limit, detail)
	return detail
}
async function selection(prefix, name, selected, regular) {
	await expect(selected).toBeVisible()
	await expect(regular).toBeVisible()
	const active = await selected.evaluate(paint)
	const rest = await regular.evaluate(paint)
	const cues = { active, rest }
	const fill = ratio(active.background, rest.background)
	const edges = active.borders
		.filter((edge, i) => edge.width > 0 && edge.color !== rest.borders[i].color)
		.map((edge) => ratio(edge.paint, active.background) ?? 0)
	const cue = edges.length ? Math.max(...edges, fill ?? 0) : fill
	if (cue !== undefined && cue < 3) record(prefix, name, 'selected-indicator', cue, 3, cues, 'review')
	else record(prefix, name, 'selected-indicator', cue, 3, cues)
}
async function form(prefix, name, control) {
	const detail = await text(prefix, name + '-value', control)
	const edge = !detail.surrounding
		? undefined
		: Math.max(
				...detail.borders
					.filter((stroke) => stroke.width > 0 && !['none', 'hidden'].includes(stroke.line))
					.map((stroke) => ratio(stroke.paint, detail.surrounding) ?? 0),
				ratio(detail.background, detail.surrounding) ?? 0,
			)
	record(
		prefix,
		name + '-boundary',
		'field-boundary',
		edge,
		3,
		detail,
		edge === undefined || edge < 3 ? 'review' : 'pass',
	)
}
async function focus(page, prefix, name, control) {
	await control.scrollIntoViewIfNeeded()
	await page.mouse.move(0, 0)
	const rest = await control.evaluate(paint)
	// Establish the preceding stop, then let an actual Tab move to the named control.
	await page.keyboard.press('Tab')
	await control.focus()
	await page.keyboard.press('Shift+Tab')
	await page.keyboard.press('Tab')
	await expect(control).toBeFocused()
	const detail = await control.evaluate(paint)
	const outlineAgainst = detail.outlineOffset < 0 ? detail.background : detail.surrounding
	const outline = ratio(detail.outline, outlineAgainst)
	const alternate = detail.borders
		.map((border, i) =>
			border.color !== rest.borders[i].color && border.width > 0
				? ratio(border.paint, rest.borders[i].paint)
				: undefined,
		)
		.filter((value) => value !== undefined)
	const signal = outline === undefined ? (alternate.length ? Math.max(...alternate) : undefined) : outline
	const clipped =
		detail.outline && detail.room.every((room) => room < detail.outlineWidth + detail.outlineOffset - 1)
	const missing =
		!detail.focusVisible ||
		clipped ||
		(!detail.cssOutline && detail.shadow === rest.shadow && !alternate.length)
	record(
		prefix,
		name,
		'focus',
		signal,
		3,
		{ ...detail, restingOutline: rest.cssOutline },
		missing ? 'fail' : undefined,
	)
}

async function notes(page, data, prefix, open) {
	await open('/notes')
	await text(prefix, 'search-hint', page.getByRole('searchbox', { name: 'Search notes' }), 'placeholder')
	await open('/notes/' + data.note.id)
	const title = page.getByRole('textbox', { name: 'Note title', exact: true })
	await expect(title).toHaveValue(titles.note)
	await form(prefix, 'title-field', title)
	const revision = page.locator('.sheet .version')
	if (await revision.isVisible()) await text(prefix, 'revision', revision)
	const read = button(page, 'Read')
	await read.click()
	await text(prefix, 'article', visual(page, noteText))
	await text(prefix, 'selected-tab-text', read)
	await selection(prefix, 'tabs', read, button(page, 'Edit'))
	await focus(page, prefix, 'tab-keyboard', read)
	await save(page, prefix, 'read-focus')
	await button(page, 'More actions').click()
	const details = page.getByRole('dialog', { name: 'Note information' })
	await text(prefix, 'metadata', details.locator('.hint').first())
	await button(page, 'Delete note').click()
	const confirmation = page.getByRole('dialog', { name: 'Permanently delete note?' })
	await text(
		prefix,
		'deletion-warning',
		visual(confirmation, 'The article, transcript, and organization records will be erased permanently.'),
	)
	await text(prefix, 'deletion-count', confirmation.locator('p.notice'))
	const cancel = button(confirmation, 'Cancel')
	await text(prefix, 'danger-action', button(confirmation, 'Delete permanently'))
	await focus(page, prefix, 'delete-cancel-keyboard', cancel)
	await save(page, prefix, 'delete-warning')
	await cancel.click()
	await expect(confirmation).toHaveCount(0)
}

async function compass(page, data, prefix, open) {
	await open('/compass/spaces/' + data.entry.space_id)
	await text(prefix, 'search-hint', page.getByRole('searchbox', { name: 'Search writings' }), 'placeholder')
	await open('/compass/entries/' + data.entry.id)
	const article = page.getByRole('article', { name: titles.entry, exact: true })
	await expect(article).toBeVisible()
	await text(prefix, 'article', visual(article, entryText))
	await text(prefix, 'byline', article.locator('.byline'))
	await text(prefix, 'classification', article.locator('.accent small'))
	await text(prefix, 'quote', article.locator('blockquote'))
	await text(prefix, 'tag', article.getByRole('link', { name: '#reference' }))
	const preferences = button(page, 'Reading preferences')
	await focus(page, prefix, 'preferences-keyboard', preferences)
	await save(page, prefix, 'reader-focus')
	await preferences.click()
	const dialog = page.getByRole('dialog', { name: 'Reading preferences' })
	const font = dialog.getByRole('combobox', { name: 'Text style' })
	await text(prefix, 'style-label', visual(dialog, 'Text style'))
	await form(prefix, 'style-field', font)
	await focus(page, prefix, 'style-keyboard', font)
	await save(page, prefix, 'settings-focus')
	await page.keyboard.press('Escape')
	await expect(dialog).toHaveCount(0)
}

async function calendar(page, data, prefix, open) {
	const query = new URLSearchParams({
		view: 'week',
		days: '3',
		date: prior,
		selected: date,
		project: data.project.id,
		important: '1',
		zoom: '125',
		at: '08:30',
	})
	await open('/calendar?' + query)
	const area = page.getByRole('region', { name: 'Calendar', exact: true })
	const event = area.locator('[data-event="' + data.task.id + ':range:' + date + '"]')
	await expect(event).toContainText(titles.task)
	await text(prefix, 'timezone-and-count', area.locator('.period p'))
	const chosen = area.locator('.heads .heading[aria-pressed=true]')
	await text(prefix, 'selected-day-text', chosen.locator('b'))
	await selection(
		prefix,
		'day',
		chosen.locator('b'),
		area.locator('.heads .heading[aria-pressed=false] b').first(),
	)
	await text(prefix, 'event-title', visual(event, titles.task))
	await text(prefix, 'event-time', event.locator('small'))
	await form(prefix, 'date-field', area.getByLabel('Go to date', { exact: true }))
	const filters = button(area, 'Filters')
	if (await filters.isVisible()) await filters.click()
	const filter = area.getByRole('combobox', { name: 'Filter project', exact: true })
	await form(prefix, 'project-filter', filter)
	await focus(page, prefix, 'project-filter-keyboard', filter)
	await save(page, prefix, 'filter-focus')
}

async function history(page, data, prefix, open) {
	const query = new URLSearchParams({
		year: '2039',
		month: '10',
		day: date,
		project: data.project.id,
		status: 'active',
	})
	await open('/projects/history?' + query)
	const region = page.getByRole('region', { name: 'Project timeline', exact: true })
	const dateButton = region.locator('[data-day="' + date + '"]')
	await expect(dateButton).toHaveAttribute('aria-pressed', 'true')
	await expect(region.getByRole('article')).toHaveCount(1)
	await text(prefix, 'timezone', visual(region, 'Asia/Shanghai'))
	await text(prefix, 'secondary-count-label', region.locator('.stats span').first())
	await text(prefix, 'selected-day-text', dateButton)
	await selection(prefix, 'day', dateButton, region.locator('[data-day="2039-10-27"]'))
	const schedule = region.getByRole('link', { name: 'Schedules', exact: true })
	await text(prefix, 'selected-view-text', schedule)
	await selection(prefix, 'view', schedule, region.getByRole('link', { name: 'Milestones', exact: true }))
	await text(prefix, 'search-hint', region.getByRole('searchbox', { name: 'Search projects' }), 'placeholder')
	await form(prefix, 'project-field', region.getByRole('combobox', { name: 'Project', exact: true }))
	await focus(page, prefix, 'day-keyboard', dateButton)
	await save(page, prefix, 'date-focus')
}

const searchFields = {
	notes: {
		path: () => '/notes',
		names: ['Search notes', '搜索笔记'],
		scopes: ['Search titles and text', '搜索标题和正文'],
		short: ['Search notes', '搜索笔记'],
	},
	compass: {
		path: ({ entry }) => '/compass/spaces/' + entry.space_id,
		names: ['Search writings', '搜索星图'],
		scopes: ['Title or content', '搜索文字和标题'],
		short: ['Find text', '搜索星图'],
	},
	history: {
		path: ({ project }) => '/projects/history?year=2039&month=10&day=' + date + '&project=' + project.id,
		names: ['Search projects', '搜索项目'],
	},
}
async function checkSearchLayout(page, data, prefix, open, name, language) {
	const search = searchFields[name]
	const locale = language === 'en' ? 0 : 1
	await open(search.path(data))
	const input = page.getByRole('searchbox', { name: search.names[locale], exact: true })
	await expect(input).toHaveValue('')
	await input.locator('..').screenshot({ path: join(output, prefix + '-search.png'), animations: 'disabled' })
	const measured = await input.evaluate((node) => {
		const style = getComputedStyle(node, '::placeholder')
		const control = getComputedStyle(node)
		const canvas = document.createElement('canvas').getContext('2d')
		canvas.font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(' ')
		const padding = parseFloat(control.paddingInlineStart) + parseFloat(control.paddingInlineEnd)
		const textWidth = canvas.measureText(node.placeholder).width
		return { prompt: node.placeholder, textWidth, available: node.clientWidth - padding }
	})
	const scope = search.scopes?.[locale]
	const hasScope = !scope || measured.prompt === scope || (await input.getAttribute('title')) === scope
	if (scope && measured.prompt !== scope && hasScope) await expect(input).toHaveAccessibleDescription(scope)
	const hasPrompt = [scope ?? search.names[locale], search.short?.[locale]].includes(measured.prompt)
	// Reserve space for the browser's search decoration inside the anonymous control.
	const spare = measured.available - measured.textWidth
	const compact = prefix.startsWith('320-') || prefix.startsWith('390-')
	const fullOnDesktop = compact || !scope || measured.prompt === scope
	record(
		prefix,
		'search-fit',
		'layout',
		undefined,
		undefined,
		{ ...measured, spare, hasPrompt, hasScope, fullOnDesktop },
		spare >= 12 && hasPrompt && hasScope && fullOnDesktop ? 'pass' : 'fail',
	)
}

const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const views = { notes, compass, calendar, history }
async function runTheme(data, theme, language) {
	await apiRequest(
		'/user/settings/general',
		'PATCH',
		{
			language,
			timezone: 'Asia/Shanghai',
			week_start: 1,
			frontend_settings: { color_schema: theme === 'stars' ? 'starlight' : theme },
		},
		200,
		data.token,
	)
	for (const width of selectedWidth
		? [Number(selectedWidth)]
		: searchLayout
			? [320, 390, 1366]
			: [320, 1366]) {
		const context = await browser.newContext({
			viewport: { width, height: width < 600 ? 768 : 850 },
			hasTouch: width < 600,
			isMobile: width < 600 && engine !== 'firefox',
			timezoneId: 'Asia/Shanghai',
			locale: language === 'en' ? 'en-US' : 'zh-CN',
			reducedMotion: 'reduce',
			forcedColors: 'none',
			colorScheme: 'light',
			serviceWorkers: 'block',
		})
		const errors = []
		const requestFailures = []
		const writes = []
		await context.route('**/*', (route) => {
			const url = new URL(route.request().url())
			if (url.origin === origin || url.protocol === 'data:' || url.protocol === 'blob:')
				return route.continue()
			errors.push('off-origin HTTP')
			return route.abort()
		})
		await apiRequest('/login', 'POST', data.credentials, 200, undefined, context)
		async function newPage() {
			const page = await context.newPage()
			page.on('pageerror', (error) => errors.push(errorCategory(error)))
			page.on('requestfailed', (request) => {
				const reason = request.failure()?.errorText ?? ''
				requestFailures.push({
					request: requestCategory(request.url()),
					type: request.resourceType(),
					outcome: /cancel|abort/i.test(reason) ? 'canceled' : 'failed',
				})
			})
			page.on('request', (request) => {
				if (
					/^\/api\/v2\/(notes|compass|tasks|projects)(?:\/|$)/.test(new URL(request.url()).pathname) &&
					!['GET', 'HEAD'].includes(request.method())
				)
					writes.push(request.method())
			})
			return page
		}
		const shared = isolatedPages ? undefined : await newPage()
		for (const name of selectedView ? [selectedView] : Object.keys(searchLayout ? searchFields : views)) {
			const page = shared ?? (await newPage())
			const open = async (url) => {
				await page.goto(origin + url)
				await expect(page.locator('html')).toHaveAttribute('data-tone', theme)
				await expect(page.locator('html')).toHaveAttribute('lang', language)
				await page.evaluate(() => document.fonts.ready)
				assert.equal(await page.evaluate(() => innerWidth), width)
			}
			const prefix = searchLayout ? [width, theme, language, name].join('-') : [width, theme, name].join('-')
			const before = errors.length
			const failuresBefore = requestFailures.length
			try {
				if (searchLayout) await checkSearchLayout(page, data, prefix, open, name, language)
				else await views[name](page, data, prefix, open)
				scenarios.push({
					name: prefix,
					complete: true,
					errors: errors.slice(before),
					requestFailures: requestFailures.slice(failuresBefore),
				})
			} catch (error) {
				scenarios.push({
					name: prefix,
					complete: false,
					error: error.message.split('\n').slice(0, 5).filter(Boolean).join(' '),
					errors: errors.slice(before),
					requestFailures: requestFailures.slice(failuresBefore),
				})
				await save(page, prefix, 'incomplete').catch(() => {})
			} finally {
				if (!shared) await page.close()
			}
		}
		assert.deepEqual(writes, [], 'inspection must not write business records')
		await context.close()
	}
}
try {
	const data = await fixture()
	const themes = selectedTheme ? [selectedTheme] : searchLayout ? ['light'] : ['light', 'dark', 'stars']
	for (const theme of themes) {
		for (const language of searchLayout ? ['en', 'zh-CN'] : ['en']) await runTheme(data, theme, language)
	}
} finally {
	await browser.close()
	await writeFile(join(output, 'verification.json'), JSON.stringify({ engine, scenarios, rows }, null, 2))
	console.log(
		JSON.stringify({
			engine,
			scenarios,
			results: rows.reduce((acc, row) => {
				acc[row.status] = (acc[row.status] ?? 0) + 1
				return acc
			}, {}),
		}),
	)
}
assert.ok(
	scenarios.every((scenario) => scenario.complete && scenario.errors.length === 0) &&
		rows.every((row) => row.status !== 'fail'),
	'contrast or browser checks failed; see verification.json',
)
