/** Version replies use the actual installed worker. Hold or drop just its
 * response on the laboratory origin. Never replace browser registration APIs. */
import assert from 'node:assert/strict'

export function instrument(script) {
	function probe() {
		let count = 0,
			mode = 'normal',
			activated = 0
		self.addEventListener('message', (event) => {
			if (event.data === 'skipWaiting') activated++
			if (event.data === 'getVersion') {
				count++
				if (mode === 'normal') return
				event.stopImmediatePropagation()
				if (mode === 'slow') {
					const port = event.ports[0]
					event.waitUntil(
						new Promise((resolve) =>
							setTimeout(() => {
								port.postMessage({ version: 'v100.1.1-aster.1' })
								port.close()
								resolve()
							}, 650),
						),
					)
				}
			} else if (event.data?.kind === 'lab-status') {
				if (event.data.mode) mode = event.data.mode
				event.ports[0].postMessage({ count, mode, activated })
				event.ports[0].close()
			}
		})
	}
	return '(' + probe.toString() + ')();\n' + script
}

async function probe(page, mode) {
	return page.evaluate(async (mode) => {
		const worker = (await navigator.serviceWorker.getRegistration('/'))?.waiting
		if (!worker || worker.state !== 'installed') throw new Error('Waiting worker was lost')
		const pipe = new MessageChannel()
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('Missing lab receipt')), 3500)
			pipe.port1.onmessage = ({ data }) => {
				clearTimeout(timer)
				pipe.port1.close()
				resolve(data)
			}
			worker.postMessage({ kind: 'lab-status', mode }, [pipe.port2])
		})
	}, mode)
}

export async function versionReplies(page, expect, update) {
	const prompt = page.locator(update)
	for (const mode of ['silent', 'slow']) {
		const prior = await probe(page, mode)
		await page.evaluate(() => document.dispatchEvent(new Event('swUpdated')))
		await expect.poll(async () => (await probe(page)).count).toBeGreaterThan(prior.count)
		if (mode === 'slow') {
			await probe(page, 'normal')
			await page.evaluate(() => document.dispatchEvent(new Event('swUpdated')))
		}
		await page.waitForTimeout(1400)
		await expect(prompt).toHaveCount(0)
		assert.equal((await probe(page)).activated, 0)
	}
	await probe(page, 'normal')
}

export async function coldSameVersion(page, expect, update, signedIn) {
	await page.addInitScript((selector) => {
		window.sameVersionBanners = 0
		new MutationObserver((records) => {
			for (const record of records) {
				for (const node of record.addedNodes) {
					if (node instanceof Element && (node.matches(selector) || node.querySelector(selector)))
						window.sameVersionBanners++
				}
			}
		}).observe(document, { childList: true, subtree: true })
	}, update)
	for (let index = 0; index < 2; index++) {
		const prior = await probe(page)
		await page.reload({ waitUntil: 'domcontentloaded' })
		await expect(signedIn).toBeVisible()
		await expect.poll(async () => (await probe(page)).count).toBeGreaterThan(prior.count)
		// Match the old regression's period after the normal version-read timeout.
		await page.waitForTimeout(1450)
		await expect(page.locator(update)).toHaveCount(0)
		assert.equal(await page.evaluate(() => window.sameVersionBanners), 0)
		assert.equal((await probe(page)).activated, 0)
	}
}

export async function silentRefresh(page, expect, update) {
	const prompt = page.locator(update)
	const prior = await probe(page, 'silent')
	await page.evaluate(() => {
		window.labPromptDocument = true
	})
	await prompt.locator('.action').click()
	// Bad build unconditionally reloads after the getVersion timeout.
	await page.waitForTimeout(1650)
	assert.equal(
		await page.evaluate(() => window.labPromptDocument),
		true,
		'silent update replaced the current document',
	)
	const after = await probe(page, 'normal')
	assert.ok(after.count > prior.count)
	assert.equal(after.activated, 0)
	await expect(prompt).toContainText('Could not verify')
	await page.evaluate(() => document.dispatchEvent(new Event('swUpdated')))
	await expect(prompt.locator('.action')).toBeEnabled()
}

export async function olderReplies(page, expect, update, version) {
	assert.match(version, /2\.7\.1-aster\.81/)
	await page.evaluate((version) => {
		window.probeActivation = 0
		const announce = (answer, delay) => {
			const registration = {
				waiting: {
					postMessage(name, ports) {
						if (name === 'skipWaiting') window.probeActivation++
						if (name === 'getVersion' && answer)
							setTimeout(() => ports[0].postMessage({ version: answer }), delay)
					},
				},
			}
			Object.defineProperty(navigator.serviceWorker, 'getRegistration', {
				value: async () => registration,
				configurable: true,
			})
			document.dispatchEvent(new CustomEvent('swUpdated', { detail: registration }))
		}
		window.labAnnounce = announce
		announce(version, 0)
	}, version)
	await expect(page.locator(update)).toHaveCount(0)
	await page.evaluate(() => window.labAnnounce(null, 0))
	await page.waitForTimeout(1300)
	await expect(page.locator(update)).toHaveCount(0)
	await page.evaluate((version) => {
		window.labAnnounce('v100.1.1-aster.1', 500)
		window.labAnnounce(version, 0)
	}, version)
	await page.waitForTimeout(1300)
	await expect(page.locator(update)).toHaveCount(0)
	assert.equal(await page.evaluate(() => window.probeActivation), 0)
}
