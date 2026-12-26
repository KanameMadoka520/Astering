/** Loopback candidate only. Do not retain tokens or take screenshots of secrets. */
import { chromium, expect as baseExpect } from '@playwright/test'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: base } = process.env
assert.ok(process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))
const expect = baseExpect.configure({ timeout: 15000 })
const out = process.env.TRANSFER_EVIDENCE ?? mkdtempSync('/tmp/astering-transfer-')
mkdirSync(out, { recursive: true })
const login = {
	username: 'profile' + randomBytes(5).toString('hex'),
	password: randomBytes(20).toString('hex'),
}
execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(login) })
const client = await fetch(base + '/api/v2/login', {
	method: 'POST',
	headers: { 'Content-Type': 'application/json' },
	body: JSON.stringify(login),
})
const { token } = await client.json()
assert.ok(token)
const get = async (path) => {
	const r = await fetch(base + '/api/v2' + path, {
		headers: { Authorization: 'Bearer ' + token },
		redirect: 'error',
	})
	if (!r.ok) return null
	return r.json()
}
import { readFileSync } from 'node:fs'
const contract = process.env.TRANSFER_CONTRACT === 'isolated'
const enabled = contract
	? ['csv', 'trello', 'todoist', 'microsoft-todo', 'planka', 'vikunja-file', 'wekan', 'ticktick']
	: ((await get('/info')).available_migrators ?? [])
const hasCsv = enabled.includes('csv')
const pick = (loc, name) => loc.getByRole('button', { name, exact: true })
const browser = await chromium.launch()
const errors = [],
	attempts = []
let storageState, archive
async function trial(width, height) {
	const full = width === 1366,
		small = width === 320
	const context = await browser.newContext({
		locale: 'zh-CN',
		viewport: { width, height },
		storageState,
		isMobile: width < 600,
		hasTouch: width < 600,
	})
	if (small)
		await context.addInitScript(() => {
			window.testDisk = { state: 'idle', size: 0 }
			window.showSaveFilePicker = async () => ({
				createWritable: async () => ({
					write: async (chunk) => {
						window.testDisk.size += chunk.byteLength
					},
					close: async () => {
						window.testDisk.state = 'saved'
					},
					abort: async () => {
						window.testDisk.state = 'aborted'
					},
				}),
			})
		})
	const p = await context.newPage()
	const popup = p.locator('dialog[open]').last()
	p.setDefaultTimeout(15000)
	let before,
		requests = 0,
		staleExport = false,
		invalidZip = false,
		unavailable = false,
		submitted = 0,
		staleJob = false,
		csvStatus
	const btn = (name) => pick(p, name)
	const password = p.locator('.integral input[type=password]')
	const status = p.locator('.integral')
	const block = []
	const done = new Set()
	const cols = ['title', 'description', 'project', 'priority', 'due_date', 'labels']
	const name = 'Telex-' + width + '-' + randomBytes(3).toString('hex')
	const csvText = name + ',音轨整理,Studio,3,2026-03-19,sound'
	const oauthTag = 'isolated-' + randomBytes(8).toString('hex')
	p.on('pageerror', (e) => errors.push(e.name))
	await p.route('**/*', async (r) => {
		const url = new URL(r.request().url())
		if (url.origin !== base) {
			attempts.push(url.protocol)
			return r.abort()
		}
		const path = url.pathname
		if (path === '/api/v2/info' && contract) {
			const response = await r.fetch()
			return r.fulfill({ response, json: { ...(await response.json()), available_migrators: enabled } })
		}
		if (path === '/api/v2/user/export/request') requests++
		if (path === '/api/v2/user/export' && staleExport) return r.fulfill({ json: before })
		if (path === '/api/v2/user/export/download' && invalidZip)
			return r.fulfill({
				body: full ? '<html>Gateway error</html>' : archive.subarray(0, archive.length - 2),
				contentType: full ? 'text/html' : 'application/zip',
			})
		if (path.startsWith('/api/v2/migration/') && !enabled.includes(path.split('/')[4])) {
			block.push(path)
			return r.abort()
		}
		if (path === '/api/v2/migration/csv/status' && unavailable)
			return r.fulfill({ status: 503, json: { message: 'unavailable' } })
		if (path === '/api/v2/migration/csv/status' && staleJob) return r.fulfill({ json: csvStatus })
		if (path === '/api/v2/migration/csv/migrate') submitted++
		if (contract && path.startsWith('/api/v2/migration/')) {
			const [, service, action] = path.split('/').slice(-3)
			if (action === 'status')
				return r.fulfill({
					json: done.has(service)
						? { id: 2, started_at: '2026-03-19T13:45:00Z', finished_at: '2026-03-19T13:46:00Z' }
						: {},
				})
			if (action === 'detect')
				return r.fulfill({
					json: {
						columns: cols,
						preview_rows: [csvText.split(',')],
						suggested_mapping: cols.map((attribute, column_index) => ({ attribute, column_index })),
					},
				})
			if (action === 'preview')
				return r.fulfill({
					json: {
						total_rows: 2,
						tasks: [
							{
								title: name,
								description: '音轨整理',
								project: 'Studio',
								priority: 3,
								due_date: '2026-03-19',
								labels: ['sound'],
							},
							{ title: 'Complete-1', description: 'Observation', project: 'Studio' },
						],
					},
				})
			if (action === 'auth') return r.fulfill({ json: { url: 'https://untrusted.invalid/authorize' } })
			if (action === 'migrate') {
				if (service === 'trello') {
					const body = r.request().postDataJSON()
					assert.ok(body.code === oauthTag && body.state === oauthTag)
				}
				done.add(service)
				return r.fulfill({ json: { message: 'queued' } })
			}
			return r.abort()
		}
		return r.continue()
	})
	async function capture(label) {
		await p.evaluate(() => document.fonts.ready)
		await p.waitForTimeout(140)
		assert.ok(await p.locator('input[type=password]').evaluateAll((nodes) => nodes.every((el) => !el.value)))
		await p.screenshot({ path: out + '/transfer-' + width + '-' + label + '.png' })
		const overflow = await p.evaluate(() =>
			[
				'html',
				'.integration',
				'.integral',
				'.integral section',
				'.integral article',
				'dialog[open]',
				'.columns',
			].filter((s) => [...document.querySelectorAll(s)].some((el) => el.scrollWidth > el.clientWidth + 1)),
		)
		assert.deepEqual(overflow, [])
		assert.deepEqual(block, [])
		assert.deepEqual(errors, [])
		assert.deepEqual(attempts, [])
		console.log(width, label)
	}
	async function exportZip() {
		const stream = p.locator('.integral input[type=checkbox]')
		if (await stream.count()) await stream.uncheck()
		await password.fill(login.password)
		const [download] = await Promise.all([p.waitForEvent('download'), btn('下载 ZIP').click()])
		const contents = readFileSync(await download.path())
		assert.ok(contents.length > 30 && contents[0] === 80 && contents[1] === 75)
		const zip = execFileSync(
			'python3',
			[
				'-B',
				'-c',
				'import zipfile,io,json,sys;f=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())); assert f.testzip() is None; print(json.dumps(json.loads(f.read("data.json"))))',
			],
			{ input: contents },
		)
		assert.ok(Array.isArray(JSON.parse(zip)))
		await expect(password).toHaveValue('')
		return contents
	}
	try {
		await p.goto(base + '/user/settings/data-export')
		if (!storageState) {
			await p.locator('input[autocomplete=username]:visible').fill(login.username)
			await p.locator('#password').fill(login.password)
			await p.locator('button[type=submit]').click()
			await p.locator('input[autocomplete=username]').waitFor({ state: 'hidden' })
			if (!p.url().includes('/user/settings/data-export')) await p.goto(base + '/user/settings/data-export')
		}
		await password.waitFor()
		if (full) {
			await capture('new')
			await expect(btn('申请导出')).toBeDisabled()
			await password.fill(login.password)
			await btn('申请导出').click()
			await expect(password).toHaveValue('')
			await expect(status).toContainText('新数据包已准备好')
			assert.equal(requests, 1)
		}
		await btn('下载 ZIP').waitFor()
		await capture('ready')
		if (full || small) {
			if (small) {
				await password.fill(login.password)
				await btn('下载 ZIP').click()
				await expect(status).toContainText('数据包已写入所选文件')
				assert.deepEqual(await p.evaluate(() => window.testDisk), {
					state: 'saved',
					size: (await get('/user/export')).size,
				})
				invalidZip = true
				await password.fill(login.password)
				await btn('下载 ZIP').click()
				await expect(status).toContainText('未能完整下载数据包')
				assert.equal(await p.evaluate(() => window.testDisk.state), 'aborted')
				invalidZip = false
				await capture('stream-failure')
			}
			archive = await exportZip()
			await capture('download')
			if (full) {
				before = await get('/user/export')
				assert.ok(before?.id)
				assert.equal(before.size, archive.length)
				staleExport = true
				await password.fill(login.password)
				await btn('重新申请导出').click()
				await btn('下载上一版 ZIP').waitFor()
				await expect(password).toHaveValue('')
				await capture('refreshing')
				staleExport = false
				await btn('刷新导出状态').click()
				await expect(status).toContainText('新数据包已准备好')
				assert.equal(requests, 2)
				assert.notEqual((await get('/user/export')).id, before.id)
				invalidZip = true
				await password.fill(login.password)
				await btn('下载 ZIP').click()
				await expect(status).toContainText('未能完整下载数据包')
				invalidZip = false
				await capture('truncated')
			}
		}
		await p.goto(base + '/user/export/download')
		await btn('下载 ZIP').waitFor()
		await expect(status.locator('h1')).toHaveText('下载数据包')
		await btn('导入数据').click()
		await btn('刷新来源').waitFor()
		await capture('sources')
		if (full || small) {
			await p.goto(base + '/migrate/unknown?code=example&state=unused#token=not-real')
			await expect(status).toContainText('本站未启用此来源')
			assert.equal(p.url(), base + '/migrate/unknown')
			await capture('unsupported')
			await btn('选择其他来源').click()
			await btn('刷新来源').waitFor()
		}
		if (hasCsv) {
			await p.locator('.source').filter({ hasText: '匹配列并预览任务' }).click()
			await btn('选择文件').waitFor()
			if (full) {
				unavailable = true
				await btn('刷新导入状态').click()
				await expect(status).toContainText('未能读取状态')
				unavailable = false
				await btn('刷新导入状态').click()
				await expect(status).toContainText('此账户还没有')
			}
			const csv =
				'title,description,project,priority,due_date,labels\n' +
				name +
				',音轨整理,Studio,3,2026-03-19,sound\nComplete-1,Observation,Studio,1,2026-03-21,sample\n'
			await p
				.locator('input[type=file]')
				.setInputFiles({ name: 'studio.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
			await btn('核对导入').waitFor()
			await expect(status.locator('article').first()).toContainText(name)
			await capture('preview')
			await p.locator('.columns select').last().selectOption('ignore')
			await expect(status).toContainText('设置已改变')
			await expect(btn('核对导入')).toHaveCount(0)
			await btn('重新预览').click()
			await btn('核对导入').click()
			await pick(popup, '返回核对').click()
			assert.equal(submitted, 0)
			await btn('核对导入').click()
			await capture('review')
			csvStatus = contract ? {} : await get('/migration/csv/status')
			staleJob = true
			await pick(popup, '开始导入').click()
			await expect(status).toContainText('已提交，服务器正在处理')
			await capture('processing')
			staleJob = false
			await expect(status).toContainText('导入已完成')
			assert.equal(submitted, 1)
			await capture('done')
			if (!contract) {
				const found = await get('/tasks?q=' + encodeURIComponent(name))
				assert.ok(found?.items?.some((row) => row.title === name))
			} else if (full || small) {
				await p.goto(base + '/migrate/trello?state=' + oauthTag + '#token=' + oauthTag)
				await btn('核对导入').waitFor()
				assert.equal(p.url(), base + '/migrate/trello')
				assert.ok(!(await p.content()).includes(oauthTag))
				assert.ok(!done.has('trello'))
				await capture('oauth-return')
				await btn('核对导入').click()
				await pick(popup, '开始导入').click()
				await expect(status).toContainText('导入已完成')
				assert.ok(done.has('trello'))
				await p.goto(base + '/migrate/todoist')
				await btn('前往授权').click()
				await expect(status).toContainText('无法打开授权页面')
				await capture('oauth-block')
				await p.goto(base + '/migrate/planka')
				await p.locator('.integral input[type=url]').fill('http://planka.example.test')
				await expect(btn('核对导入')).toBeDisabled()
				await capture('credentials')
				await p.locator('.integral input[type=url]').fill('https://planka.example.test/')
				await password.fill(oauthTag)
				await btn('核对导入').click()
				await pick(popup, '开始导入').click()
				await expect(status).toContainText('导入已完成')
				assert.ok(done.has('planka'))
				await p.goto(base + '/migrate/vikunja-file')
				await btn('选择文件').waitFor()
				await p
					.locator('input[type=file]')
					.setInputFiles({ name: 'raw.txt', mimeType: 'text/plain', buffer: Buffer.from('x') })
				await expect(status).toContainText('请检查文件扩展名')
				await p
					.locator('input[type=file]')
					.setInputFiles({ name: 'astering.zip', mimeType: 'application/zip', buffer: archive })
				await btn('核对导入').click()
				await capture('zip-check')
				await pick(popup, '开始导入').click()
				await expect(status).toContainText('导入已完成')
			}
		}
		storageState = await context.storageState()
	} catch (e) {
		if (await p.locator('input[type=password]').evaluateAll((nodes) => nodes.every((el) => !el.value)))
			await p.screenshot({ path: out + '/transfer-' + width + '-error.png' })
		console.log('failure', width, errors, attempts)
		throw e
	} finally {
		await context.close()
	}
}
try {
	for (const [w, h] of [
		[1366, 720],
		[320, 640],
		[390, 844],
		[768, 915],
		[900, 845],
		[2048, 1070],
	])
		if (!contract || w === 1366 || w === 320) await trial(w, h)
	console.log('Export passed, CSV enabled:', hasCsv, 'migration contract only:', contract)
} finally {
	await browser.close()
}
