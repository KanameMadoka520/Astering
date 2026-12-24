import type {Page} from '@playwright/test'
import {test, expect} from '../../../support/fixtures'
import {apiRootUrl} from '../../../support/apiUrl'
import {login} from '../../../support/authenticateUser'
import {UserFactory} from '../../../factories/user'

const api = `${apiRootUrl(process.env.API_URL || 'http://localhost:3456')}/api/v2`
const path = '/user/settings/ai'

async function fits(page: Page) {
	await expect.poll(() => page.evaluate(() => {
		const boxes = [...document.querySelectorAll<HTMLElement>('.tcy-settings, .incoming, .shared-model, .share-sheet, .share-sheet__scroll, .share-sheet__footer, .outgoing, .outgoing li, .connection__end')]
		return document.documentElement.scrollWidth <= innerWidth + 1 &&
			boxes.every(el => !el.clientWidth || el.scrollWidth <= el.clientWidth + 1)
	})).toBe(true)
}

// The isolated Mage server runs with ASTERING_SUPERADMIN_IDS=1. These keys
// only exercise saving and selection. There are no calls to a model provider.
for (const viewport of [
	{width: 1440, height: 980, language: 'en'},
	{width: 390, height: 844, language: 'zh-CN'},
]) {
	test.describe(`Share chat and voice connections at ${viewport.width}px`, () => {
		test.use({currentUser: async ({apiContext}, use) => {
			void apiContext
			const [user] = await UserFactory.create(1, {language: viewport.language, username: 'demo-admin', name: 'Aster'})
			await use(user)
		}})

		test('grants usage only, preserves private drafts and revokes across active sessions', async ({
			authenticatedPage: page, apiContext, browser, userToken, baseURL,
		}, info) => {
			test.setTimeout(80000)
			const zh = viewport.language === 'zh-CN'
			const [member] = await UserFactory.create(2, {
				id: (n: number) => n + 1,
				name: (n: number) => n === 1 ? (zh ? '林老师' : 'Teacher Lin') : (zh ? '陈老师' : 'Teacher Chen'),
				username: (n: number) => n === 1 ? 'teacher-lin' : 'teacher-chen',
				language: viewport.language,
			}, false)
			const touch = viewport.width < 600
			const guest = await browser.newPage({baseURL, viewport, hasTouch: touch, isMobile: touch, serviceWorkers: 'block'})
			try {
				const {token} = await login(guest, apiContext, member)
				const reset = await apiContext.post(`${api}/ai/settings`, {
					headers: {Authorization: `Bearer ${token}`},
					data: {connections: [], assistant: '', transcription: '', cleanup: ''},
				})
				expect(reset.ok()).toBe(true)
				const chatName = zh ? '协作助手' : 'Team assistant'
				const speechName = zh ? '课堂听写' : 'Lecture dictation'
				const config = {
					connections: [
						{
							id: 'operator-private-chat',
							name: chatName,
							kind: 'chat',
							protocol: 'openai-responses',
							base_url: 'https://models.example.com/private-route/v1',
							model: 'example-chat',
							api_key: 'fixture-only',
							input_types: ['text', 'image'],
						},
						{
							id: 'operator-private-dictation',
							name: speechName,
							kind: 'transcription',
							protocol: 'openai-realtime',
							base_url: 'wss://api.openai.com/v1',
							model: 'gpt-live-transcribe',
							speech: {provider: 'openai', hotwords: ['private-dictionary']},
							api_key: 'fixture-only',
						},
					],
					assistant: 'operator-private-chat', cleanup: '', transcription: 'operator-private-dictation',
				}
				const saved = await apiContext.post(`${api}/ai/settings`, {
					headers: {Authorization: `Bearer ${userToken}`}, data: config,
				})
				expect(saved.ok(), await saved.text()).toBe(true)
				await page.setViewportSize(viewport)
				await guest.goto(path)
				await expect(guest.locator('.model-tabs')).toBeVisible()
				await expect(guest.locator('.incoming')).toHaveCount(0)
				await page.goto(path)
				const source = page.locator('form.connection').first()
				const shareButton = source.locator('.connection__share')
				await expect(shareButton).toBeVisible()
				await fits(page)
				await shareButton.click()
				const sheet = page.locator('.share-sheet')
				const lin = sheet.getByRole('checkbox', {name: /teacher-lin/})
				const chen = sheet.getByRole('checkbox', {name: /teacher-chen/})
				const schedules = sheet.locator('.grant-options input[type=checkbox]')
				await expect(schedules).not.toBeChecked()
				await expect(sheet.getByRole('combobox')).toHaveValue('30')
				await chen.check()
				await sheet.getByRole('searchbox').fill('lin')
				await expect(chen).toHaveCount(0)
				await lin.check()
				await expect(sheet.locator('.selection button')).toHaveCount(2)
				await sheet.getByRole('searchbox').clear()
				await expect(chen).toBeChecked()
				await fits(page)
				if (zh) {
					await page.setViewportSize({width: 320, height: 485})
					await fits(page)
					await sheet.getByRole('combobox').selectOption('7')
					await page.setViewportSize(viewport)
				}
				await sheet.screenshot({path: info.outputPath('share-sheet.png')})
				const share = sheet.locator('footer button')
				const write = page.waitForResponse(r => r.url().endsWith('/ai/connection-shares') && r.request().method() === 'POST')
				await share.click()
				expect((await write).status()).toBe(201)
				const received = guest.locator('.shared-model')
				await expect(received).toContainText(chatName)
				await expect(received).toContainText('demo-admin')
				await expect(received).toContainText(zh ? '仅手动使用' : 'Manual use only')
				await expect(guest.locator('.connection__share')).toHaveCount(0)
				await expect(guest.locator('.model-tabs [data-value=sharing]')).toHaveCount(0)
				await expect(guest.locator('form.connection')).toHaveCount(0)
				await expect(received.getByRole('button').first()).toHaveAttribute('aria-pressed', 'false')
				await guest.screenshot({path: info.outputPath('choose-chat.png')})
				await guest.goto('/ai')
				await expect(guest.locator('.welcome .setup-note')).toContainText(zh ? '已有共享模型可用' : 'A shared model is available')
				const modelButton = guest.locator('.composer-config-trigger:visible').first()
				const chooseModel = zh ? '选择模型' : 'Choose a model'
				await expect(modelButton.locator('.configuration-model')).toHaveText(chooseModel)
				await modelButton.click()
				const modelPicker = guest.locator('.configuration-panel .model-switch select')
				await expect(modelPicker).toHaveValue('')
				await expect(modelPicker.locator('option:checked')).toHaveText(chooseModel)
				await expect(modelPicker.locator('option:checked')).toHaveJSProperty('disabled', true)
				await expect(modelPicker.locator('option[value^="shared-"]')).toContainText('demo-admin')
				if (touch) {
					await expect.poll(() => modelPicker.evaluate(select => select.getBoundingClientRect().height)).toBeGreaterThanOrEqual(40)
				}
				await fits(guest)
				await guest.screenshot({path: info.outputPath('choose-conversation-model.png')})
				await guest.locator('.configuration-done').click()
				await guest.locator('.welcome .setup-link').click()
				await expect(received.getByRole('button').first()).toHaveAttribute('aria-pressed', 'false')
				const choose = guest.waitForResponse(r => r.url().endsWith('/ai/settings/shared-choice') && r.request().method() === 'POST')
				await received.getByRole('button').first().click()
				const applied = await choose
				expect(applied.ok(), await applied.text()).toBe(true)
				expect((await applied.json()).assistant).toMatch(/^shared-/)
				expect(await applied.text()).not.toMatch(/fixture-only|private-route|operator-private|private-dictionary|copy_key_from/)
				await expect(received.getByRole('button').first()).toHaveAttribute('aria-pressed', 'true')
				await received.getByRole('button').last().click()
				await expect(received.getByRole('button').last()).toHaveAttribute('aria-pressed', 'true')
				await fits(guest)
				await guest.screenshot({path: info.outputPath('shared-chat.png')})
				await sheet.getByRole('button', {name: zh ? '关闭对话框' : /Close/i}).first().click()
				await page.locator('.model-tabs [data-value=transcription]').click()
				await guest.locator('.model-tabs [data-value=transcription]').click()
				await page.locator('.speech-provider-card').filter({hasText: 'OpenAI'}).first().click()
				const voiceDialog = page.locator('.speech-provider-form')
				await voiceDialog.locator('.connection__share').click()
				await expect(sheet).toContainText(speechName)
				await expect(schedules).toHaveCount(0)
				await lin.check()
				await sheet.getByRole('combobox').selectOption('0')
				await share.click()
				await expect(received).toContainText(speechName)
				await expect(received).toContainText(zh ? '实时听写' : 'Live dictation')
				await expect(received).toContainText(zh ? '笔记实时录音' : 'Live notes')
				await guest.screenshot({path: info.outputPath('choose-voice.png')})
				await received.getByRole('button').click()
				await expect(received.getByRole('button')).toHaveAttribute('aria-pressed', 'true')
				await fits(guest)
				await guest.screenshot({path: info.outputPath('shared-voice.png')})
				await page.keyboard.press('Escape')
				await expect(sheet).toHaveCount(0)
				await expect(voiceDialog).toBeVisible()
				await page.keyboard.press('Escape')
				await expect(voiceDialog).toHaveCount(0)
				await page.locator('.model-tabs [data-value=chat]').click()
				await source.locator('input[id$="-connection-name"]').fill(chatName + ' 2')
				await source.locator('button[type=submit]').click()
				await expect(source.locator('.connection__saved')).not.toBeEmpty()
				await expect(shareButton).toContainText('2')
				await guest.locator('.model-tabs [data-value=chat]').click()
				await expect(received).toContainText(chatName + ' 2')
				await guest.locator('.model-tabs [data-value=transcription]').click()
				await guest.locator('[data-voice-settings]').click()
				// A site worker stays the default for voice control even after
				// the recipient chooses a cloud service for general dictation.
				const sourcePicker = guest.locator('[data-navigation-source]')
				const personalPicker = guest.locator('[data-navigation-speech]')
				await expect(sourcePicker.or(personalPicker).first()).toBeVisible()
				if (await sourcePicker.isVisible()) {
					await expect(sourcePicker).toHaveValue('local')
					await sourcePicker.selectOption('personal')
				}
				await expect(guest.locator('[data-navigation-speech] option:checked')).toContainText('demo-admin')
				await guest.keyboard.press('Escape')
				await guest.goto('/ai')
				await expect(guest.locator('.configuration-toggle:visible .configuration-model').first()).toContainText('demo-admin')
				await guest.goto(path)
				await guest.locator('.model-tabs [data-value=roles]').click()
				for (const role of ['assistant', 'transcription', 'cleanup']) {
					await expect(guest.locator(`select[aria-describedby="ai-role-${role}-hint"]`)).toHaveValue(/^shared-/)
				}
				await guest.locator('.model-tabs [data-value=chat]').click()
				await expect(received.getByRole('button').first()).toHaveAttribute('aria-pressed', 'true')
				await guest.locator('.tcy-panel__footer button').first().click()
				const draft = guest.locator('form.connection input[id$="-connection-name"]').first()
				await draft.fill('Private unfinished draft')
				await page.locator('.model-tabs [data-value=sharing]').click()
				await expect(page).toHaveURL(/tab=sharing/)
				await expect(page.locator('.outgoing li')).toHaveCount(2)
				await expect(page.locator('.outgoing .connection__share').first()).toContainText('2')
				await expect(page.locator('.outgoing .connection__share').last()).toContainText('1')
				await expect(page.locator('.share-summary')).toContainText('3')
				await page.locator('[data-share-filter]').selectOption('filterAudio')
				await expect(page.locator('.outgoing li')).toHaveCount(1)
				await expect(page.locator('.outgoing li')).toContainText('gpt-live-transcribe')
				await expect(page.locator('.outgoing li')).toContainText(zh ? '手动撤销' : 'Revoke manually')
				await page.locator('[data-share-filter]').selectOption('filterAll')
				const search = page.locator('.share-filters input')
				await search.fill('EXAMPLE-CHAT')
				await expect(page.locator('.outgoing li')).toHaveCount(1)
				await search.clear()
				await fits(page)
				await page.screenshot({path: info.outputPath('manage.png')})
				await page.setViewportSize({width: zh ? 320 : 768, height: 680})
				await fits(page)
				await page.setViewportSize(viewport)
				await page.locator('.outgoing .connection__share').first().click()
				await expect(sheet.getByRole('button', {name: zh ? '添加成员' : 'Add people'})).toBeVisible()
				await sheet.getByRole('button', {name: zh ? '添加成员' : 'Add people'}).click()
				await expect(sheet.getByRole('combobox')).toBeVisible()
				await sheet.locator('[data-value=shared]').click()
				const revoke = sheet.getByRole('button', {name: /teacher-lin/})
				await revoke.click()
				const confirm = page.locator('dialog.is-confirm')
				await confirm.getByRole('button', {name: zh ? '撤销' : 'Revoke', exact: true}).click()
				await expect(revoke).toHaveCount(0)
				await expect(received).toHaveCount(0)
				await expect(guest.getByText(zh ? /共享连接已到期/ : /shared connection has expired/i)).toBeVisible()
				await expect(draft).toHaveValue('Private unfinished draft')
				const final = await apiContext.get(`${api}/ai/settings`, {headers: {Authorization: `Bearer ${token}`}})
				const data = await final.json()
				expect(data.shared_connections.map((item: {name: string}) => item.name)).toEqual([speechName])
				expect(data.transcription).toBe(data.shared_connections[0].id)
				expect(data.assistant).not.toBe(data.transcription)
				expect(await final.text()).not.toMatch(/fixture-only|private-route|operator-private|private-dictionary|share_controls/)
				await fits(guest)
			} finally {
				await guest.close()
			}
		})
	})
}
