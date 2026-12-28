<script lang="ts">
	import { Trash2, Plus } from '@lucide/svelte'
	import { voiceAliases, voiceAliasesSave } from '@sdk/sdk.gen'
	import type { VoiceAliasBook, VoiceAlias } from '@sdk/types.gen'
	import { Failure, type Session } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import { validPhrase, samePhrase, places, safeAlias } from './language/aliases'
	import { isDestination } from './language/destinations'
	import { pages } from './labels'
	import { link } from './commands'
	import { simpleRoute } from './language/destinations'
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
	let phrase = $state(''),
		saving = $state(false),
		error = $state(''),
		target = $state('current')
	let aliases = $derived(book?.aliases ?? [])
	let checking = $state(false)
	async function verifyBook() {
		// An empty list can still have a nonzero revision after a removal.
		// Load that revision only when the editor is actually opened.
		if (book || checking) return
		checking = true
		error = ''
		try {
			const { data } = await voiceAliases({ client: session.client, signal })
			signal.throwIfAborted()
			update(data)
		} catch {
			if (!signal.aborted) error = zh ? '未能读取快捷口令。' : 'Could not load shortcuts.'
		} finally {
			checking = false
		}
	}
	let current = $derived.by((): VoiceAlias | undefined => {
		const id = nav.current.task
		if (id) return { page: 'task', resource_id: id }
		const article = Number(/^\/notes\/(\d+)/.exec(nav.url.pathname)?.[1])
		if (article) return { page: 'note', resource_id: article }
		if (nav.current.project) return { page: 'project', resource_id: nav.current.project }
		const space = Number(/^\/compass\/spaces\/(\d+)/.exec(nav.url.pathname)?.[1])
		if (space) return { page: 'compass', resource_id: space }
	})
	const supported = places.filter((p) => {
		const route = simpleRoute(p)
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
	let duplicate = $derived(aliases.some((a) => samePhrase(a.phrase ?? '', phrase)))
	let valid = $derived(!duplicate && validPhrase(phrase) && (target !== 'current' || current))
	async function save(remove?: number) {
		if (saving || !book) return
		const next = aliases.slice()
		if (remove === undefined) {
			const entry = { phrase: phrase.trim(), ...(target === 'current' ? current : { page: target }) }
			if (!valid || !safeAlias(entry)) return
			next.push(entry)
		} else next.splice(remove, 1)
		saving = true
		error = ''
		try {
			const { data } = await voiceAliasesSave({
				client: session.client,
				body: { revision: book.revision ?? 0, aliases: next },
				signal,
			})
			signal.throwIfAborted()
			update(data)
			if (remove === undefined) phrase = ''
		} catch (e) {
			if (signal.aborted) return
			if (e instanceof Failure && e.status === 409) {
				try {
					const { data } = await voiceAliases({ client: session.client, signal })
					signal.throwIfAborted()
					update(data)
					error = zh
						? '快捷口令已在另一个会话中更新。请核对后重试。'
						: 'Shortcuts changed in another session. Review them and try again.'
				} catch {
					if (!signal.aborted)
						error = zh ? '未能读取最新的快捷口令，请重试。' : 'Could not refresh shortcuts. Try again.'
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
	{#if !book}
		{#if error}
			<button class="action" onclick={verifyBook}>{zh ? '重试' : 'Retry'}</button>
		{:else}
			<small role="status">{zh ? '正在读取快捷口令…' : 'Loading shortcuts…'}</small>
		{/if}
	{/if}
	{#each aliases as item, i (i)}
		<div class="v-line">
			<strong>{item.phrase}</strong><small>{site(item)}</small>
			<button
				class="icon-key"
				disabled={saving}
				aria-label={(zh ? '删除口令 ' : 'Remove shortcut ') + item.phrase}
				onclick={() => save(i)}
			>
				<Trash2 size={16} />
			</button>
		</div>
	{/each}
	{#if book && aliases.length < 48}
		<form
			onsubmit={(e) => {
				e.preventDefault()
				void save()
			}}
		>
			<select aria-label={zh ? '目的地' : 'Destination'} bind:value={target} disabled={saving}>
				<option value="current" disabled={!current}>
					{current ? site(current) : zh ? '选择目的地' : 'Choose a destination'}
				</option>
				{#each supported as p}<option value={p}>{pages[p][zh ? 0 : 1]}</option>{/each}
			</select>
			<div class="v-line">
				<input
					aria-label={zh ? '快捷口令' : 'Shortcut'}
					disabled={saving}
					placeholder={zh ? '例如：周会资料' : 'For example, Weekly meeting'}
					maxlength="48"
					bind:value={phrase}
				/>
				<button class="action" disabled={saving || !valid}><Plus size={16} />{zh ? '添加' : 'Add'}</button>
			</div>
		</form>
		<small>
			{duplicate
				? zh
					? '口令已存在'
					: 'Shortcut already in use'
				: zh
					? '使用 2–48 个文字或数字，避开已有操作。'
					: 'Use 2–48 letters or digits. Avoid existing commands.'}
		</small>
	{/if}
	{#if error}<p role="alert">{error}</p>{/if}
</details>
