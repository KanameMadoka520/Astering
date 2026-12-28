import assert from 'node:assert/strict'

// Faults only affect one explicitly targeted read. No successful reply is synthesized.
export async function journey(ctx, { expect, verdict, task, base, password }) {
	const { context, p, cdp, errors, fault, root, cards, shot, width } = ctx
	const bar = root.locator('.results')
	const photo = cards.first()
	const dialog = p.locator('dialog[open]').last()
	const label = (zh, en) => root.getByLabel(width === 320 ? zh : en, { exact: true })
	const next = label('下一页', 'Next page')
	const page = label('页码', 'Page number')
	const back = label('上一页', 'Previous page')
	const active = async (node) => node.evaluate((el) => el === document.activeElement)
	const checkPage = async (n, count = 60) => {
		await expect(page).toHaveValue(String(n))
		await expect(cards).toHaveCount(count)
		await expect(photo).toBeEnabled()
		assert.equal(await bar.evaluate((node) => node.scrollTop), 0)
	}
	const render = () =>
		p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
	const waitPhotos = async () => {
		await p.waitForLoadState('networkidle')
		await render()
	}
	const list = '/api/v2/drive/files'
	let failedPreview = 0,
		failedPage = 0,
		previewRequests = 0,
		originals = 0
	let breakPage = false
	fault.intercept = async (url, route) => {
		if (url.pathname.endsWith('/download')) originals++
		const jpeg = url.pathname === list + '/6000/preview'
		if (jpeg) previewRequests++
		const failThumb = jpeg && failedPreview === 0
		const failPage = breakPage && url.pathname === list && url.searchParams.get('page') === '2'
		if (!failThumb && !failPage) return false
		if (failThumb) failedPreview++
		if (failPage) {
			failedPage++
			breakPage = false
		}
		await route.fulfill({ status: 503, contentType: 'application/json', body: '{}' })
		return true
	}
	try {
		console.log('RUN interaction', width)
		await p.goto(base + '/drive', { waitUntil: 'domcontentloaded' })
		await checkPage(1)
		await expect(photo).toHaveAttribute('data-file', '6000')
		await expect(p.locator('html')).toHaveAttribute('lang', width === 320 ? 'zh-CN' : 'en')
		if (width === 390) await expect(p.locator('html')).toHaveAttribute('data-tone', 'stars')
		await waitPhotos()
		const tapTargets = await root.locator('.tools input,.pagination button').evaluateAll((nodes) =>
			nodes.map((node) => {
				const r = node.getBoundingClientRect()
				return [r.width, r.height]
			}),
		)
		const fits = await root
			.locator('.choose-category bdi')
			.evaluate((node) => node.scrollWidth <= node.clientWidth)
		console.log('MOBILE CONTROLS', width, { tapTargets, fits })
		assert.equal(tapTargets.length, 3)
		verdict(
			tapTargets.every(([w, h]) => w >= 44 && h >= 44),
			'small mobile tap target',
		)
		verdict(fits, 'truncated default category label')
		assert.equal(failedPreview, 1)
		assert.equal(await photo.locator('img').count(), 0)
		const refresh = p.waitForResponse((r) => new URL(r.url()).pathname === list)
		await label('刷新', 'Refresh').tap()
		assert.equal((await refresh).status(), 200)
		await checkPage(1)
		await waitPhotos()
		const recovered = await photo.locator('img').count()
		console.log('THUMB', width, { previewRequests, recovered })
		verdict(recovered === 1 && previewRequests === 2, 'failed preview not restored on refresh')
		await shot('refreshed')
		const tapHold = async (x, y, move) => {
			const point = (type, dy = 0) =>
				cdp.send('Input.dispatchTouchEvent', {
					type,
					touchPoints: type === 'touchEnd' ? [] : [{ x, y: y + dy }],
				})
			await point('touchStart')
			if (move) await point('touchMove', -63)
			await p.waitForTimeout(540)
			await point('touchEnd')
			await render()
		}
		const area = await bar.boundingBox()
		await tapHold(area.x + 52, area.y + 140, true)
		assert.equal(await root.locator('.bulk').count(), 0)
		assert.ok((await bar.evaluate((e) => e.scrollTop)) > 0)
		await bar.evaluate((e) => (e.scrollTop = 0))
		await render()
		const touched = await bar.evaluate((e) => {
			const r = e.getBoundingClientRect()
			const x = r.left + 42,
				y = r.bottom - 25
			const button = document.elementFromPoint(x, y)?.closest('.record')
			return button && { x, y, id: button.dataset.file }
		})
		assert.ok(touched)
		await tapHold(touched.x, touched.y, false)
		const held = root.locator('[data-file="' + touched.id + '"]')
		await expect(held).toHaveAttribute('aria-pressed', 'true')
		await expect(root.locator('.count strong')).toContainText('1 / 60')
		const selectedArea = await held.evaluate((el) => {
			const r = el.getBoundingClientRect(),
				area = el.closest('.results').getBoundingClientRect()
			return {
				fraction: Math.max(0, Math.min(area.bottom, r.bottom) - Math.max(area.top, r.top)) / r.height,
				viewport: area.height,
				height: r.height,
			}
		})
		console.log('HELD', width, JSON.stringify(selectedArea))
		verdict(selectedArea.fraction > 0.99, 'held file covered by action bar')
		await shot('selected')
		const misfire = await p.locator('dialog.drive-ui[open]').count()
		verdict(misfire === 0, 'long touch opens batch dialog on release')
		if (misfire) await p.keyboard.press('Escape')
		await label('列表视图', 'List view').tap()
		await expect(held).toHaveAttribute('aria-pressed', 'true')
		await label('网格视图', 'Grid view').tap()
		await expect(held).toHaveAttribute('aria-pressed', 'true')
		await root.locator('.count button').tap()
		await expect(root.locator('.count strong')).toContainText('60 / 60')
		breakPage = true
		await next.tap()
		await expect(bar.getByRole('alert')).toBeVisible()
		assert.equal(failedPage, 1)
		assert.equal(await root.locator('.bulk,.record').count(), 0)
		await shot('offline')
		await bar.getByRole('button', { name: /重试|Retry/ }).tap()
		await checkPage(2)
		assert.equal(await root.locator('.record[aria-pressed]').count(), 0)
		await back.tap()
		await checkPage(1)
		assert.equal(await root.locator('.record[aria-pressed]').count(), 0)
		await next.focus()
		await p.keyboard.press('Enter')
		await checkPage(2)
		await next.focus()
		await p.keyboard.press('Enter')
		await checkPage(3)
		const pageFocused = await active(next)
		console.log('PAGER KEYBOARD', width, pageFocused)
		verdict(pageFocused, 'lost focus after keyboard pagination')
		await page.fill('101')
		await label('跳到指定页', 'Go to page').tap()
		await checkPage(101, 1)
		await expect(photo).toHaveAttribute('data-file', '1')
		await expect(next).toBeDisabled()
		await label('选择分类', 'Choose category').tap()
		await dialog.getByLabel(/查找分类|Find a category/).fill('06001')
		await dialog.getByText('Zone-06001', { exact: true }).tap()
		await expect(photo).toHaveAttribute('data-file', '6001')
		await expect(cards).toHaveCount(1)
		const search = label('搜索文件名', 'Search files')
		await search.fill('no-matching-file')
		await expect(bar.getByRole('button', { name: /清除筛选|Clear filters/ })).toBeVisible()
		await bar.getByRole('button', { name: /清除筛选|Clear filters/ }).tap()
		await checkPage(1)
		await root.locator('.manage').tap()
		await photo.tap()
		await expect(photo).toHaveAttribute('aria-pressed', 'true')
		await search.fill('skyline-05900')
		await expect(photo).toHaveAttribute('data-file', '5900')
		await expect(cards).toHaveCount(1)
		assert.equal(await root.locator('.bulk,.record[aria-pressed]').count(), 0)
		await search.fill('')
		await checkPage(1)
		await label('只看图片', 'Images only').tap()
		await expect(page).toHaveValue('1')
		await expect(root.locator('footer > .digits').first()).toContainText('5,456')
		await label('只看图片', 'Images only').tap()
		await checkPage(1)
		console.log('PASS page failure and retry, scope changes, filters, endpoint and 60 page selections')

		await photo.focus()
		await p.keyboard.press('Enter')
		await expect(dialog.locator('.where a')).toHaveAttribute('href', '/tasks/' + task)
		await expect(dialog.locator('.where')).toContainText('Skyline proof')
		assert.equal(originals, 0)
		await dialog.locator('.open').tap()
		const original = p.locator('dialog.original')
		await expect(original.locator('img')).toBeVisible()
		assert.equal(originals, 1)
		await p.keyboard.press('Escape')
		await expect(original).toHaveCount(0)
		await p.keyboard.press('Escape')
		await expect(p.locator('dialog.drive-ui[open]')).toHaveCount(0)
		await render()
		const restored = await active(photo)
		console.log('INSPECTOR KEYBOARD', width, restored)
		verdict(restored, 'lost focus after details closed')
		await root.locator('.manage').tap()
		await photo.tap()
		await cards.nth(1).tap()
		await root.locator('.commands .critical').tap()
		await expect(dialog.locator('[data-status="protected"]')).toHaveCount(1)
		await expect(dialog.locator('[data-status="ready"]')).toHaveCount(1)
		await expect(dialog.locator('button.danger')).toBeDisabled()
		await shot('references')
		await dialog.locator('footer .frame').tap()
		await expect(root.locator('.count strong')).toContainText('2 / 60')
		await root.locator('.disk-control').tap()
		await root.waitFor({ state: 'detached' })
		await p.waitForTimeout(380)
		assert.deepEqual(await p.evaluate(() => window.liveImages()), { count: 0, bytes: 0 })
		await p.goBack()
		await checkPage(1)
		assert.equal(await root.locator('.bulk,.record[aria-pressed]').count(), 0)
		await expect(photo.locator('img')).toBeVisible()
		await root.locator('.manage').tap()
		await photo.tap()
		await p.locator('.mast .identity').tap()
		await dialog.getByRole('button', { name: /^(退出登录|Sign out)$/ }).tap()
		const user = p.locator('input[autocomplete=username]')
		await expect(user).toBeVisible()
		assert.deepEqual(await p.evaluate(() => window.liveImages()), { count: 0, bytes: 0 })
		await user.fill('visitor')
		await p.locator('input[type=password]').first().fill(password)
		await p.locator('button.primary[type=submit]').tap()
		await expect(p.locator('.mast .identity')).toBeVisible()
		if (new URL(p.url()).pathname !== '/drive') {
			await p.getByRole('button', { name: /打开导航|Open navigation/ }).tap()
			await p.locator('dialog.side[open] a[href="/drive"]').tap()
		}
		await expect(photo).toHaveAttribute('data-file', '6100')
		await expect(cards).toHaveCount(60)
		await expect(photo.locator('img')).toBeVisible()
		assert.ok(
			await cards.evaluateAll((nodes) =>
				nodes.every((el) => Number(el.dataset.file) > 6020 && el.textContent.includes('guest-sheet')),
			),
		)
		assert.equal(await root.locator('.bulk,.record[aria-pressed]').count(), 0)
		assert.ok(!(await root.innerText()).includes('skyline-'))
		assert.ok(
			await p.evaluate(() =>
				[localStorage, sessionStorage].every((s) => !JSON.stringify(s).includes('skyline-')),
			),
		)
		await shot('visitor')
		assert.deepEqual(errors, [])
		console.log(
			'PASS',
			width,
			'touch, retry, references, no automatic trash, release, sign out and next account',
		)
	} finally {
		await context.close()
	}
}
