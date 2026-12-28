import { base, api, account, browser, project, errors, folder, engine } from './ui-parity-context.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'

const root = '/projects/' + project
const button = (p, name) => p.getByRole('button', { name, exact: true })

async function create(actor, title) {
	const res = await actor.ctx.request.post(api + root + '/tasks', {
		headers: actor.headers,
		data: { title, description: '<p>Saved field note.</p>' },
	})
	assert.equal(res.status(), 201)
	return '/tasks/' + (await res.json()).id
}

async function read(actor, path) {
	const res = await actor.ctx.request.get(api + path, { headers: actor.headers })
	assert.equal(res.status(), 200)
	return res.json()
}

async function photo(actor, path) {
	const bytes = Buffer.from(
		await actor.p.evaluate(() => {
			const canvas = document.createElement('canvas')
			canvas.width = 224
			canvas.height = 76
			const paint = canvas.getContext('2d')
			paint.fillStyle = '#164365'
			paint.fillRect(0, 0, canvas.width, canvas.height)
			paint.fillStyle = 'white'
			paint.font = '32px sans-serif'
			paint.fillText('FIELD A', 19, 51)
			return canvas.toDataURL('image/png').split(',')[1]
		}),
		'base64',
	)
	const res = await actor.ctx.request.post(api + path + '/attachments', {
		headers: actor.headers,
		multipart: { files: { name: 'field-a.png', mimeType: 'image/png', buffer: bytes } },
	})
	assert.equal(res.status(), 201)
	return (await res.json()).success[0].id
}

async function desktop(actor) {
	const { p } = actor
	const path = await create(actor, 'Source description')
	const attached = await photo(actor, path)
	const details = p.locator('dialog.detail')
	const description = details.getByRole('region', { name: 'Description', exact: true })
	const editor = description.getByRole('textbox', { name: 'Task description', exact: true })
	const edit = button(description, 'Edit description')
	const save = button(description, 'Save description')
	const done = button(description, 'Done')
	const inspect = () => read(actor, path)
	let writes = 0
	let blocked = false
	await p.route(api + path, (route) => {
		if (route.request().method() !== 'PATCH') return route.fallback()
		writes++
		return blocked ? route.abort() : route.continue()
	})
	p.on('console', (m) => {
		if (m.type() === 'error' && /insertBefore|Cannot read properties of null/.test(m.text()))
			errors.push('editor DOM error')
	})
	await p.clock.install()
	await p.goto(base + path)
	for (let cycle = 1; cycle <= 3; cycle++) {
		await edit.click()
		await editor.fill('Field note update ' + cycle)
		if (cycle === 1) await editor.press('ControlOrMeta+s')
		else await save.click()
		await expect(done).toBeVisible()
		await expect.poll(async () => (await inspect()).description).toContain('Field note update ' + cycle)
		await done.click()
		await expect(edit).toBeVisible()
	}
	assert.equal(writes, 3)
	await edit.click()
	await editor.fill('Discard this text')
	await editor.press('Escape')
	await expect(description.getByText('Discard unsaved description changes?', { exact: true })).toBeVisible()
	await expect(button(description, 'Keep editing')).toBeFocused()
	await p.clock.fastForward(7000)
	assert.equal(writes, 3)
	assert.match((await inspect()).description, /Field note update 3/)
	await button(description, 'Keep editing').press('Escape')
	await expect(editor).toBeFocused()
	await expect(editor).toHaveText('Discard this text')
	await editor.press('Escape')
	await button(description, 'Discard draft').click()
	await expect(details).toBeVisible()
	await expect(description).toContainText('Field note update 3')
	await expect(edit).toBeVisible()
	assert.equal(writes, 3)

	await edit.click()
	await editor.fill('Draft recovered after a lost write')
	blocked = true
	await editor.press('ControlOrMeta+s')
	await expect(description.getByRole('alert')).toContainText('Save unconfirmed.')
	assert.equal(writes, 4)
	assert.match((await inspect()).description, /Field note update 3/)
	p.once('dialog', (dialog) => dialog.accept())
	await p.reload()
	await expect(description).toContainText('A draft is available on this device')
	blocked = false
	await button(description, 'Review draft').click()
	await expect(editor).toHaveText('Draft recovered after a lost write')
	await save.click()
	await expect(done).toBeVisible()
	assert.match((await inspect()).description, /Draft recovered after a lost write/)

	await editor.press('End')
	await description
		.getByRole('combobox', { name: 'Choose a task image', exact: true })
		.selectOption(String(attached))
	await button(description, 'Insert image').click()
	const alt = description.getByRole('textbox', { name: 'Image alt text', exact: true })
	await alt.fill('Survey grid A')
	await alt.press('Enter')
	await expect(editor.getByRole('img', { name: 'Survey grid A', exact: true })).toBeVisible()
	await save.click()
	await expect(done).toBeVisible()
	await done.click()
	await expect(description.getByRole('img', { name: 'Survey grid A', exact: true })).toBeVisible()
	const saved = await inspect()
	assert.ok(saved.description.includes('src="/api/v2' + path + '/attachments/' + attached + '"'))
	assert.ok(saved.description.includes('alt="Survey grid A"'))
	assert.ok(!saved.description.includes('blob:') && !saved.description.includes('data-task-source'))
	await p.screenshot({ path: folder + '/description-preview.png' })
	console.log(
		'PASS',
		engine,
		1366,
		'three save and close cycles, keyboard, paused discard, recovery and image alt',
	)
	return { path, attached }
}

async function phone(writer, reader, path, attached) {
	const { p } = writer
	const description = p.locator('dialog.detail').getByRole('region', { name: '描述', exact: true })
	const edit = button(description, '编辑描述')
	const editor = description.getByRole('textbox', { name: '任务描述', exact: true })
	const image = description.getByRole('img', { name: 'Survey grid A', exact: true })
	await p.goto(base + path)
	await image.scrollIntoViewIfNeeded()
	await expect(image).toBeVisible()
	await edit.tap()
	await editor.getByRole('img', { name: 'Survey grid A', exact: true }).tap()
	await button(description, '从正文移除').tap()
	await expect(description).toContainText('原文件仍保留')
	await button(description, '保存描述').tap()
	await button(description, '完成').tap()
	const saved = await read(writer, path)
	assert.ok(!saved.description.includes('<img'))
	assert.equal(saved.attachments.find((f) => f.id === attached).file.name, 'field-a.png')
	assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await reader.p.goto(base + path)
	const readonly = reader.p.locator('dialog.detail').getByRole('region', { name: '描述', exact: true })
	await expect(readonly).toContainText('Draft recovered after a lost write')
	await expect(button(readonly, '编辑描述')).toHaveCount(0)
	await expect(button(readonly, '查看草稿')).toHaveCount(0)
	console.log(
		'PASS',
		engine,
		320,
		'touch removes inline image, original stays attached, read-only view and no overflow',
	)
}

try {
	const writer = await account(1366, 'mapper', 910)
	const compact = await account(320, 'mapper', 780)
	const reader = await account(320, 'visitor', 780)
	const { path, attached } = await desktop(writer)
	await phone(compact, reader, path, attached)
	assert.deepEqual(errors, [])
} finally {
	await browser.close()
}
