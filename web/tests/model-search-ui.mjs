import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium, expect, firefox, webkit } from '@playwright/test'

const { base, password, output, engine, width, language } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:[0-9]+$/)
const zh = language === 'zh-CN'
const text = (chinese, english) => (zh ? chinese : english)
const errors = []
const probes = []
const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})
const context = await browser.newContext({
	viewport: { width, height: 800 },
	locale: language,
	hasTouch: width < 500,
	serviceWorkers: 'block',
})
await context.route('**/*', (route) => {
	const url = new URL(route.request().url())
	if (url.origin === base) {
		if (url.pathname === '/api/v2/ai/test') probes.push('probe')
		return route.continue()
	}
	errors.push('external browser request')
	return route.abort()
})
await context.routeWebSocket(
	(url) => url.host !== new URL(base).host,
	(socket) => {
		errors.push('external browser socket')
		void socket.close()
	},
)
const page = await context.newPage()
const editor = page.locator('dialog[open]')
const entry = page.locator('[data-arona-connection=search]')
const role = page.locator('[data-default-role=assistant]')
const protocol = editor.locator('[data-search-protocol]')
const model = editor.getByLabel(text('搜索模型', 'Search model'), { exact: true })
const searchBase = editor.getByLabel(text(/^搜索地址/, /^Search base URL/))
const endpoint = editor.locator('[data-search-endpoint]')
const result = editor.locator('[data-probe-result]')
const run = editor.locator('[data-probe-search]')
const saved = () => post('/api/v2/ai/settings')
const post = (path) =>
	page.waitForResponse((res) => res.url().endsWith(path) && res.request().method() === 'POST')
const stale = editor.getByText(
	text('配置已修改，请重新测试联网搜索。', 'The settings changed. Test web search again.'),
)
page.on('pageerror', (err) => errors.push(err.name))

try {
	await page.goto(base + '/user/settings/ai', { waitUntil: 'domcontentloaded' })
	await page.locator('input[autocomplete=username]').fill('mapper')
	await page.locator('#password').fill(password)
	await page.locator('button[type=submit]').click()
	await expect(role).toHaveValue('search')
	await entry.locator('[data-edit]').click()
	await editor.locator('[data-search-config]').click()
	const primary = await editor.locator('input[name=endpoint]').inputValue()
	const alternate = new URL('/v2', primary).toString()
	await protocol.selectOption('openai-responses')
	await searchBase.fill(alternate)
	await model.fill('arona-lab')
	await expect(endpoint).toHaveText(alternate + '/responses')
	assert.equal(probes.length, 0)
	await searchBase.fill('https://different.example.invalid/v2')
	await expect(endpoint).toHaveCount(0)
	await expect(run).toBeDisabled()
	await expect(
		editor.getByText(text(/^无法预览搜索地址/, /^Cannot preview the search endpoint/)),
	).toBeVisible()
	await searchBase.fill(alternate + '?fixture-value=should-never-be-shown')
	await expect(endpoint).toHaveCount(0)
	await expect(run).toBeDisabled()
	assert.equal(probes.length, 0)

	// A browser may preview a same-origin path that its server policy rejects for this private connection.
	await searchBase.fill(alternate)
	const refused = post('/api/v2/ai/test')
	await run.click()
	assert.equal((await refused).status(), 422)
	await expect(editor.getByRole('alert')).toBeVisible()
	await expect(model).toHaveValue('arona-lab')

	await searchBase.fill(primary)
	await protocol.selectOption('openai-chat')
	await expect(endpoint).toHaveText(primary + '/chat/completions')
	const searched = post('/api/v2/ai/test')
	await run.click()
	assert.equal((await searched).status(), 200)
	await expect(result).toContainText(text('已验证搜索调用', 'Search verified'))
	await editor
		.locator('summary')
		.filter({ hasText: text(/^参考资料/, /^Sources/) })
		.click()
	await expect(editor.getByRole('link', { name: 'First public survey', exact: true })).toHaveAttribute(
		'href',
		'https://arona-references.invalid/first',
	)
	await expect(editor.getByText('Unsafe fixture citation')).toHaveCount(0)
	await model.fill('saved-fixture-model')
	await expect(result).toHaveCount(0)
	await expect(stale).toBeVisible()
	await expect(editor.getByRole('link', { name: 'First public survey' })).toHaveCount(0)
	await model.fill('fixture-without-citations')
	const unverified = post('/api/v2/ai/test')
	await run.click()
	assert.equal((await unverified).status(), 200)
	await expect(result).toContainText(
		text('服务商未返回可验证的搜索记录。', 'The response did not confirm a search.'),
	)
	await expect(editor.locator('summary').filter({ hasText: text(/^参考资料/, /^Sources/) })).toHaveCount(0)
	await expect(stale).toHaveCount(0)
	await model.fill('saved-fixture-model')
	await expect(stale).toBeVisible()
	await editor
		.getByRole('checkbox', { name: text('使用非流式回复', 'Disable streaming'), exact: true })
		.check()
	const saving = saved()
	await editor.locator('[data-connection-save]').click()
	assert.equal((await saving).status(), 200)
	await expect(editor).toHaveCount(0)
	const persona = page.locator('select').filter({ has: page.locator('option[value=none]') })
	const changePersona = saved()
	await persona.selectOption('none')
	assert.equal((await changePersona).status(), 200)
	await page.reload({ waitUntil: 'domcontentloaded' })
	await expect(role).toHaveValue('search')
	await expect(persona).toHaveValue('none')
	await entry.locator('[data-edit]').click()
	await editor.locator('[data-search-config]').click()
	await expect(protocol).toHaveValue('openai-chat')
	await expect(searchBase).toHaveValue(primary)
	await expect(model).toHaveValue('saved-fixture-model')
	await expect(editor.locator('[name=api_key]')).toBeEmpty()
	await expect(
		editor.getByRole('checkbox', { name: text('使用非流式回复', 'Disable streaming'), exact: true }),
	).toBeChecked()
	await expect(stale).toHaveCount(0)
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await page.screenshot({ path: `${output}/search-settings-${width}.png`, animations: 'disabled' })
	await editor.getByRole('button', { name: text('关闭', 'Close'), exact: true }).click()
	await page.goto(base + '/ai', { waitUntil: 'domcontentloaded' })
	await expect(page.locator('.ar-bar .ar-identity')).toHaveText(text('阿罗娜', 'Arona'))
	await expect(
		page.getByRole('heading', { name: text('今天想从哪儿开始？', 'Where shall we start?') }),
	).toBeVisible()
	const sourceCode = page.getByRole('link', {
		name: text('Astering 开源仓库', 'Astering on GitHub'),
		exact: true,
	})
	await expect(sourceCode).toHaveAttribute('href', 'https://github.com/KanameMadoka520/Astering')
	await expect(sourceCode).toHaveAttribute('rel', 'noopener noreferrer')
	await page.getByRole('button', { name: text('选择模板和模型', 'Choose profile and model') }).click()
	const profile = page.locator('.ar-config[open]')
	await profile.locator('[data-scenarios]').click()
	const scenario = page.locator('.ar-scenarios[open]')
	await scenario.getByRole('button', { name: text('允许修改', 'Allow changes'), exact: true }).click()
	const deletion = scenario.getByRole('checkbox', { name: text('允许使用删除工具', 'Allow deletion tools') })
	await expect(deletion).toBeVisible()
	await scenario.getByRole('button', { name: text('只读与建议', 'Read only'), exact: true }).click()
	await expect(deletion).toHaveCount(0)
	await scenario.locator('[data-apply]').click()
	await expect(scenario).toHaveCount(0)
	await expect(profile).toBeVisible()
	await profile.getByRole('button', { name: text('关闭', 'Close'), exact: true }).click()
	await page.getByRole('button', { name: text(/^今天先做什么/, /^Plan today/) }).click()
	await expect(page.locator('.ar-composer textarea')).toHaveValue(
		text(/列出我还未完成的任务/, /List my unfinished tasks/),
	)
	assert.deepEqual(probes, ['probe', 'probe', 'probe'])
	assert.deepEqual(errors, [])
	console.log(
		'PASS search draft endpoint and same-origin constraint, true TLS probe, stale result cleared, saved model and persona',
		engine,
		width,
	)
} finally {
	await browser.close()
}
