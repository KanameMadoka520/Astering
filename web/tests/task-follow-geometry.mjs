import assert from 'node:assert/strict'

const button = (parent, name) => parent.getByRole('button', { name, exact: true })

export async function taskLinkGeometry(ctx) {
	const { actor, project, openPage, taskPath, legacy, version, base, expect } = ctx
	for (const width of legacy ? [1440] : [1440, 390]) {
		const owner = await actor(width, 'reader')
		const { p, press, shot, create, read } = owner
		try {
			const { path } = await project(owner, 'Description link placement ' + width)
			const selected = 'Accessible selected words'
			const suffix = Array.from({ length: 36 }, (_, i) => `<p>Additional paragraph ${i + 1}.</p>`).join('')
			for (const startScrolled of [false, true]) {
				const title = 'Link editor ' + (startScrolled ? 'scrolled ' : 'initial ') + width
				const item = await create(path + '/tasks', { title, description: `<p>${selected}</p>${suffix}` })
				const endpoint = taskPath(item)
				const area = legacy ? p.locator('.task-view .details.content.description')
					: p.getByRole('region', { name: 'Description', exact: true })
				const edit = legacy ? area.locator('.tiptap button.done-edit') : button(area, 'Edit description')
				const editor = legacy ? area.locator('.tiptap__editor .tiptap.ProseMirror')
					: area.getByRole('textbox', { name: 'Task description', exact: true })
				const scrollArea = legacy ? p.locator('html') : p.getByRole('dialog', { name: 'Task details', exact: true }).locator('.inside > .content')
				const scroll = async (amount) => {
					const before = await scrollArea.evaluate((node) => (node === document.documentElement ? document.scrollingElement : node).scrollTop)
					const move = () => scrollArea.evaluate((node, target) => {
						const viewport = node === document.documentElement ? document.scrollingElement : node
						viewport.scrollTo({ top: target, behavior: 'instant' })
						return viewport.scrollTop
					}, before + amount)
					await expect.poll(move, { timeout: 5000 }).toBeGreaterThanOrEqual(before + 60)
					return await move() - before
				}
				const writes = []
				const requestMatches = (request) => new URL(request.url()).pathname === '/api/v2' + endpoint
					&& ['POST', 'PATCH'].includes(request.method())
				const onrequest = (request) => { if (requestMatches(request)) writes.push(request.method()) }
				p.on('request', onrequest)

				await openPage(p, base + endpoint, edit)
				if (startScrolled) assert(await scroll(180) >= 100)
				await press(edit)
				await expect(editor).toBeVisible()
				await editor.press('Control+Home')
				await p.keyboard.press('Shift+End')
				await expect.poll(() => p.evaluate(() => getSelection().toString())).toBe(selected)
				const link = legacy ? p.locator('.editor-bubble__wrapper button').nth(5)
					: button(area.getByRole('toolbar', { name: 'Formatting', exact: true }), 'Link')
				if (!legacy && width < 500) await press(button(area, 'More formatting tools'))
				await expect(link).toBeVisible()
				await link.scrollIntoViewIfNeeded()
				const anchor = await link.boundingBox()
				assert(anchor)
				await press(link)
				const input = legacy ? p.locator('input[placeholder="URL"]')
					: area.getByRole('textbox', { name: 'Link URL', exact: true })
				await expect(input).toBeFocused()
				await expect(input).toBeInViewport()
				const before = await input.boundingBox()
				assert(before && Math.abs(before.y - anchor.y) < 200)
				assert(before.x >= 0 && before.x + before.width <= width + 1)
				await shot(startScrolled ? 'link-control-open-after-scrolling' : 'link-control-open-near-its-trigger')
				const scrolled = await scroll(legacy ? 300 : startScrolled ? 72 : 145)
				assert(scrolled >= 60)
				if (legacy) {
					await expect.poll(async () => Math.abs((await input.boundingBox()).y - before.y)).toBeGreaterThan(50)
					await expect.poll(async () => Math.abs((await input.boundingBox()).y - (anchor.y - scrolled))).toBeLessThan(200)
				} else {
					await expect.poll(async () => Math.abs((await input.boundingBox()).y - (before.y - scrolled))).toBeLessThan(12)
				}
				await expect(input).toBeFocused()
				const address = 'https://link-fixture.invalid/selected'
				await input.fill(address)
				await input.press('Enter')
				await expect(editor.getByRole('link', { name: selected })).toHaveAttribute('href', address)
				assert.deepEqual(writes, [])
				const saved = p.waitForResponse((response) => requestMatches(response.request()))
				await press(button(area, legacy ? 'Save' : 'Save description'))
				assert((await saved).ok())
				assert.match((await read(endpoint)).description, /href="https:\/\/link-fixture\.invalid\/selected"[^>]*>Accessible selected words<\/a>/)
				assert.equal(writes.length, 1)
				p.off('request', onrequest)
				console.log(version, width, startScrolled ? 'previously scrolled' : 'initial', 'link field stays anchored and focused while scrolling, then saves only selected text once PASS')
			}
		} finally {
			await owner.ctx.close()
		}
	}
}
