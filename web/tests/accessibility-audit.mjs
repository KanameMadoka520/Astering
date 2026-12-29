import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, expect as baseExpect } from '@playwright/test'
import { account, base, folder, request } from './notebook-fixture.mjs'

const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })
const expect = baseExpect.configure({ timeout: 8500 })
const roles = new Set([
	'button',
	'link',
	'checkbox',
	'combobox',
	'menuitem',
	'menuitemcheckbox',
	'menuitemradio',
	'radio',
	'searchbox',
	'slider',
	'spinbutton',
	'switch',
	'tab',
	'textbox',
	'treeitem',
])
const nearest = new Set([
	'dialog',
	'form',
	'listitem',
	'row',
	'group',
	'toolbar',
	'navigation',
	'main',
	'region',
])
const role = (node) => node.role?.value ?? ''
const name = (node) =>
	String(node.name?.value ?? '')
		.replace(/\s+/gu, ' ')
		.trim()
const description = (node) => String(node.description?.value ?? '').trim()
const prop = (node, key) => node.properties?.find(({ name }) => name === key)?.value.value
const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const language = (width) => (width === 320 ? 'zh-CN' : 'en')

async function seed(zh) {
	const person = await account(zh ? 'zh-CN' : 'en')
	const title = (en, cn) => (zh ? cn : en)
	const create = (path, data) => person.call(path, data, { status: 201 })
	const project = await create('/projects', { title: title('Audit project', '验收项目') })
	const task = await create(`/projects/${project.id}/tasks`, { title: title('Audit task', '验收任务') })
	const otherTask = await create(`/projects/${project.id}/tasks`, {
		title: title('Second task', '第二个任务'),
	})
	const note = await create('/notes', {
		title: title('Audit note', '验收笔记'),
		content: title('Synthetic article.', '合成正文。'),
	})
	const space = await create('/compass/spaces', { title: title('Audit space', '验收空间'), theme: 'aurora' })
	const entry = await create(`/compass/spaces/${space.id}/entries`, {
		kind: 'memory',
		theme: 'inherit',
		state: 'active',
		title: title('Audit entry', '验收条目'),
		content: '<p>Fixture.</p>',
	})
	const { token } = await request('/login', person.credentials)
	const files = []
	for (const value of ['one', 'two']) {
		const payload = new FormData()
		payload.append('file', new Blob([value], { type: 'text/plain' }), 'audit-resource.txt')
		const response = await fetch(base + '/api/v2/drive/files', {
			method: 'POST',
			headers: { authorization: 'Bearer ' + token },
			body: payload,
			redirect: 'error',
		})
		assert.equal(response.status, 200)
		files.push(await response.json())
	}
	const chat = await create('/ai/conversations', { title: title('Audit conversation', '验收对话') })
	return { person, project, task, otherTask, note, space, entry, files, chat }
}

async function axOrder(cdp) {
	const result = await cdp.send('Accessibility.getFullAXTree')
	const tree = new Map(result.nodes.map((node) => [node.nodeId, node]))
	const nodes = []
	function walk(node) {
		if (!node) return
		if (!node.ignored) nodes.push(node)
		for (const child of node.childIds ?? []) walk(tree.get(child))
	}
	for (const node of result.nodes) if (!node.parentId) walk(node)
	return { nodes, tree }
}

async function dataTree(cdp) {
	const { nodes, tree } = await axOrder(cdp)
	function semanticParent(node) {
		let ancestor = tree.get(node.parentId)
		while (ancestor && !nearest.has(role(ancestor))) ancestor = tree.get(ancestor.parentId)
		return ancestor ? [role(ancestor), name(ancestor)] : []
	}
	const signature = async (node) => {
		if (!node.backendDOMNodeId) return ''
		const { node: element } = await cdp.send('DOM.describeNode', { backendNodeId: node.backendDOMNodeId })
		const attrs = element.attributes ?? []
		const classIndex = attrs.indexOf('class')
		const classes = classIndex >= 0 ? attrs[classIndex + 1].split(' ').filter(Boolean).slice(0, 3) : []
		return [element.localName, ...classes].join('.')
	}
	const controls = nodes.filter(
		(node) => roles.has(role(node)) && (node.backendDOMNodeId || prop(node, 'focusable')),
	)
	const unnamed = []
	const duplicates = new Map()
	for (const node of controls) {
		const label = name(node)
		if (!label) {
			unnamed.push({ role: role(node), element: await signature(node), scope: semanticParent(node) })
			continue
		}
		const key = JSON.stringify([role(node), label, description(node), ...semanticParent(node)])
		const group = duplicates.get(key) ?? []
		group.push(node)
		duplicates.set(key, group)
	}
	const repeated = []
	for (const [key, controls] of duplicates) {
		if (controls.length < 2) continue
		repeated.push({
			identity: JSON.parse(key),
			count: controls.length,
			elements: [...new Set(await Promise.all(controls.slice(0, 12).map(signature)))],
		})
	}
	const headings = nodes
		.filter((node) => role(node) === 'heading')
		.map((node) => [prop(node, 'level'), Boolean(name(node))])
	return { controls: controls.length, unnamed, repeated, headings }
}

async function journey(width) {
	const zh = width === 320
	const fixture = await seed(zh)
	const context = await browser.newContext({
		viewport: { width, height: zh ? 740 : 900 },
		locale: language(width),
		reducedMotion: 'reduce',
		isMobile: zh,
		hasTouch: zh,
		serviceWorkers: 'block',
	})
	const problems = []
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		if (url.origin === base || ['data:', 'blob:'].includes(url.protocol)) return route.fallback()
		problems.push('external request')
		return route.abort()
	})
	context.on('weberror', (event) => problems.push(event.error().name))
	const page = await context.newPage()
	page.setDefaultTimeout(9500)
	const cdp = await context.newCDPSession(page)
	await cdp.send('Accessibility.enable')
	const reports = []
	const keyboard = []
	const privacy = []
	const strict = process.env.AX_STRICT === '1'
	let nativeTime = []
	let taskContext = []
	async function collect(surface) {
		const report = await dataTree(cdp)
		reports.push({ surface, ...report })
		console.log(
			width,
			surface,
			'controls',
			report.controls,
			'unnamed',
			report.unnamed.length,
			'repeated',
			report.repeated.length,
			'headings',
			report.headings.map(([level, named]) => (named ? level : '?')).join(','),
		)
	}
	async function visit(path, surface, content) {
		await page.goto(base + path)
		await expect(content).toBeVisible()
		await collect(surface)
	}
	async function modal(surface, opener, dialog, input) {
		await opener.focus()
		await opener.press('Enter')
		await expect(dialog).toBeVisible()
		const initial = input ? await input.evaluate((node) => document.activeElement === node) : undefined
		await collect(surface)
		await page.keyboard.press('Tab')
		const inside = await dialog.evaluate((node) => node.contains(document.activeElement))
		await page.keyboard.press('Escape')
		await expect(dialog).toBeHidden()
		const restored = await opener.evaluate((node) => document.activeElement === node)
		keyboard.push({ surface, inside, restored, initial })
	}
	async function workspaceTabs() {
		let first
		for (let tab = 1; tab <= 60; tab++) {
			await page.keyboard.press('Tab')
			const state = await page.evaluate(() => {
				const node = document.activeElement
				return {
					inMain: !!node?.closest('main'),
					skip: node?.getAttribute('href') === '#main-content',
					tag: node?.tagName,
				}
			})
			first ??= state.tag
			if (state.skip) {
				await page.screenshot({ path: join(folder, `${width}-skip-link.png`) })
				await page.keyboard.press('Enter')
				assert.equal(new URL(page.url()).hash, '')
			}
			if (state.skip || state.inMain) {
				if (state.skip) await page.screenshot({ path: join(folder, `${width}-main-focus.png`) })
				keyboard.push({
					surface: 'workspace',
					first,
					tab,
					skip: state.skip,
					main: await page.locator('main').evaluate((node) => node.contains(document.activeElement)),
				})
				return
			}
		}
		keyboard.push({ surface: 'workspace', first, tab: 60, main: false })
	}
	async function masked(surface) {
		const mask = button(page, zh ? '截图脱敏' : 'Mask for screenshot')
		if (!(await mask.isVisible())) await button(page, zh ? '显示设置' : 'Display settings').press('Enter')
		await mask.press('Enter')
		const exit = button(page, zh ? '退出脱敏' : 'Exit privacy mode')
		await expect(exit).toBeVisible()
		await expect(page).toHaveTitle('Astering')
		const subjects = [fixture.project.title, fixture.task.title, fixture.otherTask.title]
		const { nodes } = await axOrder(cdp)
		const exposedAX = nodes
			.filter((node) =>
				[name(node), description(node), String(node.value?.value ?? '')].some((value) =>
					subjects.some((subject) => value.includes(subject)),
				),
			)
			.map(role)
		const exposedAttrs = await page.evaluate((subjects) => {
			const attributes = ['aria-label', 'aria-description', 'title', 'alt']
			return [...document.querySelectorAll(attributes.map((key) => `[${key}]`).join(','))].flatMap((node) =>
				attributes.filter((key) => subjects.some((subject) => node.getAttribute(key)?.includes(subject))),
			)
		}, subjects)
		privacy.push({ surface, exposedAX, exposedAttrs, title: await page.title() })
		await collect(`${surface} masked`)
		await exit.press('Enter')
		await expect(exit).toBeHidden()
	}
	async function settingsTimes() {
		const { root } = await cdp.send('DOM.getDocument')
		const { nodeIds } = await cdp.send('DOM.querySelectorAll', {
			nodeId: root.nodeId,
			selector: 'input[type=time]',
		})
		for (const nodeId of nodeIds) {
			const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false })
			nativeTime.push(...nodes.map((node) => [role(node), name(node)]))
		}
	}
	const verifyText = (value) =>
		page.locator('main').getByText(value, { exact: true }).filter({ visible: true }).first()
	const projectHeading = page.getByRole('heading', { name: fixture.project.title, level: 1, exact: true })
	const project = (kind) =>
		`/projects/${fixture.project.id}/${fixture.project.views.find((view) => view.view_kind === kind).id}`
	try {
		const username = page.locator('input[autocomplete=username]')
		const password = page.locator('input[autocomplete=current-password]')
		await visit('/login', 'login', username)
		await username.fill(fixture.person.credentials.username)
		await page.keyboard.press('Tab')
		assert.equal(await password.evaluate((node) => document.activeElement === node), true)
		await password.fill(fixture.person.credentials.password)
		await page.keyboard.press('Enter')
		await expect(page.locator('.mast')).toBeVisible()
		await visit('/', 'workspace', page.locator('.desk'))
		await workspaceTabs()
		if (zh)
			await modal(
				'site navigation',
				page.locator('.mast [data-open-navigation]'),
				page.locator('#mobile-menu'),
			)
		await visit('/projects', 'projects', verifyText(fixture.project.title))
		await visit(project('list'), 'project list', verifyText(fixture.task.title))
		if (strict) await expect(projectHeading).toBeVisible()
		const { nodes } = await axOrder(cdp)
		const taskActions = zh ? ['标记完成', '收藏任务'] : ['Mark complete', 'Favorite task']
		taskContext = nodes
			.filter((node) => role(node) === 'button' && taskActions.includes(name(node)))
			.map((node) => [name(node), description(node)])
		await masked('project list')
		await visit(project('kanban'), 'kanban', verifyText(fixture.task.title))
		if (strict) await expect(projectHeading).toBeVisible()
		await masked('kanban')
		await visit(`/tasks/${fixture.task.id}`, 'task', page.locator('dialog.detail[open]'))
		const dateInput = page.getByLabel(zh ? '跳转日期' : 'Go to date', { exact: true })
		await visit('/calendar', 'calendar', dateInput)
		await dateInput.focus()
		assert.equal(await dateInput.evaluate((node) => document.activeElement === node), true)
		await visit(
			'/drive',
			'drive',
			page
				.locator('main')
				.getByRole('button', { name: /^audit-resource\.txt/ })
				.first(),
		)
		if (strict) {
			for (const file of fixture.files) {
				const label = `audit-resource.txt · ${zh ? '文件编号' : 'File number'} ${String(file.file_id).padStart(5, '0')}`
				const card = button(page, label)
				await expect(card).toBeVisible()
				await card.press('Enter')
				const dialog = page.locator('dialog[open]')
				await expect(dialog).toContainText('FILE / ' + String(file.file_id).padStart(6, '0'))
				await page.keyboard.press('Escape')
				await expect(dialog).toBeHidden()
				await expect(card).toBeFocused()
			}
		}
		await visit('/compass', 'compass', verifyText(fixture.space.title))
		await visit(`/compass/spaces/${fixture.space.id}`, 'compass space', verifyText(fixture.entry.title))
		await visit('/notes', 'notes', verifyText(fixture.note.title))
		const newNoteName = zh ? '新建笔记' : 'New note'
		const newNote = page.getByRole('dialog', { name: newNoteName })
		await modal(
			'new note',
			button(page, newNoteName),
			newNote,
			newNote.getByRole('textbox', { name: zh ? '标题' : 'Title' }),
		)
		if (!zh)
			await modal(
				'notebook cover',
				button(page, 'Write'),
				newNote,
				newNote.getByRole('textbox', { name: 'Title' }),
			)
		await visit(
			`/notes/${fixture.note.id}`,
			'note editor',
			page.getByRole('textbox', { name: zh ? '笔记正文' : 'Article', exact: true }),
		)
		const noteHeading = await page.getByRole('heading', { name: fixture.note.title, exact: true }).count()
		await visit('/ai', 'Arona', page.locator('.ar-page textarea').first())
		await visit(
			`/ai?chat=${fixture.chat.id}`,
			'Arona conversation',
			page.locator('.ar-title').getByText(fixture.chat.title, { exact: true }),
		)
		await visit('/user/settings/general', 'settings', page.locator('main input').first())
		await settingsTimes()
		const accountButton = button(page, zh ? '账户与显示' : 'Account and display')
		const accountDialog = page.getByRole('dialog', { name: zh ? '账户与显示' : 'Account and display' })
		await modal('account menu', accountButton, accountDialog)
		await accountButton.press('Enter')
		await button(accountDialog, zh ? '退出登录' : 'Sign out').press('Enter')
		await expect(username).toBeVisible()
		await collect('signed out')
		assert.deepEqual(problems, [])
		if (strict) {
			assert.deepEqual(
				reports.flatMap(({ unnamed }) => unnamed),
				[],
				'audited controls have a name',
			)
			assert.deepEqual(
				keyboard.find((item) => item.surface === 'workspace'),
				{
					surface: 'workspace',
					first: 'A',
					tab: 1,
					skip: true,
					main: true,
				},
			)
			assert.deepEqual(
				keyboard.find((item) => item.surface === 'new note'),
				{
					surface: 'new note',
					inside: true,
					restored: true,
					initial: true,
				},
			)
			if (!zh)
				assert.deepEqual(
					keyboard.find((item) => item.surface === 'notebook cover'),
					{
						surface: 'notebook cover',
						inside: true,
						restored: true,
						initial: true,
					},
				)
			assert.equal(noteHeading, 1, 'one visible note heading at the current width')
			assert.equal(reports.find(({ surface }) => surface === 'drive').repeated.length, 0)
			assert.equal(taskContext.length, 4, 'both actions on each of two task rows')
			for (const action of taskActions)
				assert.deepEqual(
					taskContext
						.filter(([name]) => name === action)
						.map(([, desc]) => desc)
						.sort(),
					[fixture.task.title, fixture.otherTask.title].sort(),
				)
			assert.ok(privacy.every(({ exposedAX, exposedAttrs }) => !exposedAX.length && !exposedAttrs.length))
		}
	} finally {
		await writeFile(
			join(folder, `${width}-summary.json`),
			JSON.stringify({ width, reports, keyboard, privacy, nativeTime, taskContext, problems }, null, 2),
		)
		await context.close()
	}
}

try {
	const widths = process.env.AX_WIDTH ? [Number(process.env.AX_WIDTH)] : [320, 1366]
	for (const width of widths) await journey(width)
} finally {
	await browser.close()
}
