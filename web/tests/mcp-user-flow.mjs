import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { chromium, expect, firefox, webkit } from '@playwright/test'

const {
	base,
	password,
	output,
	engine,
	width,
	suite,
	task,
	inaccessible,
	provider,
	identity,
	language,
	chats,
	modelMode,
	prompts,
} = JSON.parse(readFileSync(0, 'utf-8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:[0-9]+$/)
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const errors = []

async function newContext(hasTouch = false) {
	const context = await browser.newContext({ viewport: { width, height: 800 }, hasTouch, serviceWorkers: 'block' })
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
	return context
}

async function open(context, path, user) {
	const page = await context.newPage()
	page.setDefaultTimeout(13_000)
	page.on('pageerror', (err) => errors.push(err.name))
	await page.goto(base + path, { waitUntil: 'domcontentloaded' })
	if (user) {
		await page.locator('input[autocomplete=username]').fill(user)
		await page.locator('#password').fill(password)
		await page.locator('button[type=submit]').click()
		await page.locator('input[autocomplete=username]').waitFor({ state: 'hidden' })
	}
	return page
}

async function geometry(page, elements) {
	await page.evaluate(() => document.fonts.ready)
	assert.deepEqual(
		await page.evaluate(
			(selectors) =>
				selectors.filter((selector) => {
					const node = document.querySelector(selector)
					return node && node.scrollWidth - node.clientWidth > 2
				}),
			elements,
		),
		[],
	)
}

const button = (where, name) => where.getByRole('button', { name, exact: true })

async function inbound() {
	const path = '/user/settings/mcp'
	const endpoint = `${base}/api/v2/mcp`
	const person = await open(await newContext(), path, 'mapper')
	const other = await open(await newContext(), path, 'reader')
	await expect(person.getByLabel('MCP endpoint')).toHaveValue(endpoint)
	await expect(other.getByLabel('MCP endpoint')).toHaveValue(endpoint)
	const guides = person.getByLabel('Client instructions')
	for (const name of ['codex', 'claude code', 'claude desktop', 'mistral', 'http', 'chatgpt']) {
		await guides.selectOption(name)
		await geometry(person, ['html', '.keys', '.guide'])
	}
	await guides.selectOption('codex')
	await expect(person.locator('.guide')).toContainText('--bearer-token-env-var ASTERING_MCP_TOKEN')
	await button(person, 'New MCP token').click()
	await person.getByLabel('Token title').fill('Browser MCP permission proof')
	const access = person.getByRole('checkbox', { name: 'mcp:access', exact: true })
	await expect(access).toBeChecked()
	await expect(access).toBeDisabled()
	await expect(person.getByRole('checkbox', { name: 'tasks:update', exact: true })).toBeChecked()
	await expect(person.getByRole('checkbox', { name: 'other:users', exact: true })).toBeChecked()
	await button(person, 'Connection only').click()
	await expect(person.locator('input[type=checkbox][aria-label]:checked')).toHaveCount(1)
	await person.getByLabel('Filter permissions').fill('tasks:read_one')
	await person.getByRole('checkbox', { name: 'tasks:read_one', exact: true }).check()
	await button(person, 'Review permissions').click()
	const dialog = person.locator('dialog[open]')
	await expect(dialog).toContainText('mcp:access')
	await expect(dialog).toContainText('tasks:read_one')
	await expect(dialog).not.toContainText('tasks:update')
	await geometry(person, ['html', 'dialog[open]'])
	const create = person.waitForResponse(
		(response) => response.url().endsWith('/api/v2/tokens') && response.request().method() === 'POST',
	)
	await button(dialog, 'Create token').click()
	const response = await create
	assert.equal(response.status(), 201)
	const issued = await response.json()
	assert.deepEqual(issued.permissions, { mcp: ['access'], tasks: ['read_one'] })
	await button(dialog, 'Reveal').click()
	const key = (await dialog.locator('code.secret').innerText()).trim()
	assert.ok(key.length > 12 && issued.token === key, 'one-time secret matches creation')
	assert.ok(!(await dialog.locator('.guide').innerText()).includes(key), 'examples do not embed the secret')
	await button(dialog, 'Close').click()
	await expect(dialog).toHaveCount(0)
	assert.ok(
		!(
			await person.evaluate(() =>
				JSON.stringify([localStorage, sessionStorage, history.state, document.body.innerText]),
			)
		).includes(key),
	)
	await expect(other.getByText('Browser MCP permission proof')).toHaveCount(0)
	await expect(button(other, `Revoke #${issued.id}`)).toHaveCount(0)

	async function rpc(method, params = {}, denied = false) {
		const result = await fetch(endpoint, {
			method: 'POST',
			redirect: 'error',
			headers: {
				Authorization: `Bearer ${key}`,
				'Content-Type': 'application/json',
				Accept: 'application/json, text/event-stream',
			},
			body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
		})
		if (denied) {
			assert.ok([401, 403].includes(result.status))
			await result.body?.cancel()
			return
		}
		assert.equal(result.status, 200)
		const payload = await result.text()
		assert.ok(!payload.includes(key))
		const data = result.headers.get('content-type').includes('text/event-stream')
			? payload
					.split('\n')
					.find((line) => line.startsWith('data:'))
					.slice(5)
			: payload
		return JSON.parse(data).result
	}
	const initialized = await rpc('initialize', {
		protocolVersion: '2025-06-18',
		capabilities: {},
		clientInfo: { name: 'lab', version: '1' },
	})
	assert.equal(initialized.serverInfo.name, 'Astering')
	assert.deepEqual(
		(await rpc('tools/list')).tools.map((tool) => tool.name),
		['tasks_read'],
	)
	const read = (id) => rpc('tools/call', { name: 'tasks_read', arguments: { task: id, fields: ['title'] } })
	assert.deepEqual((await read(task)).structuredContent, { title: 'Scoped tool task' })
	const foreign = await read(inaccessible)
	assert.ok(foreign.isError && !JSON.stringify(foreign).includes('Private fixture task'))
	assert.ok(
		(await rpc('tools/call', { name: 'tasks_update', arguments: { task, title: 'Must not write' } })).isError,
	)
	await person.reload({ waitUntil: 'domcontentloaded' })
	const revoke = button(person, `Revoke #${issued.id}`)
	await expect(revoke).toBeVisible()
	assert.ok(!(await person.locator('body').innerText()).includes(key))
	await revoke.click()
	await button(dialog, 'Confirm revocation').click()
	await expect(revoke).toHaveCount(0)
	await rpc('tools/list', {}, true)
	await person.screenshot({ path: `${output}/inbound-revoked-${width}.png`, animations: 'disabled' })
	console.log(
		'PASS real browser token issue and revoke, one-time secret, scoped MCP RPC, different-account denial',
		engine,
		width,
	)
}

async function external() {
	const path = '/user/settings/ai?tab=mcp'
	const context = await newContext()
	const person = await open(context, path, 'mapper')
	const second = await open(context, path)
	const other = await open(await newContext(), path, 'reader')
	const original = person.locator('article').filter({ hasText: 'Synthetic ledger' })
	await expect(other.getByText('No servers yet.', { exact: false })).toBeVisible()
	await button(original, 'Edit & test').click()
	const box = person.locator('dialog[open]')
	await expect(box.locator('[data-mcp-url]')).toHaveValue(provider)
	await expect(box.locator('[data-mcp-key]')).toHaveValue('')
	await box.locator('[data-mcp-name]').fill('Unfinished ledger')
	await box.locator('[data-mcp-test]').click()
	const evidence = box.locator('[data-mcp-evidence]')
	await expect(evidence).toContainText('Ledger · 2')
	await expect(evidence).toContainText('first · Read')
	await expect(evidence).toContainText('second · High risk')
	await expect(evidence).toContainText('[redacted]')
	await geometry(person, ['html', 'dialog[open]'])
	await person.screenshot({ path: `${output}/validated-mcp-${width}.png`, animations: 'disabled' })
	const reuses = second.locator('dialog[open]')
	await second.locator('[data-mcp-add]').click()
	await reuses.getByRole('combobox', { name: 'Tool policy' }).selectOption('wallos')
	await reuses.locator('[data-mcp-name]').fill('Wallos review cabinet')
	await expect(reuses.locator('[data-mcp-url]')).toHaveValue('https://wallos.tcymc.space/api/agent/mcp.php')
	await expect(reuses.locator('[data-mcp-test]')).toBeDisabled()
	await reuses.locator('[data-mcp-save]').click()
	await expect(reuses).toHaveCount(0)
	await expect(second.locator('article').filter({ hasText: 'Wallos' })).toContainText('Missing key')
	await expect(box.locator('[data-mcp-name]')).toHaveValue('Unfinished ledger')
	const rejected = person.waitForResponse(
		(response) =>
			response.url().endsWith('/api/v2/user/settings/tcy-ai/mcp') && response.request().method() === 'PUT',
	)
	await box.locator('[data-mcp-save]').click()
	assert.equal((await rejected).status(), 409)
	await expect(box.getByRole('alert')).toContainText('Server settings changed')
	const reload = button(box, 'Refresh server settings')
	if (suite === 'external-reproduce') {
		await expect(reload).toHaveCount(0)
		console.log('REPRODUCED saving Wallos in a second tab left open custom draft unable to refresh after 409')
	} else {
		await reload.click()
		await expect(box.locator('[data-mcp-name]')).toHaveValue('Unfinished ledger')
		await expect(box.locator('[data-mcp-reads]')).toHaveValue('first')
		await box.locator('[data-mcp-save]').click()
		await expect(box).toHaveCount(0)
		const revised = person.locator('article').filter({ hasText: 'Unfinished ledger' })
		await expect(revised).toBeVisible()
		await expect(person.locator('article').filter({ hasText: 'Wallos' })).toBeVisible()
		await second.reload({ waitUntil: 'domcontentloaded' })
		await button(revised, 'Edit & test').click()
		await box.locator('[data-mcp-name]').fill('Keep this losing draft')
		await button(second.locator('article').filter({ hasText: 'Unfinished ledger' }), 'Edit & test').click()
		await reuses.locator('[data-mcp-name]').fill('Ledger saved in second tab')
		await reuses.locator('[data-mcp-save]').click()
		await expect(reuses).toHaveCount(0)
		await box.locator('[data-mcp-save]').click()
		await expect(reload).toBeVisible()
		await reload.click()
		await expect(box.getByRole('alert')).toContainText('This server changed or was removed elsewhere')
		await expect(box.locator('[data-mcp-name]')).toHaveValue('Keep this losing draft')
		await expect(box.locator('[data-mcp-save]')).toBeDisabled()
		await expect(second.locator('article').filter({ hasText: 'Ledger saved in second tab' })).toBeVisible()
		console.log(
			'PASS real private TLS MCP catalog, redaction, independent Wallos template, draft recovery',
			engine,
			width,
		)
	}
}

async function serverDrafts() {
	const path = '/user/settings/ai?tab=mcp'
	const zh = language === 'zh-CN'
	const text = (chinese, english) => (zh ? chinese : english)
	const edit = text('配置与测试', 'Edit & test')
	const person = await open(await newContext(true), path, 'mapper')
	const second = await open(person.context(), path)
	const box = person.locator('dialog[open]')
	const original = person.locator('article').filter({ hasText: 'Synthetic ledger' })
	await button(original, edit).click()
	await box.locator('[data-mcp-name]').fill('Unfinished ledger on this page')
	await box.locator('[data-mcp-key]').fill('unused-synthetic-bearer')
	const keep = box.locator('[data-mcp-keep]')
	await keep.click()
	await expect(box.getByRole('status')).toContainText(
		text('服务密钥和含凭据或参数的地址不会暂存', 'Token and URLs containing credentials or parameters are left out'),
	)
	await button(box, text('继续当前编辑', 'Keep editing')).click()
	await expect(box.locator('[data-mcp-key]')).toHaveValue('unused-synthetic-bearer')
	await keep.click()
	await box.locator('[data-mcp-confirm-keep]').click()
	await expect(box).toHaveCount(0)
	const drafts = person.locator('[data-mcp-drafts]')
	await expect(drafts).toContainText('Unfinished ledger on this page')
	await expect(original).toBeVisible()
	const browserStorage = await person.evaluate(() => JSON.stringify([localStorage, sessionStorage, history.state]))
	assert.ok(!browserStorage.includes('unused-synthetic-bearer') && !browserStorage.includes('Unfinished ledger on this page'))

	await person.locator('[data-mcp-add]').click()
	await box.getByRole('combobox', { name: text('权限预设', 'Tool policy') }).selectOption('wallos')
	await box.locator('[data-mcp-name]').fill('Wallos on this page')
	await expect(box.locator('[data-mcp-test]')).toBeDisabled()
	await expect(box.getByText(text(/填写服务密钥后才能测试目录/, /Enter the service token to test tools/))).toBeVisible()
	await box.locator('[data-mcp-save]').click()
	await expect(box).toHaveCount(0)
	const wallos = person.locator('article').filter({ hasText: 'Wallos on this page' })
	await expect(wallos).toContainText(text('未填密钥', 'Missing key'))
	await expect(drafts).toContainText('Unfinished ledger on this page')
	await geometry(person, ['html', '[data-mcp-drafts]'])
	await person.screenshot({ path: `${output}/wallos-with-draft-${width}.png`, animations: 'disabled' })

	const resume = button(drafts, text('继续编辑', 'Resume draft'))
	await resume.click()
	await expect(box.locator('[data-mcp-name]')).toHaveValue('Unfinished ledger on this page')
	await expect(box.locator('[data-mcp-url]')).toHaveValue(provider)
	await expect(box.locator('[data-mcp-key]')).toHaveValue('')
	await expect(box.locator('[data-mcp-reads]')).toHaveValue('first')
	await box.locator('[data-mcp-test]').click()
	await expect(box.locator('[data-mcp-evidence]')).toContainText('Ledger · 2')
	await box.locator('[data-mcp-save]').click()
	await expect(box).toHaveCount(0)
	await expect(person.locator('article').filter({ hasText: 'Unfinished ledger on this page' })).toBeVisible()
	await expect(drafts).toHaveCount(0)
	const ledger = person.locator('article').filter({ hasText: 'Unfinished ledger on this page' })
	await button(ledger, edit).click()
	await box.locator('[data-mcp-name]').fill('Stale local edit')
	await keep.click()
	await box.locator('[data-mcp-confirm-keep]').click()
	await second.reload({ waitUntil: 'domcontentloaded' })
	await expect(second.locator('[data-mcp-drafts]')).toHaveCount(0)
	await button(second.locator('article').filter({ hasText: 'Unfinished ledger on this page' }), edit).click()
	await second.locator('[data-mcp-name]').fill('Ledger changed in the other tab')
	await second.locator('[data-mcp-save]').click()
	await expect(second.locator('dialog[open]')).toHaveCount(0)
	await button(person, text('重新读取', 'Reload')).click()
	const updated = person.locator('article').filter({ hasText: 'Ledger changed in the other tab' })
	await expect(updated).toBeVisible()
	await resume.click()
	await expect(box.locator('[data-mcp-name]')).toHaveValue('Stale local edit')
	await expect(box.getByRole('alert')).toContainText(
		text('这条连接已在别处修改或移除', 'This server changed or was removed elsewhere'),
	)
	await expect(box.locator('[data-mcp-save]')).toBeDisabled()
	await expect(box.locator('[data-mcp-test]')).toBeDisabled()
	await keep.click()
	await box.locator('[data-mcp-confirm-keep]').click()
	await button(drafts, text('放弃草稿', 'Discard draft')).click()
	await expect(drafts).toHaveCount(0)

	await person.locator('[data-mcp-add]').click()
	await box.locator('[data-mcp-name]').fill('Unsent private draft')
	await box.locator('[data-mcp-url]').fill('https://draft.example.invalid/mcp?synthetic=hidden')
	await keep.click()
	await box.locator('[data-mcp-confirm-keep]').click()
	await resume.click()
	await expect(box.locator('[data-mcp-url]')).toHaveValue('')
	await keep.click()
	await box.locator('[data-mcp-confirm-keep]').click()
	await expect(drafts).toContainText('Unsent private draft')
	await person.reload({ waitUntil: 'domcontentloaded' })
	await expect(wallos).toContainText(text('未填密钥', 'Missing key'))
	await expect(drafts).toHaveCount(0)

	await button(updated, edit).click()
	const target = new URL('/draft-target', provider).href
	await box.locator('[data-mcp-url]').fill(target)
	await box.locator('[data-mcp-key]').fill('unused-replacement-bearer')
	await keep.click()
	await box.locator('[data-mcp-confirm-keep]').click()
	await resume.click()
	await expect(box.locator('[data-mcp-url]')).toHaveValue(target)
	await expect(box.locator('[data-mcp-key]')).toHaveValue('')
	await expect(box.locator('[data-mcp-reads]')).toHaveValue('')
	await expect(box.locator('[data-mcp-test]')).toBeDisabled()
	const retargeting = person.waitForResponse(
		(response) => response.url().endsWith('/api/v2/user/settings/tcy-ai/mcp') && response.request().method() === 'PUT',
	)
	await box.locator('[data-mcp-save]').click()
	const retargeted = await retargeting
	assert.equal(retargeted.status(), 200)
	const { connections } = await retargeted.json()
	const row = connections.find(({ id }) => id === identity)
	assert.equal(row.url, target)
	assert.ok(!row.has_key && !row.enabled && !row.allow_write && !row.allow_delete)
	assert.deepEqual(row.read_tools ?? [], [])
	await expect(box).toHaveCount(0)
	await expect(wallos).toContainText(text('未填密钥', 'Missing key'))
	console.log(
		'PASS same-page MCP drafts, independent Wallos save, unchanged credential on original target and cleared access on new target',
		engine,
		width,
		language,
	)
}

async function destination() {
	const path = '/user/settings/ai?tab=mcp'
	const person = await open(await newContext(), path, 'mapper')
	const ledger = person.locator('article').filter({ hasText: 'Synthetic ledger' })
	const box = person.locator('dialog[open]')
	const url = box.locator('[data-mcp-url]')
	const key = box.locator('[data-mcp-key]')
	const names = box.locator('[data-mcp-reads]')
	const writes = box.getByRole('checkbox', { name: 'Allow writes', exact: true })
	const deletes = box.getByRole('checkbox', { name: 'Allow destructive and unknown operations', exact: true })
	const enabled = box.getByRole('checkbox', { name: 'Enable for conversation selection', exact: true })
	const transport = box.getByRole('combobox', { name: 'Transport' })
	const policy = box.getByRole('combobox', { name: 'Tool policy' })
	const edit = () => button(ledger, 'Edit & test').click()
	async function narrowed({ curated = false } = {}) {
		await expect(box.getByText(/^The destination or policy changed/)).toBeVisible()
		await expect(key).toBeEmpty()
		await expect(writes).not.toBeChecked()
		await expect(writes).toBeDisabled()
		await expect(deletes).toHaveCount(0)
		await expect(enabled).not.toBeChecked()
		await expect(enabled).toBeDisabled()
		if (curated) await expect(names).toHaveCount(0)
		else {
			await expect(names).toBeEmpty()
			await expect(names).toBeDisabled()
		}
	}
	async function save() {
		const written = person.waitForResponse(
			(res) => res.url().endsWith('/api/v2/user/settings/tcy-ai/mcp') && res.request().method() === 'PUT',
		)
		await box.locator('[data-mcp-save]').click()
		const response = await written
		assert.equal(response.status(), 200)
		const { connections } = await response.json()
		const [row] = connections
		assert.ok(row.id === identity && !Object.hasOwn(row, 'api_key'))
		await expect(box).toHaveCount(0)
		return row
	}
	function inactive(row, hasKey) {
		assert.equal(row.has_key ?? false, hasKey)
		assert.ok(!row.enabled && !row.allow_write && !row.allow_delete)
		assert.deepEqual(row.read_tools ?? [], [])
	}
	await edit()
	await expect(names).toHaveValue('first')
	await expect(writes).toBeChecked()
	await expect(deletes).toBeChecked()
	await expect(enabled).toBeChecked()
	await key.fill(crypto.randomUUID())
	await url.fill(new URL('/new-target', provider).href)
	await narrowed()
	person.once('dialog', (event) => void event.accept())
	await button(box, 'Close').click()
	await expect(box).toHaveCount(0)
	await edit()
	await expect(url).toHaveValue(provider)
	await expect(names).toHaveValue('first')
	await box.locator('[data-mcp-test]').click()
	const directory = box.locator('[data-mcp-evidence]')
	await expect(directory).toContainText('Ledger · 2')
	await directory
		.locator('summary')
		.filter({ hasText: /^first ·/ })
		.click()
	await directory
		.locator('summary')
		.filter({ hasText: /^second ·/ })
		.click()
	const first = directory.getByRole('checkbox', { name: 'Trust first as read-only', exact: true })
	const second = directory.getByRole('checkbox', { name: 'Trust second as read-only', exact: true })
	await expect(first).toBeChecked()
	await expect(second).not.toBeChecked()
	await first.uncheck()
	await second.check()
	await expect(names).toHaveValue('second')
	await key.fill(crypto.randomUUID())
	let row = await save()
	assert.ok(row.has_key && row.allow_write && row.allow_delete && row.enabled)
	assert.deepEqual(row.read_tools, ['second'])
	await edit()
	await expect(key).toBeEmpty()
	await transport.selectOption('sse')
	await narrowed()
	row = await save()
	assert.equal(row.transport, 'sse')
	inactive(row, false)
	await edit()
	await key.fill(crypto.randomUUID())
	await enabled.check()
	await names.fill('first')
	row = await save()
	assert.ok(row.enabled && row.has_key && !row.allow_write && !row.allow_delete)
	assert.deepEqual(row.read_tools, ['first'])
	await edit()
	await policy.selectOption('wallos')
	await narrowed({ curated: true })
	await expect(box.getByRole('link', { name: 'Manage service keys in Wallos' })).toHaveAttribute(
		'href',
		'https://wallos.tcymc.space/agent.php',
	)
	await key.fill(crypto.randomUUID())
	row = await save()
	assert.equal(row.preset, 'wallos')
	assert.equal(row.transport, 'streamable_http')
	inactive(row, true)
	await edit()
	await expect(key).toBeEmpty()
	await expect(names).toHaveCount(0)
	await expect(enabled).not.toBeChecked()
	await geometry(person, ['html', 'dialog[open]'])
	await person.screenshot({ path: `${output}/mcp-destination-${width}.png`, animations: 'disabled' })
	console.log(
		'PASS real MCP directory trust, same-target rotation and new-target disabled saves',
		engine,
		width,
	)
}

async function conversation() {
	const context = await newContext()
	const page = await open(context, `/ai?chat=${chats[0]}`, 'mapper')
	const settings = await open(context, '/user/settings/ai?tab=mcp')
	const composer = page.locator('.ar-composer textarea')
	const chooseProfile = button(page, 'Choose profile and model')
	const profile = page.getByRole('dialog', { name: 'Profile and model' })
	await chooseProfile.click()
	await profile.locator('[data-scenarios]').click()
	const scenario = page.locator('.ar-scenarios[open]')
	await expect(scenario.locator('[data-scenario]')).toBeVisible()
	await scenario.locator('[data-profile-name]').fill('Shared ledger review')
	await scenario.locator('[data-create]').click()
	await expect(scenario.getByRole('status')).toContainText('Saved.')
	const template = await scenario.locator('[data-scenario]').inputValue()
	assert.match(template, /^custom-/)
	await scenario.locator('[data-default]').click()
	await expect(scenario.getByRole('status')).toContainText('Default updated.')
	await scenario.locator('[data-apply]').click()
	await expect(scenario).toHaveCount(0)
	await expect(profile).toBeVisible()

	const remotePicker = profile.locator('[data-mcp-pick]')
	await remotePicker.click()
	const selected = profile.getByRole('checkbox', { name: 'Synthetic ledger · Read only' })
	await expect(selected).not.toBeChecked()
	await expect(profile.getByRole('checkbox', { name: 'Disabled Wallos · Disabled' })).toBeDisabled()
	await selected.check()
	const profileSelection = profile.locator('select').first()
	await profileSelection.selectOption('plan')
	await expect(selected).toBeChecked()
	await profileSelection.selectOption(template)
	await expect(selected).toBeChecked()
	await button(profile, 'Close').click()
	async function submitMessage(prompt) {
		const received = page.waitForResponse(
			(response) =>
				response.url().endsWith(`/api/v2/ai/conversations/${chats[0]}/messages`) &&
				response.request().method() === 'POST',
		)
		await composer.fill(prompt)
		await button(page, 'Send').click()
		return received
	}
	if (suite === 'revocation') {
		const pending = await submitMessage(prompts[0])
		assert.equal(pending.status(), 201)
		await expect(page.getByText('The isolated model received the ledger directory.')).toBeVisible()
		const card = settings.locator('article').filter({ hasText: 'Synthetic ledger' })
		await button(card, 'Edit & test').click()
		const edit = settings.locator('dialog[open]')
		const removal = settings.waitForResponse(
			(r) => r.url().endsWith('/api/v2/user/settings/tcy-ai/mcp') && r.request().method() === 'PUT',
		)
		await edit.locator('[data-mcp-reads]').fill('')
		await edit.locator('[data-mcp-save]').click()
		assert.equal((await removal).status(), 200)
		await expect(edit).toHaveCount(0)
		writeFileSync(modelMode, 'release-revocation')

		let turn
		const authorization = await pending.request().headerValue('authorization')
		assert.ok(authorization)
		await expect
			.poll(async () => {
				const record = await context.request.get(`${base}/api/v2/ai/conversations/${chats[0]}`, {
					headers: { authorization },
				})
				assert.equal(record.status(), 200)
				turn = (await record.json()).turns.at(-1)
				return turn?.status
			})
			.toBe('failed')
		assert.equal(turn.result.error_code, 'MCP_CONNECTION_CHANGED')
		assert.equal(turn.result.operations?.length ?? 0, 0)
		await expect(page.locator('.ar-viewport .ar-warning')).toContainText('MCP')
		await expect(page.locator('.ar-draft .ar-waiting button').filter({ hasText: 'Retry' })).toHaveCount(0)
		await chooseProfile.click()
		await profileSelection.selectOption('plan')
		await button(profile, 'Close').click()
		const stale = await submitMessage(prompts[1])
		assert.equal(stale.status(), 409)
		await expect(composer).toHaveValue(prompts[1])

		await chooseProfile.click()
		if ((await remotePicker.getAttribute('aria-expanded')) === 'false') await remotePicker.click()
		await expect(profile.locator('[data-changed-mcp]')).toBeVisible()
		const row = profile.getByRole('checkbox', { name: /Synthetic ledger/ })
		await row.uncheck()
		await row.check()
		await expect(profile.locator('[data-changed-mcp]')).toHaveCount(0)
		await profileSelection.selectOption(template)
		await button(profile, 'Close').click()
		const retried = await submitMessage(prompts[1])
		assert.equal(retried.status(), 201)
		assert.deepEqual(retried.request().postDataJSON().mcp_server_ids, [identity])
		await expect(page.getByText('The revoked ledger tool stayed locked.')).toBeVisible({ timeout: 25_000 })
		console.log(
			'PASS real in-flight MCP trust revocation and new turn denial after explicit reselection',
			engine,
			width,
		)
		return
	}
	const success = await submitMessage('Read the synthetic ledger.')
	assert.equal(success.status(), 201)
	assert.deepEqual(success.request().postDataJSON().mcp_server_ids, [identity])
	assert.deepEqual(
		JSON.parse(await success.request().headerValue('x-astering-mcp-revisions')).map(([id]) => id),
		[identity],
	)
	await expect(page.getByText('Read-only ledger confirmed.', { exact: true })).toBeVisible({
		timeout: 25_000,
	})
	const refusal = await submitMessage('Try the untrusted synthetic tool.')
	assert.equal(refusal.status(), 201)
	await expect(page.getByText('The untrusted tool stayed locked.', { exact: true })).toBeVisible({
		timeout: 25_000,
	})

	const other = await open(context, `/ai?chat=${chats[1]}`)
	await button(other, 'Choose profile and model').click()
	const otherDialog = other.getByRole('dialog', { name: 'Profile and model' })
	await expect(otherDialog.locator('select').first()).toHaveValue(template)
	await otherDialog.locator('[data-mcp-pick]').click()
	await expect(otherDialog.getByRole('checkbox', { name: 'Synthetic ledger · Read only' })).not.toBeChecked()
	await other.close()
	await button(settings.locator('article').filter({ hasText: 'Synthetic ledger' }), 'Edit & test').click()
	const edit = settings.locator('dialog[open]')
	await edit.locator('[data-mcp-name]').fill('Renamed ledger')
	await edit.locator('[data-mcp-save]').click()
	await expect(edit).toHaveCount(0)
	const stale = await submitMessage('Keep this draft after the tool changes.')
	assert.equal(stale.status(), 409)
	await expect(
		page.getByText('A selected MCP server changed. Nothing sent. Select the affected tools again.'),
	).toBeVisible()
	await expect(composer).toHaveValue('Keep this draft after the tool changes.')
	await chooseProfile.click()
	if ((await remotePicker.getAttribute('aria-expanded')) === 'false') await remotePicker.click()
	await expect(profile.locator('[data-changed-mcp]')).toBeVisible()
	await expect(profile.getByRole('checkbox', { name: 'Renamed ledger · Read only' })).toBeChecked()
	await geometry(page, ['html', 'dialog[open]'])
	await page.screenshot({ path: `${output}/mcp-stale-selection-${width}.png`, animations: 'disabled' })
	await button(profile, 'Close').click()
	const warning = page.waitForEvent('dialog')
	const reload = page.reload({ waitUntil: 'domcontentloaded' })
	const confirmation = await warning
	assert.equal(confirmation.type(), 'beforeunload')
	await confirmation.accept()
	await reload
	await expect(composer).toBeEmpty()
	await chooseProfile.click()
	await expect(profileSelection).toHaveValue(template)
	await remotePicker.click()
	await expect(profile.getByRole('checkbox', { name: 'Renamed ledger · Read only' })).not.toBeChecked()
	console.log(
		'PASS saved scenario, per-conversation server scope, real read-only tool and refused write, CAS blocked stale selection',
		engine,
		width,
	)
}

try {
	if (suite === 'inbound') await inbound()
	else if (suite === 'external' || suite === 'external-reproduce') await external()
	else if (suite === 'drafts') await serverDrafts()
	else if (suite === 'destination') await destination()
	else if (suite === 'conversation' || suite === 'revocation') await conversation()
	else throw new Error('Unknown suite')
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
