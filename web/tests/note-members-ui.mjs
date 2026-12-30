import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { account, base, expect, folder, launch, session, shot } from './notebook-fixture.mjs'

export async function notePeople(browser, profile) {
	const contexts = []
	async function person() {
		const registered = await account(profile.language)
		const authenticated = await session(browser, profile, registered.credentials)
		contexts.push(authenticated.context)
		return { ...registered, ...authenticated, username: registered.credentials.username }
	}
	const close = () => Promise.all(contexts.map((context) => context.close()))
	try {
		const owner = await person()
		const editor = await person()
		const viewer = await person()
		return { owner, editor, viewer, close }
	} catch (error) {
		await close()
		throw error
	}
}

const profiles = [
	{ width: 1366, height: 900, language: 'en', tone: 'light', reduced: true },
	{ width: 390, height: 844, language: 'zh-CN', tone: 'stars', reduced: true },
	{ width: 320, height: 640, language: 'en', tone: 'stars', reduced: true },
]
const notice = (page) => page.getByRole('dialog', { name: /^(笔记协作|Note collaboration)$/ })
const button = (parent, name) => parent.getByRole('button', { name, exact: true })
const member = (dialog, person) => dialog.locator('.roster li').filter({ hasText: person.username })
const opening = 'Prior observation from a temporary research station.'
const beforeJoin = 'Prior private audit marker.'
const afterJoin = 'Coastline status updated by the editor.'
const firstTranscript = 'An original transcript from before the invitation.'
const laterTranscript = 'An additional transcript recorded after the invitation.'

async function check(browser, profile) {
	const people = await notePeople(browser, profile)
	const { owner, editor, viewer } = people
	const zh = profile.language === 'zh-CN'
	const text = (chinese, english) => (zh ? chinese : english)
	const prefix = profile.width + '-' + profile.language
	const members = text('成员与共享', 'People & sharing')
	const activity = text('协作记录', 'Activity')
	const viewerName = text('查看者', 'Viewer')
	const editorName = text('编辑者', 'Editor')
	const closeName = text('关闭笔记协作', 'Close note collaboration')
	const editorEntry = editor.page.locator('[data-note-members]')
	const viewerEntry = viewer.page.locator('[data-note-members]')
	try {
		for (const person of [owner, editor, viewer]) {
			person.page.setDefaultTimeout(12000)
			await person.call(
				'/user/settings/general',
				{
					frontend_settings: { color_schema: profile.tone === 'stars' ? 'starlight' : 'light' },
				},
				{ method: 'PATCH' },
			)
		}
		const title = 'Research station • shared notebook'
		let note = await owner.call('/notes', { title, content: opening }, { status: 201 })
		const path = '/notes/' + note.id
		const importTranscript = (phrase, start, append_to_article) =>
			owner.call(
				path + '/segments/import',
				{
					client_id: randomUUID(),
					text: phrase,
					start_ms: start,
					end_ms: start + 1200,
					append_to_article,
				},
				{ status: 201 },
			)
		await importTranscript(firstTranscript, 0, false)
		// More than one history page, with a value that survives only in old history.
		for (let index = 0; index < 26; index++) {
			note = await owner.call(
				path,
				{
					title,
					content: index === 0 ? beforeJoin : `Station log update ${index}.`,
					expected_revision: note.revision,
				},
				{ method: 'PUT' },
			)
		}
		await viewer.call(path, undefined, { status: 404 })
		await viewer.call(path + '/activity', undefined, { status: 404 })
		await editor.call(path + '/segments', undefined, { status: 404 })
		await owner.page.goto(base + path)
		await expect(owner.page.locator('html')).toHaveAttribute('data-tone', profile.tone)
		const ownerEntry = owner.page.locator('[data-note-members]')
		await ownerEntry.click()
		const dialog = notice(owner.page)
		await expect(dialog.getByText(text('私人笔记', 'Private note'), { exact: true })).toBeVisible()
		const username = dialog.getByLabel(text('完整用户名', 'Exact username'))
		const role = dialog.getByRole('combobox', { name: text('授予权限', 'Role') })
		const grant = button(dialog, text('授权', 'Grant access'))
		await username.fill(editor.username.slice(0, -1))
		await grant.click()
		await expect(dialog.getByRole('alert')).toContainText(text('找不到', 'No eligible account found'))
		assert.equal((await owner.call(path + '/collaboration')).members.length, 1)

		async function invite(person, value, label) {
			await username.fill(person.username)
			await role.selectOption(value)
			await grant.click()
			await expect(member(dialog, person)).toContainText(label)
		}
		await invite(viewer, 'viewer', viewerName)
		await invite(editor, 'editor', editorName)
		await expect(dialog.getByText(text('仅向指定成员共享', 'Shared with specific people'))).toBeVisible()
		await expect(member(dialog, viewer).locator('.name span')).toHaveCount(0)
		if (profile.width <= 390) {
			const formWidth = await dialog
				.locator('.grant-fields')
				.evaluate((form) => form.getBoundingClientRect().width)
			const grantWidth = await grant.evaluate((control) => control.getBoundingClientRect().width)
			assert.ok(Math.abs(formWidth - grantWidth) <= 1)
		}
		await shot(owner.page, prefix + '-owner-members')
		const copy = button(dialog, text('复制链接', 'Copy link'))
		await copy.click()
		const copied = button(dialog, text('已复制', 'Copied'))
		const manual = dialog.getByLabel(text('请手动复制此链接。', 'Copy this link manually.'))
		await expect(copied.or(manual)).toBeVisible()
		if (await manual.isVisible()) await expect(manual).toHaveValue(base + path)
		const layouts = await dialog.locator('.body').evaluate((body) => ({
			overflow: body.scrollWidth - body.clientWidth,
			targets: [...body.querySelectorAll('button')]
				.filter((target) => target.getBoundingClientRect().height > 0)
				.map((target) => target.getBoundingClientRect().height),
		}))
		assert.ok(layouts.overflow <= 1)
		assert.ok(layouts.targets.length && layouts.targets.every((height) => height >= 43))
		assert.equal((await viewer.call(path + '/collaboration')).role, 'viewer')
		assert.equal((await editor.call(path + '/collaboration')).role, 'editor')
		assert.equal((await viewer.call(path)).content, note.content)
		assert.ok((await editor.call(path + '/segments')).items.some((item) => item.text === firstTranscript))
		await viewer.call(
			path,
			{ content: 'Unauthorized replacement', expected_revision: note.revision },
			{
				method: 'PUT',
				status: 403,
			},
		)

		await editor.page.goto(base + path)
		await expect(editor.page.locator('.workspace')).toHaveAttribute('data-note-role', 'editor')
		await editorEntry.click()
		await expect(
			notice(editor.page).getByText(
				text('你可以编辑正文和录入转录。', 'You can edit the note and add transcripts.'),
			),
		).toBeVisible()
		await viewer.page.goto(base + path)
		await expect(viewer.page.locator('.workspace')).toHaveAttribute('data-note-role', 'viewer')
		await viewerEntry.click()
		await expect(notice(viewer.page).getByLabel(text('完整用户名', 'Exact username'))).toHaveCount(0)
		await expect(member(notice(viewer.page), editor)).toContainText(editorName)
		await expect(
			notice(viewer.page).getByText(
				text('你可以阅读正文和原始转录。', 'You can read the note and its original transcripts.'),
			),
		).toBeVisible()

		async function changeRole(person, action, confirm, displayed) {
			const row = member(dialog, person)
			await button(row, action).click()
			await button(row, confirm).click()
			await expect(row.locator('.role')).toHaveText(displayed)
		}
		await changeRole(viewer, text('改为编辑者', 'Make editor'), text('确认更改', 'Change role'), editorName)
		await expect(viewer.page.locator('.workspace')).toHaveAttribute('data-note-role', 'editor')
		await expect(member(notice(viewer.page), viewer)).toContainText(editorName)
		await editor.call(
			path,
			{ title, content: afterJoin, expected_revision: note.revision },
			{ method: 'PUT' },
		)
		await importTranscript(laterTranscript, 2400, true)
		assert.ok((await viewer.call(path)).content.includes(afterJoin))
		assert.ok((await viewer.call(path + '/segments')).items.some((item) => item.text === laterTranscript))
		const viewerActivity = await viewer.call(path + '/activity')
		assert.ok(
			viewerActivity.items.some((item) => item.kind === 'edit' && item.author.username === editor.username),
		)
		assert.ok(viewerActivity.items.some((item) => item.kind === 'import' && item.appended))
		assert.ok(!JSON.stringify(viewerActivity).includes(beforeJoin))
		assert.ok(!viewerActivity.items.some((item) => item.kind === 'created'))

		await dialog.getByRole('tab', { name: members }).focus()
		await owner.page.keyboard.press('ArrowRight')
		await expect(dialog.getByRole('tab', { name: activity })).toBeFocused()
		await expect(dialog.getByText(text('导入转录', 'Imported transcript')).first()).toBeVisible()
		await expect(dialog.getByText(laterTranscript).first()).toBeVisible()
		await expect(
			dialog
				.locator('.event')
				.filter({ hasText: text('编辑笔记', 'Edited note') })
				.filter({
					hasText: editor.username,
				}),
		).toBeVisible()
		await shot(owner.page, prefix + '-owner-activity')
		const older = button(dialog, text('较早', 'Older'))
		await older.focus()
		await owner.page.keyboard.press('Enter')
		await expect(dialog.getByText(text('创建笔记', 'Created note'), { exact: true })).toBeVisible()
		await expect(
			dialog.getByRole('heading', { name: text('修改与权限历史', 'Changes and access history') }),
		).toBeFocused()
		await dialog.locator('.activity-stream summary').first().click()
		await expect(dialog.getByText(beforeJoin.slice(0, -1)).first()).toBeVisible()
		await button(dialog, closeName).click()
		await expect(ownerEntry).toBeFocused()

		await owner.page.reload()
		await ownerEntry.click()
		await expect(member(dialog, viewer)).toContainText(editorName)
		await changeRole(editor, text('改为查看者', 'Make viewer'), text('确认更改', 'Change role'), viewerName)
		await expect(editor.page.locator('.workspace')).toHaveAttribute('data-note-role', 'viewer')
		await expect(member(notice(editor.page), editor)).toContainText(viewerName)
		const remove = button(member(dialog, editor), text('移除', 'Remove'))
		await remove.focus()
		await owner.page.keyboard.press('Enter')
		await expect(button(dialog, text('取消', 'Cancel'))).toBeFocused()
		await owner.page.keyboard.press('Escape')
		await expect(remove).toBeFocused()
		await owner.page.keyboard.press('Enter')
		await button(dialog, text('确认移除', 'Remove member')).click()
		await expect(member(dialog, editor)).toHaveCount(0)
		await expect(
			dialog.getByRole('heading', { name: text('有权访问的人', 'People with access') }),
		).toBeFocused()
		await expect(notice(editor.page)).toHaveCount(0)
		await expect(editor.page.locator('[data-note-panel]')).toHaveCount(0)
		await editor.call(path, undefined, { status: 404 })
		await editor.call(path + '/activity', undefined, { status: 404 })
		await editor.call(path + '/segments', undefined, { status: 404 })

		const viewing = notice(viewer.page)
		await expect(member(viewing, editor)).toHaveCount(0)
		await button(viewing, text('退出协作', 'Leave note')).click()
		await button(viewing, text('确认退出', 'Leave note')).last().click()
		await expect(viewing).toHaveCount(0)
		await expect(viewer.page.locator('[data-note-panel]')).toHaveCount(0)
		await viewer.call(path, undefined, { status: 404 })
		await expect(dialog.getByText(text('私人笔记', 'Private note'), { exact: true })).toBeVisible()
		await button(dialog, closeName).click()
		await owner.page.locator('[data-note-activity]').click()
		await expect(dialog.getByRole('tab', { name: activity })).toHaveAttribute('aria-selected', 'true')
		await expect(dialog.getByText(text('退出协作', 'Left the note'), { exact: true })).toBeVisible()
		await expect(dialog.getByText(text('移除权限', 'Removed access'), { exact: true })).toBeVisible()
		assert.deepEqual(
			(await owner.call(path + '/collaboration')).members.map((entry) => entry.role),
			['owner'],
		)
		// An owner with no speech provider can configure their own connection
		// directly from the transcript tab, without searching through settings.
		await button(dialog, closeName).click()
		await owner.page.locator('[data-voice-section="transcript"]').click()
		const setup = owner.page.locator('.voice-source')
		await expect(setup).toContainText(text('配置语音识别', 'Set up speech recognition'))
		await setup.click()
		await expect(owner.page.locator('[data-tab="transcription"]')).toHaveAttribute('aria-pressed', 'true')
		assert.equal(new URL(owner.page.url()).pathname, '/user/settings/ai')
		for (const person of [owner, editor, viewer]) assert.deepEqual(person.errors, [])
		console.log(
			JSON.stringify({ width: profile.width, language: profile.language, tone: profile.tone, checked: true }),
		)
	} catch (error) {
		await Promise.allSettled(
			Object.entries({ owner, editor, viewer }).map(([role, person]) =>
				person.page.screenshot({
					path: join(folder, `${prefix}-${role}-failure.png`),
					animations: 'disabled',
				}),
			),
		)
		throw error
	} finally {
		await people.close()
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const width = process.env.NOTEBOOK_WIDTH
	const selected = width ? profiles.filter((profile) => String(profile.width) === width) : profiles
	assert.ok(selected.length, 'Unknown note collaboration viewport')
	const browser = await launch()
	try {
		for (const profile of selected) await check(browser, profile)
	} finally {
		await browser.close()
	}
}
