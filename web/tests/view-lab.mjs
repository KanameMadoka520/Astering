/** Only the disposable PostgreSQL replica name and the synthetic user's password reach Node. */
import assert from 'node:assert/strict'
import { chromium, firefox, webkit } from '@playwright/test'

const { LAB_ORIGIN: url, SYNTHETIC_LAB_LOGIN: LAB_LOGIN, ENGINE } = process.env
assert.ok(!process.env.DATABASE_URL && !process.env.LAB_LOGIN && LAB_LOGIN)
assert.match(process.env.LAB_DATABASE, /^rehearsal_[0-9a-f]{12}_a$/)
assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.equal(url, process.env.VIEW_TEST_ORIGIN)
assert.ok(['chromium', 'firefox', 'webkit'].includes(ENGINE))
// Even the short-lived sign-in secret is unnecessary in the renderer.
delete process.env.SYNTHETIC_LAB_LOGIN
export const browser = await { chromium, firefox, webkit }[ENGINE].launch({
	executablePath: process.env.BROWSER_PATH,
})
export { url, ENGINE, LAB_LOGIN }
