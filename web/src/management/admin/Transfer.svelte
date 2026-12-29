<script lang="ts">
	import { localize } from '../../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import * as sdk from '@sdk/sdk.gen'
	import type { Project, AdminUser } from '@sdk/types.gen'
	import { onMount } from 'svelte'
	import { adminFailure, users, canTransfer, freshUser, freshProject } from './service'
	import { check, type PanelProps } from '../access'
	import Pager from '../Pager.svelte'
	let {
		session,
		lang,
		project,
		close,
	}: Pick<PanelProps, 'session' | 'lang'> & { project: Project; close: (done?: string) => void } = $props()
	let dialog: HTMLDialogElement
	let zh = $derived(lang === 'zh-CN'),
		q = $state(''),
		page = $state(1),
		query = $state(''),
		target = $state.raw<AdminUser>(),
		confirm = $state(''),
		busy = $state(false),
		error = $state('')
	const ctl = new AbortController()
	onMount(() => {
		dialog.showModal()
		return () => {
			ctl.abort()
			dialog.close()
		}
	})
	const list = createQuery(() => users(session, page, query, !!query && !target))
	async function transfer(e: SubmitEvent) {
		e.preventDefault()
		if (
			!target ||
			!canTransfer(target, project.owner?.id) ||
			!target.username ||
			target.username !== confirm ||
			busy
		)
			return
		busy = true
		error = ''
		const signal = ctl.signal
		try {
			const owner_id = await freshUser(session, target, signal)
			const id = await freshProject(session, project, signal)
			const body = { owner_id, expected_owner_id: project.owner?.id }
			await sdk.adminProjectsPatchOwner({ client: session.client, signal, path: { id }, body })
			check(session, signal)
			close(project.title + ' → @' + target.username)
			for (const key of [
				'projects',
				'board',
				'views',
				'project',
				'history',
				'calendar-tasks',
				'upcoming',
				'task',
			])
				void session.cache.invalidateQueries({ queryKey: [key] })
		} catch (e) {
			error = adminFailure(e, zh)
		} finally {
			busy = false
		}
	}
</script>

<dialog
	class="mg-modal"
	aria-labelledby="transfer-project"
	bind:this={dialog}
	oncancel={(e) => {
		e.preventDefault()
		if (!busy) close()
	}}
>
	<div class="mg-stack">
		<h2 id="transfer-project">{zh ? '转交项目' : 'Transfer'} · {project.title} #{project.id}</h2>
		{#if target}
			<form class="mg-stack" onsubmit={transfer} autocomplete="off">
				<p class="mg-caution">
					{zh
						? '原所有者若不再有其他授权，可能失去项目及下级内容的访问权。下级项目保留各自的所有者。'
						: 'The former owner may lose access to this project and its children without another grant. Child project ownership stays unchanged.'}
				</p>
				<p>
					{project.owner ? '@' + project.owner.username : '—'} →
					<strong>@{target.username} · #{target.id}</strong>
				</p>
				<label>
					{zh ? '输入新所有者的用户名确认' : 'Enter the new owner’s username'}<input
						bind:value={confirm}
						disabled={busy}
						required
						autocapitalize="off"
						spellcheck="false"
					/>
				</label>
				{#if error}<p class="mg-error" role="alert">{error}</p>{/if}
				<div class="mg-actions">
					<button
						type="button"
						class="action"
						disabled={busy}
						onclick={() => {
							target = undefined
							confirm = ''
							error = ''
						}}
					>
						{zh ? '重新选择' : 'Choose another'}
					</button>
					<button class="action primary" disabled={!confirm || confirm !== target.username || busy}>
						{zh ? '确认转交' : 'Confirm transfer'}
					</button>
				</div>
			</form>
		{:else}
			<form
				class="mg-line"
				onsubmit={(e) => {
					e.preventDefault()
					query = q.trim()
					page = 1
				}}
			>
				<label>
					{zh ? '输入用户名或邮箱查找接收者' : 'Search recipients by username or email'}<input
						type="search"
						bind:value={q}
						maxlength="250"
						required
					/>
				</label>
				<button class="action" disabled={!q.trim()}>{zh ? '搜索' : 'Search'}</button>
			</form>
			{#if query}
				{#if list.isError}<p class="mg-error" role="alert">{adminFailure(list.error, zh)}</p>
				{:else if list.data}
					<div class="mg-items">
						{#each (list.data.items ?? []).filter( (row) => canTransfer(row, project.owner?.id) ) as row (row.id)}
							<article class="mg-line">
								<span>@{row.username} · #{row.id}<br /><small>{row.email ?? ''}</small></span><button
									class="action solid"
									onclick={() => (target = row)}
								>
									{zh ? '选择' : 'Choose'}
								</button>
							</article>
						{:else}<article>
								{zh ? '本页没有可接收该项目的活跃成员。' : 'No eligible active recipient on this page.'}
							</article>{/each}
					</div>
					<Pager {page} {zh} total={list.data.total} pages={list.data.total_pages} go={(n) => (page = n)} />
				{:else}<p role="status">{zh ? '正在查找接收者…' : 'Searching recipients…'}</p>{/if}
			{/if}
		{/if}
		<button class="action" disabled={busy} onclick={() => close()}>{localize('misc.cancel', zh ? '取消' : 'Cancel')}</button>
	</div>
</dialog>
