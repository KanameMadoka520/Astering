import { chromium, webkit, firefox } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
const { LAB_LOGIN, ASTERING_LAB_DIR, ENGINE = 'chromium' } = process.env
assert.ok(LAB_LOGIN && ASTERING_LAB_DIR && process.env.DATABASE_URL?.endsWith('/candidate'))
const url = process.env.LAB_ORIGIN
assert.ok(url && url.startsWith('http://127.0.0.1:'))
const out = ASTERING_LAB_DIR + '/journey/' + ENGINE
mkdirSync(out, { recursive: true })
export const browser = await { chromium, webkit, firefox }[ENGINE].launch({
	executablePath: process.env.BROWSER_PATH,
})
export async function request(path, data, token) {
	const res = await fetch(url + '/api/v2' + path, {
		redirect: 'error',
		method: data ? 'POST' : 'GET',
		headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
		body: data ? JSON.stringify(data) : undefined,
	})
	assert.ok(res.ok, path + ' ' + res.status)
	return await res.json()
}

export { out, url, ENGINE, LAB_LOGIN }
