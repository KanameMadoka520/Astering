import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'

const { site, password, today, width, preference, evidence, model_mode } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(site, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.ok(password && Number.isInteger(width) && width >= 320)
const browser = await chromium.launch({
	args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
})
const issues = []
let photoUploads = 0
let failNextPhotoUpload = false
let stage = 'start'
let current
const button = (root, name) => root.getByRole('button', { name, exact: true })
const tab = (page, name) => page.locator('.wj-tabs').getByText(name, { exact: true })
const check = expect.configure({ timeout: 8000 })

async function login(account) {
	const context = await browser.newContext({
		baseURL: site,
		viewport: { width, height: width < 500 ? 844 : 980 },
		isMobile: width < 500,
		hasTouch: width < 500,
		locale: 'zh-CN',
		timezoneId: 'Asia/Shanghai',
		serviceWorkers: 'block',
	})
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		if (url.protocol.startsWith('http') && url.origin !== site) {
			issues.push('external request')
			return route.abort()
		}
		if (url.pathname === '/api/v2/wellness/photo-uploads' && route.request().method() === 'POST') {
			photoUploads++
			if (failNextPhotoUpload) {
				failNextPhotoUpload = false
				return route.fulfill({
					status: 503,
					json: { message: 'Synthetic upload failure' },
					headers: { 'x-lab-expected-failure': 'photo-upload' },
				})
			}
		}
		return route.continue()
	})
	const page = await context.newPage()
	current = page
	page.setDefaultTimeout(7500)
	page.on('pageerror', (err) => issues.push(err.message.slice(0, 200)))
	page.on('response', (resp) => {
		const path = new URL(resp.url()).pathname
		if (
			path.startsWith('/api/v2/wellness') &&
			resp.status() >= 400 &&
			!resp.headers()['x-lab-expected-failure']
		)
			issues.push([path, resp.status()])
	})
	await page.goto('/wellness')
	await page.locator('input[autocomplete=username]').fill(account)
	await page.locator('#password').fill(password)
	await page.locator('button[type=submit]').click()
	await check(page.locator('.wj-meter.water')).toBeVisible()
	return page
}

async function shot(page, name) {
	await page.evaluate(() => document.fonts.ready)
	const metrics = await page.evaluate(() => {
		const bounds = [
			document.documentElement,
			...document.querySelectorAll(
				'.wj,.wj-page,.wj-card,.wj-meter,.wj-settings,.wj-record,dialog[open],.wj-form,.wellness-trends',
			),
		]
		return bounds
			.filter((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 3)
			.map((el) => [el.className, el.clientWidth, el.scrollWidth])
	})
	await page.screenshot({
		path: join(evidence, name + '.png'),
		animations: 'disabled',
	})
	assert.deepEqual(metrics, [], name + ' must fit viewport ' + JSON.stringify(metrics))
}
async function share(page, account) {
	await page.locator('.wj-search input').fill(account)
	await button(page, '查找').click()
	const dialog = page.getByRole('dialog', { name: '确认添加好友' })
	await check(dialog).toContainText('@' + account)
	const permit = dialog.locator('input[type=checkbox]')
	await check(permit).not.toBeChecked()
	await permit.check()
	await button(dialog, '确认分享').click()
	await check(dialog).not.toBeVisible()
	await check(page.locator('.wj-privacy')).toContainText('1 人')
}
try {
	stage = 'login and add water'
	const owner = await login('mapper')
	await check(owner.locator('.wj-entry')).toHaveCount(1)
	await check(owner.locator('.wj-meta')).toContainText('仅自己可见')
	await shot(owner, 'initial')
	await button(owner.locator('.wj-filters'), '餐食').click()
	await check(owner.locator('.wj-entry[data-kind=breakfast]')).toHaveCount(1)
	await button(owner, '记录 250 毫升饮水').click()
	await check(owner.locator('.water .wj-reading')).toContainText('250')
	await check(owner.locator('.wj-entry[data-kind=water]')).toHaveCount(1)
	await button(owner, '撤销这次饮水').click()
	await check(owner.locator('.water .wj-reading b')).toHaveText('0')
	await button(owner, '记录 500 毫升饮水').click()
	await check(owner.locator('.water .wj-reading b')).toHaveText('500')
	await button(owner, '自定').click()
	let form = owner.locator('#wj-editor')
	await form.locator('input[type=number]').fill('350')
	await button(owner, '保存打卡').click()
	await check(owner.locator('.water .wj-reading b')).toHaveText('850')
	console.log('PASS water, custom amount and undo')
	stage = 'personal preferences'
	await tab(owner, '设置').click()
	await owner.locator('.wj-settings input[type=number]').fill('1800')
	await owner.locator('.wj-options [value=custom]').check()
	await owner.locator('.wj-settings textarea').fill(preference)
	await button(owner, '保存个人偏好').click()
	await check(button(owner, '已保存')).toBeVisible()
	await owner.reload()
	await check(owner.locator('.wj-settings textarea')).toHaveValue(preference)
	await shot(owner, 'preferences')
	await share(owner, 'reader')
	await tab(owner, '日常').click()
	await check(owner.locator('.wj-meta')).toContainText('1 人')
	stage = 'log meal and analyze'
	await button(owner.locator('.wj-filters'), '饮水').click()
	await check(owner.locator('.wj-entry[data-kind=breakfast]')).toHaveCount(0)
	const plate = await owner.locator('.journal-plate').screenshot()
	await button(owner, '记录午餐').click()
	await form.locator('textarea').fill('一小碗米饭、香煎豆腐和时蔬')
	await form
		.locator('input[type=file]')
		.setInputFiles({ name: 'lunch.png', mimeType: 'image/png', buffer: plate })
	await check(owner.locator('.wj-editor-photo img')).toBeVisible()
	await shot(owner, 'editor')
	await button(owner, '保存打卡').click()
	const lunch = owner.locator('.wj-entry[data-kind=lunch]')
	// Photo fetching starts only when a record approaches the viewport.
	await lunch.scrollIntoViewIfNeeded()
	await check(lunch.locator('.wj-enlarge.loaded')).toBeVisible()
	await button(lunch, '阿罗娜分析').click()
	await check(lunch.locator('.wj-comment')).toContainText('lab-wellness-owner')
	await check(lunch.locator('.wj-comment')).toContainText('照片已发送')
	await check(owner.locator('.meals .wj-reading b')).toHaveText('790–940')
	await owner.reload()
	await lunch.scrollIntoViewIfNeeded()
	await check(lunch.locator('.wj-enlarge.loaded')).toBeVisible()
	await check(lunch.locator('.wj-comment')).toContainText('410–560')
	await shot(owner, 'journal')
	await lunch.locator('.wj-comment').scrollIntoViewIfNeeded()
	await shot(owner, 'analysis')
	await button(lunch, '放大餐食照片').click()
	await check(owner.locator('.wj-full-photo')).toBeVisible()
	await button(owner.getByRole('dialog'), '关闭').click()
	console.log('PASS save, photo, analysis, estimate and reload')
	stage = 'chart views'
	await tab(owner, '趋势').click()
	for (const [i, name] of ['近 7 天', '近 30 天', '月历', '过去一年'].entries()) {
		await owner.locator('.wellness-trends').getByText(name, { exact: true }).first().click()
		await shot(owner, 'trends-' + i)
		if (i === 0 || i === 3) {
			const prev = new Date(today + 'T00:00:00Z')
			prev.setUTCDate(prev.getUTCDate() - (i === 0 ? 7 : 365))
			await button(owner, '上一时段').click()
			await check(owner.locator('.wj-date input')).toHaveValue(prev.toISOString().slice(0, 10))
			await check(owner.locator('.wellness-trends')).toBeVisible()
			await button(owner, '下一时段').click()
			await check(owner.locator('.wj-date input')).toHaveValue(today)
		}
	}
	console.log('PASS all four chart views')
	stage = 'one-way visibility'
	const peer = await login('reader')
	await tab(peer, '朋友圈').click()
	await check(peer.locator('.wj-entry[data-kind=lunch]')).toHaveCount(0)
	await peer.locator('.wj-circle-filter select').selectOption({ index: 1 })
	await check(peer.locator('.wj-entry[data-kind=lunch]').first()).toBeVisible()
	await button(peer.locator('.wj-filters'), '饮水').click()
	const drinks = peer.locator('.wj-entry[data-kind=water]')
	await check(drinks).toHaveCount(20)
	await button(peer, '更多记录').click()
	await check(drinks).toHaveCount(40)
	await check(peer.locator('.wj-entry:not([data-kind=water])')).toHaveCount(0)
	console.log('PASS category filters run before pagination')
	await tab(peer, '设置').click()
	await share(peer, 'mapper')
	await tab(peer, '朋友圈').click()
	const otherLunch = peer.locator('.wj-entry[data-kind=lunch]').first()
	await check(otherLunch).toContainText('香煎豆腐')
	await check(otherLunch.locator('.wj-actions')).toHaveCount(0)
	await check(otherLunch.locator('.wj-comment button')).toHaveCount(0)
	await shot(peer, 'circle')
	stage = 'initiator analysis and comment delete'
	await button(otherLunch, '阿罗娜分析').click()
	await check(otherLunch.locator('.wj-comment')).toHaveCount(2)
	await check(otherLunch.locator('.wj-comment').first()).toContainText('lab-wellness-reader')
	await check(otherLunch.locator('.wj-comment').first()).toContainText('文字分析')
	await button(otherLunch, '删除评论').click()
	await button(peer, '确认删除').click()
	await check(otherLunch.locator('.wj-comment')).toHaveCount(1)
	await button(otherLunch, '评论').click()
	await otherLunch.locator('textarea').fill('一起好好吃饭。')
	await button(otherLunch, '发送').click()
	await check(otherLunch).toContainText('一起好好吃饭。')
	stage = 'revoke and remove own comment'
	current = owner
	await tab(owner, '设置').click()
	await owner.locator('.wj-person').first().click()
	await button(owner, '取消对该用户的分享').click()
	await button(owner, '确认取消分享').click()
	await check(owner.locator('.wj-privacy')).toContainText('仅自己可见')
	current = peer
	await peer.reload()
	await check(peer.locator('.wj-entry[data-kind=water]')).toHaveCount(1)
	await check(peer.locator('.wj-entry[data-kind=lunch]')).toHaveCount(0)
	await tab(peer, '设置').click()
	await button(peer, '我的评论').click()
	await check(peer.locator('.wj-my-comment')).toContainText('内容不可见')
	await button(peer, '删除评论').click()
	await button(peer, '确认删除').click()
	await check(peer.locator('.wj-my-comment')).toHaveCount(0)
	console.log('PASS mutual grants, initiator-only deletion and revoked history')
	current = owner
	stage = 'edit and delete'
	await tab(owner, '日常').click()
	await button(lunch, '编辑打卡').click()
	await form.locator('textarea').fill('不同份量')
	await button(owner, '保存打卡').click()
	await check(lunch).toContainText('编辑前的记录')
	await check(owner.locator('.meals .wj-reading b')).toHaveText('380')
	await button(lunch, '删除打卡').click()
	await button(owner, '确认删除').click()
	await check(lunch).toHaveCount(0)
	console.log('PASS edit, stale analysis exclusion and deletion', width)

	stage = 'photo-only meal and unresolved estimate'
	writeFileSync(model_mode, 'hold')
	await button(owner, '记录午餐').click()
	await check(form.locator('textarea')).toHaveValue('')
	await form.locator('input[type=file]').setInputFiles({
		name: 'photo-only.png',
		mimeType: 'image/png',
		buffer: plate,
	})
	await check(form.locator('.wj-draft-preview')).toBeVisible()
	await button(owner, '保存打卡').click()
	const ask = button(lunch, '阿罗娜分析')
	await check(ask).toHaveAccessibleDescription(/同一模型可能再看一次，并产生额外费用/)
	const analysisRequests = []
	const recordAnalysis = (request) => {
		if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/analyze'))
			analysisRequests.push(request.postDataJSON())
	}
	owner.on('request', recordAnalysis)
	const following = owner.waitForResponse(
		(r) => new URL(r.url()).pathname.endsWith('/analyze') && r.status() === 202,
	)
	await ask.focus()
	await ask.press('Enter')
	const status = await (await following).json()
	assert.equal(status.phase, 'estimating')
	assert.equal(status.total, 1)
	const processing = lunch.getByRole('status').filter({ hasText: '正在估算热量' })
	await check(processing).toContainText(`${status.processed} / 1 张照片`)
	writeFileSync(model_mode, 'second-look-unknown')
	const comments = lunch.locator('.wj-comment')
	await check(comments).toHaveCount(1)
	owner.off('request', recordAnalysis)
	assert.ok(analysisRequests.length >= 2)
	assert.equal(analysisRequests[0].follow, true)
	for (const request of analysisRequests) assert.deepEqual(request, analysisRequests[0])
	await check(comments.locator('.wj-estimate')).toHaveText('未估算热量')
	await check(comments).toContainText('照片太模糊，暂时无法分辨食物。')
	await check(button(lunch, '重新分析')).toBeFocused()
	const calories = owner.locator('.meals .wj-reading b')
	await check(calories).toHaveText('380')
	await owner.reload()
	await check(comments.locator('.wj-estimate')).toHaveText('未估算热量')
	await check(button(lunch, '重新分析')).toBeVisible()

	stage = 're-analyze photo-only meal in English'
	await button(owner, '账户与显示').click()
	const account = owner.getByRole('dialog', {
		name: /账户与显示|Account and display/,
	})
	const [languageSaved] = await Promise.all([
		owner.waitForResponse(
			(r) =>
				r.request().method() === 'PATCH' &&
				new URL(r.url()).pathname === '/api/v2/user/settings/general' &&
				r.request().postDataJSON().language === 'en',
		),
		button(account, 'English').click(),
	])
	assert.ok([200, 204, 304].includes(languageSaved.status()))
	await button(account, 'Close').click()
	const again = button(lunch, 'Analyze again')
	await check(again).toHaveAccessibleDescription(
		/same model may review the photo once more, with a possible extra charge/,
	)
	await check(comments.locator('.wj-estimate')).toHaveText('No calorie estimate')
	writeFileSync(model_mode, 'second-look-estimate')
	await again.click()
	await check(comments).toHaveCount(2)
	await check(comments.first()).toContainText('Photo sent')
	await check(comments.first().locator('.wj-estimate')).toHaveText('Estimated 410–560 kcal')
	await check(comments.first()).toContainText('Assuming common portions')
	await check(calories).toHaveText('790–940')
	await owner.reload()
	await check(comments.first().locator('.wj-estimate')).toHaveText('Estimated 410–560 kcal')
	await check(comments.last().locator('.wj-estimate')).toHaveText('No calorie estimate')
	await check(owner.locator('.meals')).toContainText('Calories for 2 of 2 meals')

	stage = 'manual calories override a current estimate'
	await button(lunch, 'Edit entry').click()
	await form.locator('input[type=number]').fill('610')
	await button(owner, 'Save entry').click()
	await check(button(lunch, 'Analyze again')).toBeVisible()
	writeFileSync(model_mode, 'manual-browser')
	await button(lunch, 'Analyze again').click()
	await check(comments).toHaveCount(3)
	await check(comments.first().locator('.wj-estimate')).toHaveText('Estimated 410–560 kcal')
	await check(lunch.locator('.wj-kcal')).toHaveText('610 kcal')
	await check(calories).toHaveText('990')

	stage = 'select several photos and retry only a failed upload'
	await button(lunch, 'Edit entry').click()
	const before = photoUploads
	await form.locator('input[type=file]').setInputFiles([
		{ name: 'plate-left.png', mimeType: 'image/png', buffer: plate },
		{ name: 'plate-right.png', mimeType: 'image/png', buffer: plate },
	])
	await check(form.locator('.wj-draft-preview')).toHaveCount(2)
	await check(form.locator('.wj-photo-draft')).toHaveCount(3)
	await button(form, 'Move photo 3 earlier').click()
	await check(form.locator('.wj-photo-name')).toHaveText(['plate-right.png', 'plate-left.png'])
	await button(form, 'Move photo 2 later').click()
	await check(form.locator('.wj-photo-name')).toHaveText(['plate-left.png', 'plate-right.png'])
	await shot(owner, 'photo-editor')
	failNextPhotoUpload = true
	await button(owner, 'Save entry').click()
	await check(form).toContainText(
		'Some photos could not upload. Save again to retry or remove the failed photos.',
	)
	assert.equal(photoUploads, before + 2)
	await button(owner, 'Save entry').click()
	await check(lunch.locator('.wj-gallery')).toContainText('3 photos')
	await check(lunch.locator('.wj-photo')).toHaveCount(3)
	assert.equal(photoUploads, before + 3)
	await check(again).toHaveAccessibleDescription(/analyzed in batches and combined into one comment/)
	await owner.reload()
	await check(lunch.locator('.wj-photo')).toHaveCount(3)
	await check(calories).toHaveText('990')
	await lunch.locator('.wj-photo').nth(1).scrollIntoViewIfNeeded()
	await button(lunch, 'Enlarge meal photo 2').click()
	await check(owner.getByRole('dialog', { name: 'Meal photo 2' }).locator('.wj-full-photo')).toBeVisible()
	const secondUrl = await owner.locator('.wj-full-photo').getAttribute('src')
	await button(owner.getByRole('dialog'), 'Next').click()
	await check(owner.getByRole('dialog', { name: 'Meal photo 3' }).locator('.wj-full-photo')).toBeVisible()
	await check(button(owner.getByRole('dialog'), 'Next')).toBeDisabled()
	await shot(owner, 'photo-viewer')
	await owner.keyboard.press('ArrowLeft')
	await check(owner.locator('.wj-full-photo')).toHaveAttribute('src', secondUrl)
	await owner.locator('.wj-full-photo').evaluate((node) => {
		const at = (x) => new Touch({ identifier: 1, target: node, clientX: x, clientY: 100 })
		node.dispatchEvent(new TouchEvent('touchstart', { touches: [at(60)], bubbles: true }))
		node.dispatchEvent(new TouchEvent('touchend', { changedTouches: [at(240)], bubbles: true }))
	})
	await check(button(owner.getByRole('dialog', { name: 'Meal photo 1' }), 'Previous')).toBeDisabled()
	await button(owner.getByRole('dialog'), 'Next').click()
	await check(owner.locator('.wj-full-photo')).toHaveAttribute('src', secondUrl)
	await button(owner.getByRole('dialog', { name: 'Meal photo 2' }), 'Close').click()
	await shot(owner, 'photo-gallery')
	assert.deepEqual(issues, [])
	console.log('PASS photo-only reanalysis, language, manual override and ordered multi-photo retry', width)
} catch (err) {
	console.error(stage, err.message.slice(0, 1400), JSON.stringify(issues))
	if (current) await current.screenshot({ path: join(evidence, 'failure.png') }).catch(() => {})
	process.exitCode = 1
} finally {
	await browser.close()
}
