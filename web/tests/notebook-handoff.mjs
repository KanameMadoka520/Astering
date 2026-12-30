import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { base, expect, folder, visit } from './notebook-fixture.mjs'

const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const article = '## Decisions\n\nKeep the original transcript separately.'
const raw = 'Discuss the first experiment next Tuesday. Keep the original wording.'
const selected = /\[[^\]]*00:00–00:06\] Discuss the first experiment next Tuesday\./

async function handoff(person, { legacy, picture, output, add }, zh) {
	const { page, context, width, call } = person
	const prefix = String(width)
	const title = `Research notes ${width} — 保留灵感与完整的长标题`
	if (zh) await call('/user/settings/general', { language: 'zh-CN' }, 'PATCH', [200, 204, 304])
	const actions = []
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (request.method() === 'POST' && /^\/api\/v2\/ai\/conversations(?:\/|$)/.test(url.pathname)) {
			const payload = request.postDataJSON() ?? {}
			actions.push({
				path: url.pathname,
				notes: payload.tool_modules?.notes ?? payload.options?.tool_modules?.notes,
			})
		}
	})
	await visit(person, '/notes', output)
	const newNote = button(legacy ? page.locator('.notes-page__header') : page, zh ? '新建笔记' : 'New note')
	const endpoint = base + '/api/v2/notes'
	const created = page.waitForResponse(
		(response) =>
			response.request().method() === 'POST' &&
			(response.url() === endpoint || (!legacy && response.url() === endpoint + '/with-receipt')),
	)
	await newNote.click()
	if (!legacy) {
		const dialog = page.getByRole('dialog', { name: zh ? '新建笔记' : 'New note' })
		await dialog.getByRole('textbox', { name: zh ? '标题' : 'Title', exact: true }).fill(title)
		await button(dialog, zh ? '创建' : 'Create').click()
	}
	const creation = await created
	assert.equal(creation.status(), 201)
	const note = await creation.json()
	const path = '/notes/' + note.id
	await expect.poll(() => new URL(page.url()).pathname).toBe(path)
	const noteTitle = page.getByRole('textbox', { name: zh ? '笔记标题' : 'Note title', exact: true })
	const text = page.getByRole('textbox', {
		name: zh ? (legacy ? 'Markdown 文章正文' : '笔记正文') : legacy ? 'Article in Markdown' : 'Article',
		exact: true,
	})
	await expect(text).toBeInViewport({ ratio: 0.27 })
	if (legacy) await noteTitle.fill(title)
	await text.fill(article)
	const save = page.waitForResponse(
		(response) => response.request().method() === 'PUT' && response.url() === base + '/api/v2' + path,
	)
	await button(
		legacy ? page.locator('.note-editor__actions') : page.locator('.workspace'),
		zh ? '保存' : 'Save',
	).click()
	assert.ok((await save).ok())
	const stored = await call(path)
	assert.equal(stored.title, title)
	assert.equal(stored.content, article)
	const receipt = await add(person, path, raw, { end: 6000 })
	assert.equal(receipt.segment.article_appended, false)
	await visit(person, path, output)
	await expect(noteTitle).toHaveValue(title)
	await expect(text).toHaveValue(article)

	if (!legacy) await button(page, zh ? '更多操作' : 'More actions').click()
	const download = page.waitForEvent('download')
	await button(
		legacy ? page : page.getByRole('dialog', { name: zh ? '笔记信息' : 'Note information' }),
		zh ? (legacy ? '导出 Markdown' : '导出 MD') : legacy ? 'Export Markdown' : 'Export MD',
	).click()
	const file = await download
	assert.equal(file.suggestedFilename(), title + '.md')
	const savedFile = join(folder, prefix + '-downloaded.md')
	await file.saveAs(savedFile)
	assert.deepEqual(await readFile(savedFile), Buffer.from(`# ${title}\n\n${article}\n`))

	const reveal = (phone) => {
		if (legacy)
			return page.getByRole(phone ? 'tab' : 'button', { name: zh ? /^原始转录/ : /^Raw transcript/ })
		return page
			.getByRole('navigation', { name: zh ? '笔记分区' : 'Note sections' })
			.getByRole('button', { name: zh ? /^转录\s/ : /^Transcript\s/ })
	}
	const transcript = page.locator(legacy ? '#note-transcript-panel' : '.workspace .transcript')
	const open = reveal(width < 901)
	await open.click()
	await expect(transcript.getByText(raw, { exact: true })).toBeVisible()
	if (width < 901) {
		await expect(text).toBeHidden()
		await open.press(legacy ? 'ArrowLeft' : 'Home')
		await expect(text).toHaveValue(article)
		await open.click()
	} else {
		await expect(transcript).toBeFocused()
		await expect(transcript).toBeInViewport({ ratio: 0.2 })
		await expect(text).toBeVisible()
		await picture(page, `${prefix}-transcript-focused`)
	}
	await button(
		transcript,
		zh ? (legacy ? '选择本页' : '选中本页') : legacy ? 'Select this page' : 'Select page',
	).click()
	await button(transcript, zh ? '交给阿罗娜' : legacy ? 'Work with Arona' : 'Ask Arona').click()
	const dialog = page.getByRole('dialog')
	const draft = dialog.getByRole('textbox', {
		name: zh ? (legacy ? '选中的原文' : '对话草稿') : legacy ? 'Selected source text' : 'Chat draft',
	})
	await expect(draft).toHaveValue(selected)
	await picture(page, `${prefix}-handoff-preview`)
	await button(
		dialog,
		zh ? (legacy ? '打开聊天草稿' : '打开对话草稿') : legacy ? 'Open chat draft' : 'Open draft',
	).click()
	const compose = legacy
		? page.locator('textarea[data-tour="ai-prompt"]')
		: page.getByRole('textbox', { name: zh ? '发送消息' : 'Message Arona', exact: true })
	try {
		await expect(compose).toHaveValue(new RegExp(`/notes/${note.id}[\\s\\S]*${raw}`))
	} catch (error) {
		const url = new URL(page.url())
		output(
			'handoff screen',
			url.pathname,
			'is notes handoff',
			url.searchParams.get('source') === 'notes',
			'chat writes',
			actions.map((action) => action.path),
			'browser errors',
			person.errors,
		)
		await picture(page, `${prefix}-handoff-failure`).catch(() => {})
		throw error
	}
	const prompt = await compose.inputValue()
	assert.ok(prompt.includes(`#${note.id}`))
	assert.match(new URL(page.url()).pathname, /^\/ai(?:\/|$)/)
	assert.ok(!decodeURI(page.url()).includes(raw))
	if (legacy) {
		await page.locator('.configuration-toggle:visible').click()
		await button(page, zh ? '工具能力范围' : 'Tool capabilities').click()
		await expect(
			page.locator('.tool-module-picker').getByRole('combobox', {
				name: zh ? '笔记与协作' : 'Notes & collaboration',
				exact: true,
			}),
		).toHaveValue('off')
		await page.keyboard.press('Escape')
	} else {
		assert.deepEqual(actions, [{ path: '/api/v2/ai/conversations', notes: undefined }])
		const storedText = await page.evaluate(
			(marker) =>
				[sessionStorage, localStorage].some((store) =>
					Object.keys(store).some((key) => store.getItem(key).includes(marker)),
				),
			raw,
		)
		assert.equal(storedText, false, 'note excerpts are not stored persistently by the new composer')
	}
	assert.ok(actions.every((entry) => entry.path === '/api/v2/ai/conversations'))
	const unchanged = await call(path)
	assert.equal(unchanged.content, stored.content)
	assert.equal(unchanged.revision, stored.revision)
	assert.equal(unchanged.segment_count, 1)
	await picture(page, `${prefix}-unsent-arona-draft`)
	assert.deepEqual(person.errors, [])
	await context.close()
	output(
		'PASS',
		width,
		'exact downloaded Markdown bytes, source link and timestamp in draft, zero sent messages or new grants',
	)
}

export async function handoffJourney(setup, widths = [320, 1440]) {
	for (const width of widths) {
		const mobile = width < 901
		await handoff(await setup.actor(mobile ? 'mapper' : 'editor', width), setup, mobile)
	}
}

export async function editingJourney({ actor, legacy, picture, output }) {
	for (const [username, width, zh] of [
		['mapper', 320, true],
		['reader', 390, false],
		['editor', 1440, false],
	]) {
		const { page, context, call, errors } = await actor(username, width)
		const touch = width < 600
		try {
			if (zh) await call('/user/settings/general', { language: 'zh-CN' }, 'PATCH', [200, 204, 304])
			const title = `Unwritten test note ${width}`
			const note = await call('/notes', { title, content: '' }, 'POST', 201)
			const path = '/notes/' + note.id
			await page.goto(base + path)
			const name = zh
				? legacy
					? 'Markdown 文章正文'
					: '笔记正文'
				: legacy
					? 'Article in Markdown'
					: 'Article'
			const editor = page.getByRole('textbox', { name, exact: true })
			await expect(editor).toHaveValue('')
			assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), touch)
			if (!legacy) {
				const hint = touch ? (zh ? /点按顶部的「保存」/ : /Tap Save above/) : /Ctrl \/ ⌘ \+ S/
				await expect(editor).toHaveAttribute('placeholder', hint)
			}
			await picture(page, `${width}-empty-article`)

			const draft = '# Local decision\n\n**Retain the typed draft.**\n'
			const remote = '# Another tab already updated this note\n'
			if (!touch) await call(path, { title, content: remote, expected_revision: note.revision }, 'PUT')
			let writes = 0
			page.on('request', (req) => {
				if (req.method() === 'PUT' && new URL(req.url()).pathname === '/api/v2' + path) writes++
			})
			const save = button(legacy ? page.locator('.note-editor__actions') : page, zh ? '保存' : 'Save')
			await editor.fill(draft)
			if (touch) await save.tap()
			else {
				await editor.press('Control+s')
				const compare = button(page, legacy ? 'Review server version' : 'Compare')
				await expect(compare).toBeVisible()
				await expect(editor).toHaveValue(draft)
				assert.equal((await call(path)).content, remote)
				await compare.click()
				const dialog = page.getByRole('dialog')
				if (legacy) await expect(dialog.getByText(remote.trim())).toBeVisible()
				else await expect(dialog.getByRole('textbox', { name: 'Server article' })).toHaveValue(remote)
				await picture(page, `${width}-explicit-draft-choice`)
				await button(dialog, legacy ? 'Keep my draft' : 'Keep draft').click()
				await expect(editor).toHaveValue(draft)
				assert.equal((await call(path)).content, remote)
				await editor.press('Control+s')
			}
			await expect.poll(async () => (await call(path)).content).toBe(draft)
			assert.equal((await call(path)).revision, note.revision + (touch ? 1 : 2))
			assert.equal(writes, touch ? 1 : 2)
			await page.reload()
			await expect(editor).toHaveValue(draft)
			assert.deepEqual(errors, [])
			output(
				'PASS',
				width,
				zh ? 'zh-CN' : 'en',
				touch
					? 'tap saved exact Markdown'
					: 'Ctrl+S preserved and explicitly saved the local draft after conflict',
			)
		} finally {
			await context.close()
		}
	}
}
