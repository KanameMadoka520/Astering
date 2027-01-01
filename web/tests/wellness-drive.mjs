import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, webkit, expect as baseExpect } from '@playwright/test'

const { site, password, proxy, widths, output, browser: engine } = JSON.parse(readFileSync(0, 'utf8'))
assert.match(site, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.ok(password && Number.isInteger(proxy))
const expect = baseExpect.configure({ timeout: 12_000 })
const button = (root, name) => root.getByRole('button', { name, exact: true })
const browser =
	engine === 'webkit'
		? await webkit.launch({
				executablePath: process.env.BROWSER_PATH,
				proxy: { server: 'http://127.0.0.1:' + proxy, bypass: '127.0.0.1' },
			})
		: await chromium.launch({
				args: [
					'--disable-background-networking',
					'--disable-component-update',
					'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
					'--proxy-server=http://127.0.0.1:' + proxy,
					'--proxy-bypass-list=127.0.0.1',
				],
			})

async function login(api, username) {
	const response = await api.post('/api/v2/login', { data: { username, password } })
	assert.equal(response.status(), 200)
	const { token } = await response.json()
	assert.ok(token)
	return async (path, method = 'GET', data, statuses = [200], headers = {}) => {
		const result = await api.fetch('/api/v2' + path, {
			method,
			data,
			headers: { Authorization: 'Bearer ' + token, ...headers },
			maxRedirects: 0,
		})
		assert.ok(statuses.includes(result.status()), method + ' ' + path + ' returned ' + result.status())
		return result
	}
}

async function photo(page, name, size, color) {
	const encoded = await page.evaluate(
		({ size, color }) => {
			const canvas = document.createElement('canvas')
			canvas.width = size
			canvas.height = size + 8
			const brush = canvas.getContext('2d')
			brush.fillStyle = color
			brush.fillRect(0, 0, canvas.width, canvas.height)
			return canvas.toDataURL('image/png').split(',')[1]
		},
		{ size, color },
	)
	return { name, mimeType: 'image/png', buffer: Buffer.from(encoded, 'base64') }
}

async function checkImage(img, size) {
	await img.scrollIntoViewIfNeeded()
	await expect(img).toBeVisible()
	await expect(img).toHaveJSProperty('complete', true)
	if (size) await expect(img).toHaveJSProperty('naturalWidth', size)
	else await expect.poll(() => img.evaluate((el) => el.naturalWidth)).toBeGreaterThan(0)
}

async function run(width) {
	const mobile = width < 600
	const lang = mobile ? 'zh-CN' : 'en'
	const copy = (zh, en) => (mobile ? zh : en)
	const username = 'atlas' + width
	const context = await browser.newContext({
		baseURL: site,
		viewport: { width, height: 844 },
		isMobile: mobile,
		hasTouch: mobile,
		locale: mobile ? 'zh-CN' : 'en-US',
		timezoneId: 'Asia/Shanghai',
		serviceWorkers: 'block',
	})
	let stage = 'login'
	let page
	try {
		const call = await login(context.request, username)
		await call(
			'/user/settings/general',
			'PATCH',
			{ language: lang, timezone: 'Asia/Shanghai' },
			[200, 204, 304],
			{
				'Content-Type': 'application/merge-patch+json',
			},
		)
		const { today } = await (await call('/wellness/settings')).json()
		assert.match(today, /^\d{4}-\d{2}-\d{2}$/)
		const day = new Date(Date.parse(today + 'T00:00:00Z') - 7 * 86400000).toISOString().slice(0, 10)
		const note = copy('测试午餐 · 蔬菜和豆腐', 'Test lunch · greens and tofu')

		page = await context.newPage()
		page.setDefaultTimeout(12_000)
		const issues = []
		page.on('pageerror', (error) => issues.push(error.name))
		page.on('request', (request) => {
			const url = new URL(request.url())
			if (['http:', 'https:'].includes(url.protocol) && url.origin !== site) issues.push('external request')
		})
		// context.request and the page share a cookie jar. Reuse the session
		// just established above, as a returning user opening this route would.
		await page.goto('/wellness')
		const dateInput = page.locator('.wj-date input')
		await expect(dateInput).toHaveValue(today)
		await page.evaluate(() => (window.mealDriveDocument = document))
		assert.equal(await page.evaluate(() => innerWidth), width)

		const action = (locator) => (mobile ? locator.tap() : locator.click())
		const editor = page.locator('#wj-editor')
		const input = editor.locator('input[type=file]')
		const journalEntry = page.locator('.wj-entry[data-kind=lunch]').filter({ hasText: note })
		const drive = page.locator('.browser.drive-ui')
		const rows = drive.locator('button.record[data-file]')
		const row = (id) => rows.and(page.locator('[data-file="' + id + '"]'))
		const inspector = page.getByRole('dialog', { name: copy('详情与使用位置', 'Details and references') })
		const movable = button(inspector, copy('移入回收站', 'Move to trash'))
		const closeDetail = () => action(button(inspector, copy('关闭', 'Close')))
		const unused = button(drive, copy('未引用', 'Unused'))
		const allFiles = button(drive, copy('全部文件', 'Files'))
		const trash = button(drive, copy('回收站', 'Trash'))
		const search = drive.getByRole('searchbox')
		const filePath = (id) => '/drive/files/' + id
		const usages = async (id) => (await (await call(filePath(id) + '/usages')).json()) ?? []
		const listed = async (query = '') => (await (await call('/drive/files' + query)).json()).files ?? []
		const readOriginal = async (id) => (await call(filePath(id) + '/download')).body()
		const empty = drive.getByRole('heading', { name: copy('还没有文件', 'No files yet') })
		async function save(method, path, count) {
			const saveButton = page.locator('button[type=submit][form=wj-editor]')
			await expect(saveButton).toBeEnabled()
			const [response] = await Promise.all([
				page.waitForResponse(
					(response) => response.request().method() === method && new URL(response.url()).pathname === path,
				),
				action(saveButton),
			])
			assert.equal(response.status(), method === 'POST' ? 201 : 200)
			const receipt = await response.json()
			const { items } = await (await call('/wellness/entries?scope=mine&day=' + day)).json()
			const entry = items.find((item) => item.id === receipt.id)
			assert.ok(entry)
			assert.equal(receipt.revision, entry.revision)
			assert.equal(entry.local_day, day)
			assert.equal(entry.photo_ids.length, count)
			assert.equal(new Set(entry.photo_ids).size, count)
			await expect(editor).toHaveCount(0)
			await expect(journalEntry.locator('.wj-photo')).toHaveCount(count)
			return entry
		}
		async function openDrive() {
			const nav = page.locator('a[href="/drive"]:visible').first()
			if (!(await nav.isVisible())) await action(button(page, copy('打开导航', 'Open navigation')))
			await action(nav)
			await expect(page).toHaveURL(site + '/drive')
			await expect(drive).toBeVisible()
		}
		async function screenshot(name) {
			assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
			await page.screenshot({ path: join(output, width + '-' + name + '.png'), animations: 'disabled' })
		}
		async function moveToTrash(id) {
			await action(row(id))
			await expect(inspector.getByText(copy('未发现引用。', 'No references found.'))).toBeVisible()
			await action(movable)
			await action(button(inspector, copy('确认移入回收站', 'Confirm move to trash')))
			await expect(inspector).not.toBeVisible()
			await expect(row(id)).toHaveCount(0)
		}

		stage = 'save two distinct photos seven days earlier'
		assert.deepEqual(await listed(), [])
		await dateInput.fill(day)
		await action(button(page, copy('记录午餐', 'Log Lunch')))
		await editor.locator('textarea').fill(note)
		await input.setInputFiles([
			await photo(page, 'greens.png', 64, '#268444'),
			await photo(page, 'tofu.png', 88, '#d4a84e'),
		])
		await expect(editor.locator('.wj-draft-preview')).toHaveCount(2)
		const created = await save('POST', '/api/v2/wellness/entries', 2)
		const entryPath = '/wellness/entries/' + created.id
		const journalLink = '/wellness?' + new URLSearchParams({ day, entry: String(created.id) })
		const journalBytes = async (photoId) =>
			(await call(entryPath + '/photo?' + new URLSearchParams({ photo_id: photoId }))).body()
		const before = await Promise.all(created.photo_ids.map(journalBytes))
		assert.notDeepEqual(before[0], before[1])

		stage = 'both files appear in personal Drive and can be previewed'
		await openDrive()
		await expect(rows).toHaveCount(2)
		stage = 'early encrypted chat images stay private and separate'
		await action(drive.locator('button.legacy-chat'))
		const early = page.getByRole('dialog', { name: copy('早期聊天图片', 'Earlier chat images') })
		await expect(early.locator('[data-legacy-photo]')).toHaveCount(1)
		await expect(early).not.toContainText('hidden-context.png')
		await action(early.getByRole('button', { name: /early-image\.png/ }))
		await checkImage(early.locator('.legacy-preview img'), 25)
		await expect(early.getByRole('link', { name: copy('打开原会话', 'Open original chat') })).toHaveAttribute(
			'href',
			'/ai?chat=018cf7ac-cee6-798d-9888-000000000000',
		)
		await screenshot('early-chat')
		const [download] = await Promise.all([
			page.waitForEvent('download'),
			action(button(early, copy('下载图片', 'Download image'))),
		])
		assert.equal(download.suggestedFilename(), 'early-image.png')
		assert.equal(await download.failure(), null)
		assert.ok(readFileSync(await download.path()).length > 32)
		await page.keyboard.press('Escape')
		await expect(early).toHaveCount(0)
		await expect(rows).toHaveCount(2)
		stage = 'both files appear in personal Drive and can be previewed'
		await action(button(drive, copy('列表视图', 'List view')))
		await expect(drive.locator('.results.rows').locator('button.record')).toHaveCount(2)
		await action(button(drive, copy('网格视图', 'Grid view')))
		const saved = await listed()
		assert.equal(saved.length, 2)
		const ids = []
		for (const file of saved) {
			assert.ok(Number.isSafeInteger(file.file_id) && file.file_id > 0)
			assert.equal(file.origin_kind, 'wellness')
			assert.ok(file.current_areas.includes('wellness'))
			assert.equal(file.in_use, true)
			const content = await readOriginal(file.file_id)
			const index = before.findIndex((bytes) => bytes.equals(content))
			assert.ok(index !== -1, 'Drive and journal must serve the same saved photo bytes')
			ids[index] = file.file_id
			const record = row(file.file_id)
			await expect(record.locator('.category')).toContainText(copy('休养生息', 'Wellness'))
			await record.scrollIntoViewIfNeeded()
			await checkImage(record.locator('img'))
			await action(record)
			await expect(inspector.locator('.origin')).toContainText(copy('休养生息', 'Wellness'))
			const locations = await usages(file.file_id)
			assert.equal(locations.length, 1)
			assert.equal(locations[0].kind, 'wellness')
			assert.equal(locations[0].url, journalLink)
			assert.ok(locations[0].title)
			await expect(inspector.locator('.where a')).toContainText(copy('餐食打卡', 'Meal entry'))
			await expect(inspector.locator('.where a')).toHaveAttribute('href', journalLink)
			await expect(
				inspector.getByText(copy('使用中，已保护原件', 'In use · original protected')),
			).toBeVisible()
			await expect(movable).toBeDisabled()
			await action(button(inspector, copy('查看原图', 'View original')))
			const preview = page.getByRole('dialog', { name: copy('查看原图', 'View original') })
			await checkImage(preview.locator('img'), [64, 88][index])
			await action(button(preview, copy('关闭原图', 'Close original')))
			await closeDetail()
		}
		assert.equal(new Set(ids).size, 2)
		await screenshot('drive-photos')

		stage = 'active references remain private and block trash'
		const foreign = await browser.newContext({ baseURL: site })
		try {
			const peer = await login(foreign.request, 'visitor')
			assert.deepEqual((await (await peer('/drive/files')).json()).files ?? [], [])
			await peer(filePath(ids[0]) + '/usages', 'GET', undefined, [403, 404])
			await peer(filePath(ids[0]) + '/download', 'GET', undefined, [403, 404])
			await peer(entryPath + '/photo?photo_id=' + created.photo_ids[0], 'GET', undefined, [403, 404])
		} finally {
			await foreign.close()
		}
		const first = saved.find((file) => file.file_id === ids[0])
		const denied = await call(filePath(ids[0]), 'PATCH', { action: 'trash', revision: first.revision }, [409])
		assert.equal((await denied.json()).detail, 'drive_in_use')
		await action(unused)
		await expect(empty).toBeVisible()
		assert.deepEqual(await listed('?orphan=true'), [])
		await action(allFiles)
		await expect(rows).toHaveCount(2)
		await search.fill(first.file.name)
		await expect.poll(() => new URL(page.url()).searchParams.get('search')).toBe(first.file.name)
		if (saved[1].file.name !== saved[0].file.name) await expect(rows).toHaveCount(1)
		await expect(row(ids[0])).toBeVisible()

		stage = 'follow the usage to the correct day and return via individual photo links'
		await action(row(ids[0]))
		const usageLink = inspector.locator('.where a')
		await expect(usageLink).toHaveAttribute('href', journalLink)
		if (mobile) await action(usageLink)
		else {
			await usageLink.focus()
			await usageLink.press('Enter')
		}
		await expect(page).toHaveURL(site + journalLink)
		await expect(dateInput).toHaveValue(day)
		await expect(journalEntry).toBeInViewport()
		await expect(journalEntry).toHaveAttribute('id', 'wellness-entry-' + created.id)
		await expect(journalEntry).toBeFocused()
		assert.equal(await page.evaluate(() => document === window.mealDriveDocument), true)
		await screenshot('journal-usage')
		await action(page.getByRole('link', { name: copy('网盘里的餐食照片', 'Meal photos in Drive') }))
		await expect(page).toHaveURL(site + '/drive?origin=wellness')
		await expect(rows).toHaveCount(2)
		await expect(drive.locator('button.legacy-chat')).toHaveCount(0)
		await expect(drive.locator('.origin-filter select')).toHaveValue('wellness')
		await action(row(ids[0]))
		await action(inspector.locator('.where a'))
		await expect(page).toHaveURL(site + journalLink)
		await expect(journalEntry).toBeInViewport()
		const driveLink = (n) =>
			journalEntry.getByRole('link', {
				name: copy('在网盘查看照片 ' + n, 'View photo ' + n + ' in Drive'),
				exact: true,
			})
		for (const [index, id] of ids.entries()) {
			await expect(driveLink(index + 1)).toHaveAttribute('href', '/drive?origin=wellness&file=' + id)
		}
		await action(driveLink(2))
		await expect(page).toHaveURL(site + '/drive?origin=wellness&file=' + ids[1])
		await expect(drive.locator('button.legacy-chat')).toHaveCount(0)
		await expect(rows).toHaveCount(1)
		await action(row(ids[1]))
		await expect(inspector.locator('.row-name')).toHaveText(
			saved.find((file) => file.file_id === ids[1]).file.name,
		)
		await action(inspector.locator('.where a'))
		await expect(page).toHaveURL(site + journalLink)
		assert.equal(await page.evaluate(() => document === window.mealDriveDocument), true)

		stage = 'replace only one photo and preserve the original in Drive'
		await action(button(journalEntry, copy('编辑打卡', 'Edit entry')))
		await action(button(editor, copy('移除照片 1', 'Remove photo 1')))
		await input.setInputFiles(await photo(page, 'replacement.png', 112, '#2763a5'))
		await expect(editor.locator('.wj-draft-preview')).toHaveCount(1)
		const changed = await save('PUT', '/api/v2' + entryPath, 2)
		assert.equal(changed.id, created.id)
		assert.equal(changed.photo_ids[0], created.photo_ids[1])
		assert.ok(!created.photo_ids.includes(changed.photo_ids[1]))
		await openDrive()
		await expect(rows).toHaveCount(3)
		const replacement = (await listed()).find((file) => !ids.includes(file.file_id))
		assert.ok(replacement)
		assert.equal(replacement.origin_kind, 'wellness')
		const replacementBytes = await journalBytes(changed.photo_ids[1])
		assert.deepEqual(await readOriginal(replacement.file_id), replacementBytes)
		assert.deepEqual(await readOriginal(ids[0]), before[0])
		assert.deepEqual(await usages(ids[0]), [])
		await action(unused)
		await expect(rows).toHaveCount(1)
		await expect(row(ids[0])).toBeVisible()
		await moveToTrash(ids[0])

		stage = 'deleting the journal entry releases its remaining photos'
		await action(allFiles)
		await action(row(ids[1]))
		await action(inspector.locator('.where a'))
		await expect(journalEntry).toBeInViewport()
		await action(button(journalEntry, copy('删除打卡', 'Delete entry')))
		const deleteEntry = page.getByRole('dialog', { name: copy('删除这次打卡？', 'Delete this entry?') })
		await expect(deleteEntry).toContainText(copy('照片仍保存在我的网盘', 'The photos stay in your Drive'))
		await action(button(deleteEntry, copy('确认删除', 'Delete permanently')))
		await expect(journalEntry).toHaveCount(0)
		await call(entryPath + '/photo?photo_id=' + changed.photo_ids[0], 'GET', undefined, [404])
		await openDrive()
		await action(unused)
		await expect(rows).toHaveCount(2)
		for (const [id, bytes] of [
			[ids[1], before[1]],
			[replacement.file_id, replacementBytes],
		]) {
			assert.deepEqual(await readOriginal(id), bytes)
			assert.deepEqual(await usages(id), [])
			await moveToTrash(id)
		}
		await expect(empty).toBeVisible()
		await action(trash)
		await expect(rows).toHaveCount(3)
		await page.reload()
		await expect(rows).toHaveCount(3)
		const trashIds = (await listed('?trash=true')).map((file) => file.file_id).sort((a, b) => a - b)
		assert.deepEqual(
			trashIds,
			[...ids, replacement.file_id].sort((a, b) => a - b),
		)
		await screenshot('released-in-trash')

		stage = 'permanently clean up the replaced photo'
		assert.deepEqual(await readOriginal(ids[0]), before[0])
		await action(row(ids[0]))
		await action(button(inspector, copy('永久删除', 'Delete permanently')))
		const confirm = button(inspector, copy('确认永久删除', 'Confirm permanent deletion'))
		await expect(confirm).toBeDisabled()
		await inspector.locator('.confirm input').fill(first.file.name)
		await action(confirm)
		await expect(inspector).not.toBeVisible()
		await expect(rows).toHaveCount(2)
		await call(filePath(ids[0]) + '/download', 'GET', undefined, [404])
		assert.deepEqual(issues, [])
		console.log('PASS', width, lang, 'meal photos, Drive previews, usage links, protection, trash and purge')
	} catch (error) {
		console.error('Wellness Drive check failed', width, stage, stage === 'login' ? error.name : error.message)
		if (page && stage !== 'login')
			await page.screenshot({ path: join(output, 'failure-' + width + '.png') }).catch(() => {})
		throw error
	} finally {
		await context.close()
	}
}

try {
	for (const width of widths) await run(width)
} finally {
	await browser.close()
}
