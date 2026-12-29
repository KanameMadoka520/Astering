<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onDestroy, tick } from 'svelte'
	import { Pencil, Plus, Trash2 } from '@lucide/svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { voiceAliases, voiceAliasesSave } from '@sdk/sdk.gen'
	import type { Project, VoiceAliasBook, VoiceAlias } from '@sdk/types.gen'
	import { Failure, type Session } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import { validPhrase, samePhrase, places, safeAlias } from './language/aliases'
	import { datedRoute, isDestination, simpleRoute } from './language/destinations'
	import { pages } from './labels'
	import { link } from './commands'
	let {
		session,
		nav,
		zh,
		book,
		update,
		signal,
	}: {
		session: Session
		nav: Navigation
		zh: boolean
		book?: VoiceAliasBook
		update: (book: VoiceAliasBook) => void
		signal: AbortSignal
	} = $props()
	const lifetime = new AbortController()
	onDestroy(() => lifetime.abort())
	let phrase = $state(''),
		saving = $state(false),
		checking = $state(false),
		outdated = $state(false),
		error = $state(''),
		target = $state('')
	let editing = $state.raw<VoiceAlias>()
	let removing = $state.raw<{ item: VoiceAlias; revision: number }>()
	let input = $state<HTMLInputElement>()
	let cancelRemoval = $state<HTMLButtonElement>()
	let aliases = $derived(book?.aliases ?? [])
	let revision = $derived(book?.revision ?? 0)
	const projects = createQuery<Project[]>(() => ({ queryKey: ['projects'], enabled: false }))

	function active(owner: Session, request: AbortSignal) {
		return owner === session && !request.aborted
	}
	async function verifyBook(force = false) {
		if ((!force && book && !outdated) || checking) return
		const owner = session
		const request = AbortSignal.any([signal, owner.signal, lifetime.signal])
		checking = true
		error = ''
		try {
			const { data } = await voiceAliases({ client: owner.client, signal: request, cache: 'no-store' })
			if (!active(owner, request)) return
			update(data)
			outdated = false
			return true
		} catch {
			if (active(owner, request)) error = zh ? '未能读取快捷口令。' : 'Could not load shortcuts.'
		} finally {
			checking = false
		}
	}

	let current = $derived.by((): VoiceAlias | undefined => {
		const route = nav.current
		if (route.task) return { page: 'task', resource_id: route.task }
		const article = Number(/^\/notes\/(\d+)/.exec(nav.url.pathname)?.[1])
		if (article) return { page: 'note', resource_id: article }
		if (route.project && route.project > 0) {
			const resource_id = route.project
			if (route.name === 'versions') return { page: 'versions', resource_id }
			if (route.name === 'share') return { page: 'projectSharing', resource_id }
			if (route.name === 'background') return { page: 'projectBackground', resource_id }
			if (route.name !== 'project') return
			if (route.view) {
				const project = projects.data?.find((item) => item.id === resource_id)
				const kind = project?.views?.find((view) => view.id === route.view)?.view_kind
				if (kind === 'kanban') return { page: 'board', resource_id }
				if (kind === 'list' || kind === 'table' || kind === 'gantt') return { page: kind, resource_id }
				return
			}
			return { page: 'project', resource_id }
		}
		const space = Number(/^\/compass\/spaces\/(\d+)/.exec(nav.url.pathname)?.[1])
		if (space) return { page: 'compass', resource_id: space }
	})
	const supported = places.filter((p) => {
		const route = p === 'calendar' ? datedRoute({ page: p }) : simpleRoute(p)
		return (
			route && link(route) && !['aronaPreferences', 'mcp', 'roles', 'today', 'overdue', 'open'].includes(p)
		)
	})
	function site(a: VoiceAlias) {
		return (
			(isDestination(a.page) ? pages[a.page][zh ? 0 : 1] : a.page) +
			(a.resource_id ? ' #' + a.resource_id : '')
		)
	}
	function sameEntry(a: VoiceAlias, b: VoiceAlias) {
		return a.phrase === b.phrase && a.page === b.page && a.resource_id === b.resource_id
	}
	let waitsForView = $derived(
		nav.current.name === 'project' && (nav.current.project ?? 0) > 0 && !!nav.current.view && !current,
	)
	let formTarget = $derived(target || (current || waitsForView ? 'current' : 'home'))
	let destination = $derived(
		formTarget === 'current' ? current : formTarget === 'keep' ? editing : { page: formTarget },
	)
	let editIndex = $derived(editing ? aliases.findIndex((item) => sameEntry(item, editing!)) : -1)
	let conflicted = $derived(!!editing && editIndex < 0)
	let duplicate = $derived(
		aliases.some((item, index) => index !== editIndex && samePhrase(item.phrase ?? '', phrase)),
	)
	let locked = $derived(saving || checking || outdated)
	let valid = $derived(!conflicted && !duplicate && validPhrase(phrase) && !!destination)

	function resetForm() {
		editing = undefined
		phrase = ''
		target = ''
	}
	async function edit(item: VoiceAlias) {
		if (locked) return
		editing = item
		phrase = item.phrase ?? ''
		target = 'keep'
		removing = undefined
		error = ''
		await tick()
		input?.focus()
	}
	async function remove(item: VoiceAlias) {
		if (locked || (editing && sameEntry(item, editing))) return
		if (!removing || !sameEntry(removing.item, item) || removing.revision !== revision) {
			removing = { item, revision }
			await tick()
			cancelRemoval?.focus()
			return
		}
		removing = undefined
		if (aliases.some((entry) => sameEntry(item, entry)))
			await save(
				aliases.filter((entry) => !sameEntry(item, entry)),
				false,
			)
	}
	async function submit() {
		if (locked || !valid || (!editing && aliases.length >= 48)) return
		const entry = { ...destination, phrase: phrase.trim() }
		if (!safeAlias(entry)) return
		const next = aliases.slice()
		if (editing) next[editIndex] = entry
		else next.push(entry)
		await save(next, true)
	}
	async function save(next: VoiceAlias[], changedForm: boolean) {
		if (locked || !book) return
		const owner = session
		const request = AbortSignal.any([signal, owner.signal, lifetime.signal])
		saving = true
		error = ''
		try {
			const { data } = await voiceAliasesSave({
				client: owner.client,
				body: { revision, aliases: next },
				signal: request,
			})
			if (!active(owner, request)) return
			update(data)
			if (changedForm) resetForm()
		} catch (cause) {
			if (!active(owner, request)) return
			const status = cause instanceof Failure ? cause.status : undefined
			if (status === 409 || !status || status === 408 || status >= 500) {
				outdated = true
				removing = undefined
				if (status === 409 && (await verifyBook(true)) && active(owner, request)) {
					error = zh
						? '快捷口令已在另一个会话中更新。请核对后重试。'
						: 'Shortcuts changed in another session. Review them and try again.'
				} else if (active(owner, request)) {
					error = zh
						? '请重新读取快捷口令，核对保存结果后再试。'
						: 'Reload shortcuts to check the result before trying again.'
				}
			} else error = zh ? '未保存，请重试。' : 'Could not save. Try again.'
		} finally {
			saving = false
		}
	}
</script>

<details
	ontoggle={(event) => {
		if (event.currentTarget.open) void verifyBook()
	}}
>
	<summary>{zh ? '我的快捷口令' : 'My shortcuts'} · {aliases.length}/48</summary>
	{#if (!book || outdated) && error}
		<button class="action" disabled={saving || checking} onclick={() => verifyBook(true)}>
			{zh ? '重新读取' : 'Reload shortcuts'}
		</button>
	{:else if !book}
		<small role="status">{zh ? '正在读取快捷口令…' : 'Loading shortcuts…'}</small>
	{/if}
	{#if error}<p role="alert">{error}</p>{/if}
	{#if book && (aliases.length < 48 || editing)}
		<form
			onsubmit={(e) => {
				e.preventDefault()
				void submit()
			}}
		>
			<select
				aria-label={zh ? '目的地' : 'Destination'}
				value={formTarget}
				onchange={(e) => (target = e.currentTarget.value)}
				disabled={locked}
			>
				{#if editing}<option value="keep">{zh ? '保留' : 'Keep'} · {site(editing)}</option>{/if}
				{#if current}<option value="current">
						{zh ? '当前页面' : 'Current page'} · {site(current)}
					</option>
				{:else if waitsForView}
					<option value="current" disabled>{zh ? '当前视图暂不可用' : 'Current view unavailable'}</option>
				{/if}
				{#each supported as p}<option value={p}>{pages[p][zh ? 0 : 1]}</option>{/each}
			</select>
			<div class="v-line">
				<input
					aria-label={zh ? '快捷口令' : 'Shortcut'}
					disabled={saving || checking}
					placeholder={zh ? '例如：周会资料' : 'For example, Weekly meeting'}
					maxlength="48"
					autocomplete="off"
					bind:this={input}
					bind:value={phrase}
				/>
				{#if editing}<button type="button" class="action" disabled={saving} onclick={resetForm}>
						{localize('misc.cancel', zh ? '取消' : 'Cancel')}
					</button>{/if}
				<button class="action" disabled={locked || !valid}>
					{#if !editing}<Plus size={16} />{/if}{editing ? (localize('misc.save', zh ? '保存' : 'Save')) : zh ? '添加' : 'Add'}
				</button>
			</div>
		</form>
		<small>
			{conflicted
				? zh
					? '要编辑的口令已改变。请核对列表后重新选择。'
					: 'The shortcut you were editing changed. Review the list and choose it again.'
				: duplicate
					? zh
						? '口令已存在'
						: 'Shortcut already in use'
					: zh
						? '使用 2–48 个文字或数字，避开已有操作。'
						: 'Use 2–48 letters or digits. Avoid existing commands.'}
		</small>
	{/if}
	<ul>
		{#each aliases as item (item.phrase)}
			<li data-voice-alias-item>
				<div class="name"><strong>{item.phrase}</strong><small>{site(item)}</small></div>
				<div class="shortcut-actions">
					{#if removing?.revision === revision && sameEntry(removing.item, item)}
						<button
							type="button"
							class="action"
							disabled={locked}
							bind:this={cancelRemoval}
							onclick={() => (removing = undefined)}
						>
							{localize('misc.cancel', zh ? '取消' : 'Cancel')}
						</button>
						<button type="button" class="action" disabled={locked} onclick={() => remove(item)}>
							{zh ? '确认删除' : 'Confirm removal'}
						</button>
					{:else}
						<button
							type="button"
							class="icon-key"
							disabled={locked}
							aria-label={(zh ? '编辑口令 ' : 'Edit shortcut ') + item.phrase}
							onclick={() => edit(item)}
						>
							<Pencil size={16} />
						</button>
						<button
							type="button"
							class="icon-key"
							disabled={locked || (!!editing && sameEntry(editing, item))}
							aria-label={(zh ? '删除口令 ' : 'Remove shortcut ') + item.phrase}
							onclick={() => remove(item)}
						>
							<Trash2 size={16} />
						</button>
					{/if}
				</div>
			</li>
		{/each}
	</ul>
</details>

<style>
	ul {
		display: grid;
		list-style: none;
		padding: 0;
		margin: 0;
	}
	li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		border-top: 1px solid var(--line);
		padding-block: 4px;
	}
	li .name {
		flex: 1 1 7ch;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	li .name small {
		display: block;
	}
	.shortcut-actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		max-width: 100%;
		gap: 6px;
	}
	li .shortcut-actions > button {
		width: auto;
		border: 1px solid var(--line);
	}
	li .shortcut-actions > button,
	form button {
		min-block-size: 44px;
	}
	li .shortcut-actions > .icon-key {
		min-inline-size: 44px;
		justify-content: center;
	}
	form .v-line {
		flex-wrap: wrap;
	}
	form input {
		min-width: min(100%, 12ch);
	}
</style>
