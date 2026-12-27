/** Real isolated projects and memberships. No external API or user records. */
import { chromium, expect as baseExpect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync } from 'node:fs'
import assert from 'node:assert/strict'
const { LAB_ORIGIN: base } = process.env
assert.ok(process.env.DATABASE_URL?.endsWith('/candidate') && /^http:\/\/127\.0\.0\.1:\d+$/.test(base))
const expect = baseExpect.configure({ timeout: 9500 })
const login = {
	username: 'profile' + randomBytes(5).toString('hex'),
	password: randomBytes(20).toString('hex'),
}
const out = process.env.SEARCH_EVIDENCE ?? mkdtempSync('/tmp/astering-search-')
mkdirSync(out, { recursive: true })
execFileSync('python3', ['-B', '../tools/rewrite/settings/fixture.py'], { input: JSON.stringify(login) })
let token
async function api(url, body) {
	const res = await fetch(base + '/api/v2' + url, {
		method: body ? 'POST' : 'GET',
		redirect: 'error',
		headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
		body: body ? JSON.stringify(body) : undefined,
	})
	assert.ok(res.ok, url + ' ' + res.status)
	return res.json()
}
token = (await api('/login', login)).token
const project = await api('/projects', {
	title: '夜间观测',
	identifier: 'N' + randomBytes(4).toString('hex').toUpperCase(),
})
const path = '/projects/' + project.id
const spot = await api(path + '/tasks', {
	title: '特别记录 · 校准计算',
	description: '<p>合成脉冲星周期</p>',
})
for (let i = 1; i <= 16; i++) await api(path + '/tasks', { title: '观测样本 ' + i })
await api('/teams', { name: '夜明组' })
const label = await api('/labels', { title: '现场记录' })
await api('/tasks/' + spot.id + '/labels', { label_id: label.id })
const browser = await chromium.launch()
const failures = []
let storageState
async function run(width, height) {
	if (width === 320 && storageState) {
		for (const origin of storageState.origins)
			origin.localStorage = origin.localStorage.filter((item) => !item.name.startsWith('tcymc-guides:v1:'))
	}
	const ctx = await browser.newContext({
		locale: 'zh-CN',
		viewport: { width, height },
		storageState,
		isMobile: width < 600,
		hasTouch: width < 600,
	})
	const p = await ctx.newPage()
	p.setDefaultTimeout(9500)
	p.on('pageerror', (err) => failures.push(err.name))
	let creating = 0,
		unexpected = 0
	p.on('request', (req) => {
		const url = new URL(req.url())
		if (url.origin !== base && !['data:', 'blob:'].includes(url.protocol)) failures.push('external')
		if (req.method() === 'POST' && url.pathname.endsWith('/tasks')) creating++
		if (
			['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method()) &&
			!/(?:login|refresh|tasks|ai\/settings\/catalog)$/.test(url.pathname)
		)
			unexpected++
	})
	const home = p.locator('.desk')
	const btn = (scope, name) => scope.getByRole('button', { name, exact: true })
	const modal = p.locator('dialog[open]').last()
	const query = p.getByRole('combobox', { name: '搜索与快速操作' })
	const results = p.getByRole('listbox')
	const entry = results.getByRole('option')
	const shot = async (label) => {
		await p.screenshot({ path: out + '/search-' + width + '-' + label + '.png', animations: 'disabled' })
		const dateFits = await p.evaluate(() => {
			const date = document.querySelector('.desk .today')
			const toolbar = document.querySelector('.desk .cap')
			return (
				!date ||
				!toolbar ||
				innerWidth > 600 ||
				(date.scrollWidth <= date.clientWidth + 1 &&
					date.getBoundingClientRect().right <= toolbar.getBoundingClientRect().left)
			)
		})
		assert.ok(dateFits, width + ' date and controls collision at ' + label)
		const fit = await p.evaluate(
			() =>
				document.documentElement.scrollWidth <= innerWidth + 1 &&
				[...document.querySelectorAll('dialog[open],.mast,.release')].every(
					(e) => e.scrollWidth <= e.clientWidth + 2,
				),
		)
		assert.ok(fit, width + ' overflow at ' + label)
		console.log(width, label)
	}
	let stage = 'home'
	try {
		await p.goto(base + '/')
		if (!storageState) {
			await p.locator('input[autocomplete=username]').fill(login.username)
			await p.locator('#password').fill(login.password)
			await p.locator('button[type=submit]').click()
			await home.waitFor()
		}
		await home.waitFor()
		if (width === 1366 || width === 320) await expect(home.locator('.learn')).toBeVisible()
		await shot('home')
		stage = 'search'
		if (width === 1366) await p.keyboard.press('Control+k')
		else {
			if (await btn(p, '打开导航').isVisible()) await btn(p, '打开导航').click()
			await p.locator('[data-global-search]:visible').first().click()
		}
		await expect(query).toBeFocused()
		if (width === 1366) {
			await query.fill(project.identifier + '-1')
			await expect(results).toContainText('特别记录')
			const request = p.waitForRequest(
				(r) =>
					r.url().includes('/api/v2/projects/' + project.id + '/tasks?') &&
					new URL(r.url()).searchParams.get('q') === '校准',
			)
			await query.fill('校准 +夜间观测 *现场记录')
			const terms = new URL((await request).url()).searchParams
			assert.deepEqual(terms.getAll('sort_by'), ['done', 'relevance'])
			assert.equal(terms.get('filter'), 'labels in ' + label.id)
			await expect(results).toContainText('特别记录')
			await query.fill('观测样本 +不存在的项目 *现场记录')
			await expect(modal).toContainText('未找到唯一项目')
			await expect(entry).toHaveCount(0)
			await query.fill('观测样本 +夜间观测 *不存在的标签')
			await expect(modal).toContainText('个明确的标签名')
			await expect(entry).toHaveCount(0)
			await query.fill('合成脉冲星周期')
			await expect(results).toContainText('特别记录')
			await query.fill('观测样本')
			await p.waitForResponse((response) => response.url().includes('/api/v2/tasks?'))
			await query.fill('特别记录')
			await expect(results).toContainText('特别记录')
			await expect(results).not.toContainText('观测样本')
		}
		await query.fill('观测样本')
		await expect(entry).toHaveCount(14)
		await shot('tasks')
		await query.press('ArrowDown')
		await expect(entry.nth(1)).toHaveAttribute('aria-selected', 'true')
		await btn(modal, '下一页').click()
		await expect(entry).toHaveCount(2)
		await btn(modal, '上一页').click()
		await expect(entry).toHaveCount(14)
		if (width === 1366 || width === 320) {
			await query.fill('夜明')
			await expect(results).toContainText('夜明组')
			await query.fill('现场')
			await expect(results).toContainText('现场记录')
		}
		await query.fill('@夜明')
		await expect(results).toContainText('夜明组')
		await query.fill('+夜间')
		await expect(results).toContainText('夜间观测')
		await query.fill('*现场')
		await expect(results).toContainText('现场记录')
		await entry.first().click()
		await expect(results).toContainText('特别记录')
		await shot('label')
		await btn(modal, '全部').click()
		await query.fill('#' + spot.id)
		await expect(results).toContainText('特别记录')
		await query.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true })
		await expect(query).toBeVisible()
		await query.press('Enter')
		await expect(modal.locator('.navigation')).toBeVisible()
		await p.keyboard.press('Escape')
		await expect(p.locator('dialog[open]')).toHaveCount(0)
		if (width === 1366 || width === 320) {
			stage = 'task'
			await p.evaluate(() => document.activeElement?.blur())
			await p.keyboard.press('Control+k')
			await expect(query).toBeFocused()
			await btn(modal, '新建任务').click()
			const field = modal.locator('textarea')
			const title = '夜班汇总 ' + width
			await field.fill(title)
			await btn(modal, '预览任务').click()
			const save = modal.locator('button').filter({ hasText: '确认添加' })
			await expect(save).toBeEnabled()
			await shot('review')
			assert.equal(creating, 0)
			await save.click()
			await expect(modal.locator('.navigation')).toBeVisible()
			await expect(modal).toContainText(title)
			assert.equal(creating, 1)
			await p.keyboard.press('Escape')
			await expect(p.locator('dialog[open]')).toHaveCount(0)
		}
		stage = 'guided'
		await p.goto(base + '/')
		await home.waitFor()
		if (await home.locator('.learn').isVisible()) await home.locator('.learn').click()
		else {
			await p.evaluate(() => document.activeElement?.blur())
			await p.keyboard.press('?')
		}
		const guide = p.getByRole('dialog', { name: '使用指南' })
		const before = unexpected
		await expect(guide).toBeVisible()
		await shot('guide')
		const topics = width === 1366 || width === 320 ? [9, 7, 6] : [9]
		for (const [id, n] of topics.entries()) {
			await guide.locator('.topic').nth(id).click()
			for (let i = 0; i < n; i++) {
				stage = 'guide ' + id + ' step ' + i
				await expect(guide.locator('progress')).toHaveAttribute('value', String(i + 1))
				await expect(guide.locator('.spot')).toBeVisible()
				if (i === 1 || i === n - 1) await shot('guide-' + id + '-' + i)
				await btn(guide, i === n - 1 ? '完成' : '下一步').click()
			}
			await expect(guide.locator('.topic').nth(id)).toContainText('重播')
		}
		assert.equal(unexpected, before)
		await p.keyboard.press('Escape')
		await expect(p.locator('dialog[open]')).toHaveCount(0)
		await p.goto(base + '/')
		await home.waitFor()
		await expect(home.locator('.learn')).toHaveCount(0)
		await p.evaluate(() => document.activeElement?.blur())
		await p.keyboard.press('?')
		await expect(guide.locator('.topic').first()).toContainText('重播')
		await p.keyboard.press('Escape')
		assert.deepEqual(failures, [])
		storageState = await ctx.storageState()
	} catch (e) {
		console.log('failed stage', stage, failures)
		await p.screenshot({ path: out + '/failed-' + width + '.png' })
		throw e
	} finally {
		await ctx.close()
	}
}
try {
	for (const dims of [
		[1366, 720],
		[320, 640],
		[390, 844],
		[768, 915],
		[900, 845],
		[2048, 1070],
	])
		await run(...dims)
} finally {
	await browser.close()
}
