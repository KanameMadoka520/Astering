import assert from 'node:assert/strict'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium, expect as playwrightExpect } from '@playwright/test'

const {
	base,
	user,
	project,
	view,
	source,
	destination,
	task,
	anchor,
	other,
	otherTask,
	evidence,
	width,
	height,
	static: chooseStatic,
	record,
	scenario,
} = JSON.parse(await readFile('/dev/stdin', 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d+$/)
assert.ok((width === 390 && height === 844) || (width === 320 && height === 640))
assert.ok(['baseline', 'fixed', 'delayed'].includes(scenario))
const delayed = scenario === 'delayed'
assert.ok(!delayed || (other?.id && otherTask?.id && other.id !== source.id && other.id !== destination.id))
const viewport = { width, height }
const api = '/api/v2'
const projectPath = `/projects/${project.id}`
const screen = base + projectPath + '/' + view.id
const boardPath = `${projectPath}/views/${view.id}/buckets`
const mutationPath = api + boardPath + '/' + destination.id + '/tasks'
const expect = playwrightExpect.configure({ timeout: 14_000 })
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })
const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))
const wait = (milliseconds) => (record ? pause(milliseconds) : Promise.resolve())
const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const timecode = (milliseconds) => new Date(milliseconds).toISOString().slice(11, 23)
const phases = []
const problems = []
let ctx,
	page,
	cdp,
	openReceiptGate,
	stage = 'preparing account',
	started,
	outcome

try {
	const preflight = await browser.newContext({ baseURL: base })
	const login = await preflight.request.post(api + '/login', {
		data: { username: user.username, password: user.password },
		maxRedirects: 0,
	})
	assert.equal(login.status(), 200)
	const headers = { Authorization: 'Bearer ' + (await login.json()).token }
	const storageState = await preflight.storageState()
	await preflight.close()
	ctx = await browser.newContext({
		baseURL: base,
		locale: 'zh-CN',
		timezoneId: 'Asia/Shanghai',
		viewport,
		deviceScaleFactor: 1,
		isMobile: true,
		hasTouch: true,
		storageState,
		reducedMotion: 'no-preference',
		...(record && { recordVideo: { dir: evidence, size: viewport } }),
	})
	started = performance.now()
	page = await ctx.newPage()
	page.on('pageerror', (error) => problems.push(error.name))
	page.on('request', (incoming) => {
		const url = new URL(incoming.url())
		if (url.origin !== base && !['data:', 'blob:'].includes(url.protocol)) problems.push('external request')
	})
	const requests = []
	const receipts = []
	let upstreamStatus, forwardingFailed
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname
		if (path.startsWith(api + boardPath) && request.method() !== 'GET')
			requests.push([request.method(), path])
	})
	page.on('response', (response) => {
		if (response.url() === base + mutationPath && response.request().method() === 'PUT')
			receipts.push(response.status())
	})
	if (delayed) {
		const gate = Promise.withResolvers()
		openReceiptGate = gate.resolve
		await page.route(base + mutationPath, async (route) => {
			if (route.request().method() !== 'PUT') return route.fallback()
			try {
				const response = await route.fetch({ maxRedirects: 0, timeout: 12_000 })
				upstreamStatus = response.status()
				await gate.promise
				await route.fulfill({ response })
			} catch {
				forwardingFailed = true
				await route.abort().catch(() => undefined)
			}
		})
	}
	const snap = async (label, text, hold = 1750) => {
		stage = label
		phases.push({ milliseconds: Math.round(performance.now() - started), text })
		await page.screenshot({ path: join(evidence, label + '.png') })
		await wait(hold)
	}
	const check = async (path) => {
		const response = await ctx.request.get(api + path, { headers, maxRedirects: 0 })
		assert.equal(response.status(), 200)
		return response.json()
	}
	const membership = async () => (await check(boardPath + '/tasks')).items
	const inLane = (items, id) => items.find((item) => item.id === id).tasks.map((item) => item.id)
	const assertPlacement = async (inDestination) => {
		const items = await membership()
		assert.equal(inLane(items, source.id).includes(task.id), !inDestination)
		assert.equal(inLane(items, destination.id).includes(task.id), inDestination)
		if (inDestination) assert.deepEqual(inLane(items, destination.id).slice(0, 2), [task.id, anchor.id])
	}
	const root = page.locator('[data-board]')
	const track = page.locator('[data-track]')
	const lane = (id) => track.locator(`[data-lane="${id}"]`)
	const station = (id) => page.locator(`[data-station="${id}"]`)
	const card = (id) => lane(id).locator(`[data-open="${task.id}"]`)
	const cardGeometry = () =>
		track.evaluate(
			(node, { task, destination }) => {
				const view = node.getBoundingClientRect()
				const clip = node.querySelector(`[data-viewport="${destination}"]`)?.getBoundingClientRect() ?? view
				const target = node
					.querySelector(`[data-lane="${destination}"] [data-card="${task}"]`)
					?.getBoundingClientRect()
				const active = document.activeElement
				return {
					scrollLeft: node.scrollLeft,
					activeLane: Number(
						node.closest('[data-board]').querySelector('[data-station][aria-current="true"]')?.dataset
							.station,
					),
					cardPixels: target?.width ?? 0,
					visibleCardPixels: target
						? Math.max(
								0,
								Math.min(target.right, view.right, clip.right, innerWidth) -
									Math.max(target.left, view.left, clip.left, 0),
							)
						: 0,
					cardHeight: target?.height ?? 0,
					visibleCardHeight: target
						? Math.max(
								0,
								Math.min(target.bottom, view.bottom, clip.bottom, innerHeight) -
									Math.max(target.top, view.top, clip.top, 0),
							)
						: 0,
					focusedElement: active?.tagName,
					focusedStation: active?.getAttribute('data-station'),
				}
			},
			{ task: task.id, destination: destination.id },
		)
	const fullyVisible = (value) =>
		value.activeLane === destination.id &&
		value.cardPixels > 40 &&
		value.cardHeight > 30 &&
		value.cardPixels - value.visibleCardPixels <= 2 &&
		value.cardHeight - value.visibleCardHeight <= 2
	const projectLink = page.locator('#main-content a.action.primary').filter({ hasText: project.title })
	const detail = page.getByRole('dialog', { name: '任务详情', exact: true })
	await assertPlacement(false)
	stage = '工作台首访'
	const landing = await page.goto(base + '/', { waitUntil: 'domcontentloaded' })
	assert.equal(landing.status(), 200)
	await expect(page.getByRole('heading', { name: '工作台', exact: true })).toBeVisible()
	assert.deepEqual(await page.evaluate(() => ({ width: innerWidth, height: innerHeight })), viewport)
	const terrain = page.locator('[data-terrain]')
	await snap('01-workspace', '从手机端的工作台开始。')

	if (chooseStatic) {
		stage = '切换地图为静态'
		await button(page, '地图设置').tap()
		const settings = page.getByRole('dialog', { name: '地图设置', exact: true })
		const choices = settings.locator('select')
		await expect(choices).toHaveCount(2)
		await choices.first().selectOption({ label: '雪线观测' })
		const quality = choices.last()
		await quality.selectOption({ label: '静态' })
		await expect(quality).toHaveValue('static')
		await snap('02-map-static-setting', '将地图切换为「雪线观测」，画质设为「静态」。')
		await button(settings, '完成').tap()
		await expect(terrain).toHaveAttribute('data-terrain', 'static')
		await expect(terrain).toHaveClass(/\bsnow\b/)
		await expect(terrain.locator('img.printed')).toBeVisible()
		await expect(terrain.locator('canvas')).toHaveCount(0)
		await expect(button(terrain, '打开三维地图')).toHaveCount(0)
	}

	stage = '工作台地图选择项目'
	const pin = terrain.getByRole('button', { name: new RegExp(project.title + '$') })
	await pin.tap()
	await expect(pin).toHaveAttribute('aria-pressed', 'true')
	await expect(projectLink).toHaveAttribute('href', projectPath + '/' + view.id)
	await snap('03-workspace-project', `在${chooseStatic ? '静态' : ''}项目地图选中「${project.title}」。`)
	await projectLink.tap()
	await expect(page).toHaveURL(screen)
	await expect(root).toBeVisible()
	await station(source.id).tap()
	await expect(station(source.id)).toHaveAttribute('aria-current', 'true')
	await expect(card(source.id)).toBeInViewport()
	await snap('04-source', `在「${source.title}」找到「${task.title}」。`, 2100)

	stage = '长按拖动手柄跨栏'
	await page.evaluate(() => {
		window.fieldBoardTouches = []
		for (const name of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
			window.addEventListener(
				name,
				(event) => {
					if (event.pointerType === 'touch')
						window.fieldBoardTouches.push([name, event.isTrusted, performance.now()])
				},
				{ passive: true },
			)
		}
	})
	cdp = await ctx.newCDPSession(page)
	const native = (type, point) =>
		cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] })
	const handle = lane(source.id).locator(`[data-move="${task.id}"]`)
	await expect(handle).toBeInViewport()
	const box = await handle.boundingBox()
	const bounds = await track.boundingBox()
	assert.ok(box && bounds)
	const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
	const right = { x: Math.min(width - 6, bounds.x + bounds.width - 8), y: start.y + 22 }
	const fromLeft = await track.evaluate((node) => node.scrollLeft)
	const marker = page.locator('.ba-drop')
	await native('touchStart', start)
	await pause(600)
	await expect(root).not.toHaveClass(/\bdragging\b/)
	assert.deepEqual(requests, [])
	for (let step = 1; step <= 8; step++) {
		const ratio = step / 8
		await native('touchMove', {
			x: start.x + (right.x - start.x) * ratio,
			y: start.y + (right.y - start.y) * ratio,
		})
		await pause(38)
	}
	await expect(root).toHaveClass(/\bdragging\b/)
	const resident = await page.waitForFunction(
		({ target, fromLeft }) => {
			const column = document.querySelector(`[data-viewport="${target}"]`)
			const rail = column?.closest('[data-track]')
			if (!rail || rail.scrollLeft <= fromLeft + 60) return null
			const bounds = rail.getBoundingClientRect()
			const rect = column.getBoundingClientRect()
			const left = Math.max(bounds.left + 50, rect.left + 12)
			const right = Math.min(bounds.right - 50, rect.right - 12)
			return right - left < 60 ? null : { x: (left + right) / 2, y: rect.top + 26 }
		},
		{ target: destination.id, fromLeft },
	)
	await native('touchMove', await resident.jsonValue())
	await expect(marker).toBeVisible()
	await snap('05-drag-marker', `长按卡片拖动手柄，往右拖到「${destination.title}」的插入线。`, 950)
	await native('touchEnd')
	await expect(marker).toHaveCount(0)
	const touch = await page.evaluate(() => window.fieldBoardTouches)
	assert.equal(touch[0][0], 'pointerdown')
	assert.equal(touch.at(-1)[0], 'pointerup')
	assert.ok(touch.every((event) => event[1] && event[0] !== 'pointercancel'))
	const holdMs = touch.find((event) => event[0] === 'pointermove')[2] - touch[0][2]
	assert.ok(holdMs >= 575)
	let delayedProof
	if (delayed) {
		stage = '等待服务端已经写入，但浏览器还未收到回执'
		await expect.poll(() => (forwardingFailed ? 'forwarding failed' : upstreamStatus)).toBe(200)
		await assertPlacement(true)
		assert.deepEqual(receipts, [])
		await station(other.id).tap()
		await expect(station(other.id)).toHaveAttribute('aria-current', 'true')
		const nearby = lane(other.id).locator(`[data-open="${otherTask.id}"]`)
		await expect(nearby).toBeInViewport()
		await snap('05a-user-selected-station', `等待回执时，先点栏目导航切到「${other.title}」。`)
		assert.deepEqual(receipts, [])
		const chosenScroll = await track.evaluate((node) => node.scrollLeft)
		const changes = await root.locator('.ba-rail').evaluateHandle((rail) => {
			const activeLanes = []
			const sample = () => {
				const id = Number(rail.querySelector('[data-station][aria-current="true"]')?.dataset.station)
				if (id !== activeLanes.at(-1)) activeLanes.push(id)
			}
			const observer = new MutationObserver(sample)
			observer.observe(rail, { subtree: true, attributes: true, attributeFilter: ['aria-current'] })
			sample()
			return { activeLanes, observer }
		})
		openReceiptGate()
		await expect.poll(() => (forwardingFailed ? 'forwarding failed' : receipts.length)).toBe(1)
		await expect(root.locator('.ba-status').getByRole('status')).toHaveText('已移动')
		await pause(600)
		await expect(station(other.id)).toHaveAttribute('aria-current', 'true')
		await expect(nearby).toBeInViewport()
		const activeLanes = await changes.evaluate(({ activeLanes, observer }) => {
			observer.disconnect()
			return activeLanes
		})
		assert.deepEqual(activeLanes, [other.id])
		const finalScroll = await track.evaluate((node) => node.scrollLeft)
		assert.ok(
			Math.abs(finalScroll - chosenScroll) <= 2,
			'The returning receipt moved the user-selected viewport',
		)
		await assertPlacement(true)
		delayedProof = {
			upstreamStatus,
			persistedBeforeDelivery: true,
			deliveredStatus: receipts[0],
			userChosenLane: other.id,
			activeLanes,
			chosenScroll,
			finalScroll,
		}
		await snap('05b-held-station-after-receipt', `移动已保存，页面仍停在刚选的「${other.title}」。`)
	}

	stage = '校对真实移动回执和落卡后的活动栏'
	await expect.poll(() => receipts).toEqual([200])
	await assertPlacement(true)
	await pause(500)
	if (scenario === 'fixed') await expect.poll(async () => fullyVisible(await cardGeometry())).toBe(true)
	const release = await cardGeometry()
	if (scenario !== 'fixed') await station(destination.id).tap()
	await expect(station(destination.id)).toHaveAttribute('aria-current', 'true')
	await expect(card(destination.id)).toBeInViewport()
	await expect(card(source.id)).toHaveCount(0)
	await snap(
		'06-dropped',
		scenario === 'fixed'
			? `松手后，看板自动对准「${destination.title}」，整张卡片可见。`
			: `点顶部栏目导航，在「${destination.title}」看到卡片。`,
		2350,
	)

	stage = '打开移动后的任务详情'
	if (scenario === 'fixed') {
		assert.ok(fullyVisible(await cardGeometry()), 'The full card moved away while waiting to open it')
		const hit = await card(destination.id).evaluate((title) => {
			const rect = title.getBoundingClientRect()
			const x = rect.x + rect.width / 2
			const y = rect.y + rect.height / 2
			return title.contains(document.elementFromPoint(x, y)) ? { x, y } : null
		})
		assert.ok(hit, 'The moved card is not directly touchable in the viewport')
		await page.touchscreen.tap(hit.x, hit.y)
	} else await card(destination.id).tap()
	await expect(detail.getByRole('heading', { name: task.title, exact: true })).toBeVisible()
	await expect(detail.getByText(task.description, { exact: true })).toBeVisible()
	await expect(detail).toContainText(destination.title)
	await snap('07-task-detail', '点开卡片，看原任务的标题、详情和当前栏目。', 2750)
	await detail.locator('[data-detail-close]').tap()
	await expect(detail).toBeHidden()
	await expect(page).toHaveURL(screen)
	await expect(card(destination.id)).toBeInViewport()
	assert.equal((await check('/tasks/' + task.id)).title, task.title)
	await assertPlacement(true)
	await snap('08-return-to-board', '关闭详情，返回看板后卡片仍在目标栏目。', 2500)

	stage = '刷新后再次打开目标栏目'
	await page.reload({ waitUntil: 'domcontentloaded' })
	await expect(root).toBeVisible()
	await station(destination.id).tap()
	await expect(station(destination.id)).toHaveAttribute('aria-current', 'true')
	await expect(card(destination.id)).toBeInViewport()
	await expect(card(source.id)).toHaveCount(0)
	await assertPlacement(true)
	assert.deepEqual(requests, [['PUT', mutationPath]])
	assert.deepEqual(problems, [])
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await snap('09-reload-persisted', '刷新后重开目标栏目，卡片顺序仍与服务器记录一致。', 3200)
	outcome = {
		viewport,
		scenario,
		actualWorkspaceLink: projectPath + '/' + view.id,
		mapStatic: chooseStatic,
		trustedTouch: true,
		holdMs: Math.round(holdMs),
		mutation: requests[0][0],
		status: receipts[0],
		originalTask: task.id,
		source: source.id,
		destination: destination.id,
		release,
		openedWithoutSelectingTarget: scenario === 'fixed',
		delayedProof,
		detailClosedAndMovedCardVisible: true,
		sameTaskAndOrderAfterReload: true,
		phases,
	}
} catch (error) {
	console.error(
		width,
		stage,
		String(error.stack)
			.replaceAll(user.password, '[redacted]')
			.replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted]'),
	)
	if (page) await page.screenshot({ path: join(evidence, 'failure.png') }).catch(() => undefined)
	throw new Error(`Board touch rehearsal failed at ${stage}`)
} finally {
	openReceiptGate?.()
	await cdp?.detach().catch(() => undefined)
	const video = page?.video()
	await ctx?.close()
	try {
		if (video) {
			const clip = join(evidence, outcome ? 'board-touch.webm' : 'incomplete.webm')
			await video.saveAs(clip)
			await video.delete()
			if (outcome) {
				const playback = await browser.newPage()
				await playback.goto(pathToFileURL(clip).href)
				const media = playback.locator('video')
				await expect.poll(() => media.evaluate((node) => node.readyState)).toBeGreaterThanOrEqual(2)
				const info = await media.evaluate((node) => ({
					width: node.videoWidth,
					height: node.videoHeight,
					seconds: node.duration,
				}))
				assert.deepEqual({ width: info.width, height: info.height }, viewport)
				assert.ok(Number.isFinite(info.seconds) && info.seconds >= 17)
				outcome.video = { ...info, bytes: (await stat(clip)).size }
				const cues = phases.map(({ milliseconds, text }, index) => {
					const end = phases[index + 1]?.milliseconds ?? Math.floor(info.seconds * 1000)
					assert.ok(end > milliseconds)
					return `${timecode(milliseconds)} --> ${timecode(end)}\n${text}`
				})
				await writeFile(join(evidence, 'board-touch.zh-CN.vtt'), `WEBVTT\n\n${cues.join('\n\n')}\n`)
			}
		}
		if (outcome) {
			await writeFile(join(evidence, 'result.json'), JSON.stringify(outcome, null, 2) + '\n')
			console.log(width, 'workbench → real touch movement → detail → board → reload verified')
		}
	} finally {
		await browser.close()
	}
}
