import assert from 'node:assert/strict'

export async function descriptionFlows({
	actor,
	project,
	openPage,
	taskPath,
	taskChange,
	legacy,
	version,
	base,
	api,
	expect,
}) {
	const width = Number(process.env.APP_FOLLOW_WIDTH)
	assert([1440, 390].includes(width))
	const owner = await actor(width, 'reader')
	const { p, ctx, read, create, press, shot } = owner
	const { path } = await project(owner, 'Repeat editing a release note')
	const task = await create(path + '/tasks', {
		title: 'Release notes',
		description: '<p>Original description</p>',
	})
	const endpoint = taskPath(task)
	const description = (page) =>
		legacy
			? page.locator('.task-view .details.content.description')
			: page.getByRole('region', { name: 'Description', exact: true })
	const area = description(p)
	const edit = legacy
		? area.locator('.tiptap button.done-edit')
		: area.getByRole('button', { name: 'Edit description', exact: true })
	const editor = legacy
		? area.locator('.tiptap__editor .ProseMirror[contenteditable="true"]')
		: area.getByRole('textbox', { name: 'Task description', exact: true })
	const save = legacy
		? area.getByRole('button', { name: 'Save', exact: true })
		: area.getByRole('button', { name: 'Save description', exact: true })
	const done = area.getByRole('button', { name: 'Done', exact: true })
	const pageErrors = []
	p.on('pageerror', (error) => {
		if (!/dynamically imported module|module script|stylesheet/i.test(error.message))
			pageErrors.push(error.name)
	})
	p.on('console', (message) => {
		if (message.type() === 'error' && /insertBefore|Cannot read properties of null/.test(message.text()))
			pageErrors.push('editor DOM error')
	})
	const writes = []
	let offlineWrite = false
	await p.route(api + endpoint, (route) => {
		if (route.request().method() !== 'PATCH') return route.fallback()
		writes.push({ body: route.request().postDataJSON(), blocked: offlineWrite })
		return offlineWrite ? route.abort('internetdisconnected') : route.fallback()
	})
	try {
		await openPage(p, base + endpoint, edit)
		await expect(area).toContainText('Original description')
		await edit.press('ControlOrMeta+s')
		const clean = legacy
			? p.locator('.global-notification').getByText('All changes are already saved.', { exact: true })
			: area.getByRole('status').filter({ hasText: 'No unsaved description changes.' })
		const announced = await clean.waitFor({ state: 'visible', timeout: 2000 }).then(
			() => true,
			() => false,
		)
		assert.deepEqual(writes, [])
		await shot('clean-shortcut-does-not-write')
		let before = 'Original description'
		for (const index of [1, 2, 3]) {
			await press(edit)
			if (index === 1 && !legacy) {
				await editor.press('ControlOrMeta+s')
				if (announced) await expect(clean).toBeVisible()
				assert.deepEqual(writes, [])
			}
			const body = `Reviewed paragraph ${index}`
			await editor.fill(body)
			const saved = taskChange(p, endpoint)
			await press(save)
			assert((await saved).ok())
			if (!legacy) {
				await expect(area.getByText('Saved', { exact: true })).toBeVisible()
				await press(done)
			}
			assert.match((await read(endpoint)).description, new RegExp(body))
			await expect(edit).toBeVisible()
			await expect(area).not.toContainText(before)
			before = body
		}
		assert.equal(writes.length, 3)
		await press(edit)
		await editor.fill('Written by the save shortcut')
		if (!legacy) {
			await editor.dispatchEvent('compositionstart')
			await editor.press('ControlOrMeta+s')
			await editor.press('Escape')
			await expect(editor).toHaveText('Written by the save shortcut')
			assert.equal(writes.length, 3)
			await editor.dispatchEvent('compositionend')
			await press(area.getByRole('button', { name: 'Link', exact: true }))
			const link = area.getByRole('textbox', { name: 'Link URL', exact: true })
			await link.press('ControlOrMeta+s')
			await expect(link).toBeFocused()
			assert.equal(writes.length, 3)
			await link.press('Escape')
			await expect(editor).toBeFocused()
			console.log(
				version,
				width,
				'composition and nested link field retain control without submitting the description PASS',
			)
		}
		const shortcutSave = taskChange(p, endpoint)
		await editor.press('ControlOrMeta+s')
		assert((await shortcutSave).ok())
		assert.match((await read(endpoint)).description, /Written by the save shortcut/)
		assert.equal(writes.length, 4)
		if (!legacy) {
			await expect(area.getByText('Saved', { exact: true })).toBeVisible()
			await press(done)
		} else await openPage(p, base + endpoint, edit)

		await press(edit)
		await editor.fill('Discard without an autosave')
		await editor.press('Escape')
		if (!legacy) await press(area.getByRole('button', { name: 'Discard draft', exact: true }))
		await expect(edit).toBeVisible()
		await p.waitForTimeout(6000)
		assert.equal(writes.length, 4)
		assert.match((await read(endpoint)).description, /Written by the save shortcut/)

		await create(path + '/users', { username: 'editor', permission: 1 })
		await press(edit)
		await editor.fill('Private unsubmitted draft in this browser')
		offlineWrite = true
		await p.evaluate(() => {
			Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
			Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
			document.dispatchEvent(new Event('visibilitychange'))
		})
		await expect.poll(() => writes.filter(({ blocked }) => blocked).length).toBe(1)
		await p.evaluate(() => {
			delete document.visibilityState
			delete document.hidden
		})
		const leave = (dialog) => (dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss())
		p.on('dialog', leave)
		try {
			await p.reload()
		} finally {
			p.off('dialog', leave)
		}
		const local = legacy
			? area.getByText(/unsaved version of this description/)
			: area.getByText('A draft is available on this device', { exact: true })
		const recovery = p.getByRole('button', { name: /^(Reload this page|Reload page)$/ })
		await expect(local.or(recovery).first()).toBeVisible()
		if (await recovery.isVisible()) {
			console.log(version, width, 'asset recovery offered after reload, explicitly retry once')
			await recovery.click()
		}
		await expect(local).toBeVisible()
		assert.match((await read(endpoint)).description, /Written by the save shortcut/)
		const { origins } = await ctx.storageState()
		const sharedDrafts = origins.map(({ origin, localStorage }) => ({
			origin,
			localStorage: localStorage.filter(({ name }) => /^editorDraft-v2:|^draftLease-v1:/.test(name)),
		}))
		assert(
			sharedDrafts.some(({ localStorage }) =>
				localStorage.some(({ value }) => value.includes('Private unsubmitted draft in this browser')),
			),
		)
		const another = await actor(width, 'editor', 'UTC', { cookies: [], origins: sharedDrafts })
		try {
			const otherArea = description(another.p)
			await openPage(another.p, base + endpoint, otherArea)
			await expect(otherArea).toContainText('Written by the save shortcut')
			await expect(otherArea).not.toContainText(
				/Private unsubmitted draft|A draft is available on this device|unsaved version of this description/,
			)
			await another.shot('same-device-store-other-account-does-not-recover-draft')
		} finally {
			await another.ctx.close()
		}
		offlineWrite = false
		const reviewed = legacy
			? area.getByRole('button', { name: 'Restore and save', exact: true })
			: area.getByRole('button', { name: 'Review draft', exact: true })
		if (!legacy) {
			await press(reviewed)
			await expect(editor).toHaveText('Private unsubmitted draft in this browser')
			assert.equal(writes.filter(({ blocked }) => !blocked).length, 4)
			await shot('compare-before-manual-draft-save')
		}
		const restored = taskChange(p, endpoint)
		await press(legacy ? reviewed : save)
		assert((await restored).ok())
		assert.match((await read(endpoint)).description, /Private unsubmitted draft in this browser/)
		assert.equal(writes.filter(({ blocked }) => !blocked).length, 5)
		assert.deepEqual(pageErrors, [])
		console.log(
			version,
			width,
			'three save and reopen cycles without DOM errors, exact shortcut save, discard without delayed write, same-account refresh recovers only after explicit save',
		)
		assert(announced, 'Clean shortcut did not announce the absence of changes')
		console.log(version, width, 'clean shortcut announces no unsaved changes without writing PASS')
	} finally {
		await ctx.close()
	}
}
