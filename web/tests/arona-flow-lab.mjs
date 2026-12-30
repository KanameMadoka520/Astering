import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium, firefox, webkit } from '@playwright/test'

export const { base, users, evidence, engine } = JSON.parse(await readFile('/dev/stdin', 'utf8'))
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
export const api = '/api/v2'
export const chats = `${api}/ai/conversations`
export const browser = await { chromium, firefox, webkit }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
})

export async function login(context, user) {
	const result = await context.request.post(api + '/login', {
		data: { username: user.username, password: user.password },
	})
	assert.equal(result.status(), 200)
	const { token } = await result.json()
	return { Authorization: `Bearer ${token}` }
}

export async function chooseProfile(page, id, surface = page) {
	await surface.getByRole('button', { name: 'Choose profile and model', exact: true }).click()
	const config = page.getByRole('dialog', { name: 'Profile and model', exact: true })
	const select = config.getByRole('combobox', { name: 'Profile', exact: true })
	await select.selectOption(id)
	assert.equal(await select.inputValue(), id)
	await config.getByRole('button', { name: 'Done', exact: true }).click()
}

export async function model(context, headers) {
	const connection = await context.request.post(api + '/ai/settings', {
		headers,
		data: {
			assistant: 'fixture',
			connections: [
				{
					id: 'fixture',
					name: 'Local fixture',
					kind: 'chat',
					protocol: 'openai-chat',
					base_url: 'https://127.0.0.1:1/v1',
					model: 'fixture',
					input_types: ['text', 'image'],
				},
			],
		},
	})
	assert.equal(connection.status(), 200)
}

export function english(page, uid) {
	return page.addInitScript((uid) => {
		for (const suffix of ['auto', 'zh-CN', 'en'])
			localStorage.setItem(`astering.ui.person.${uid}.lang.${suffix}`, 'en')
	}, uid)
}

export async function sameOrigin(context, errors) {
	await context.route('**/*', (route) => {
		const url = new URL(route.request().url())
		if (url.origin === base || ['data:', 'blob:'].includes(url.protocol)) return route.fallback()
		errors.push('external request')
		return route.abort()
	})
}
