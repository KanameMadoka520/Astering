<script lang="ts">
	import { openView } from '../core/viewLoader'
	import { createQuery } from '@tanstack/svelte-query'
	import { ArrowLeft, ShieldCheck, LockKeyhole } from '@lucide/svelte'
	import { access, destinations, pageAt, type Page, type Props } from './access'
	import { message } from '../settings/service'
	import Accounts from './Accounts.svelte'
	import Outgoing from './Outgoing.svelte'
	import Deletion from './Deletion.svelte'
	import './panels.css'
	let { session, lang, nav }: Props = $props()
	let zh = $derived(lang === 'zh-CN'),
		page = $derived(pageAt(nav.url))
	const rights = createQuery(() => {
		const check = access(session)
		return {
			...check,
			...(page === 'usage' ? ({ networkMode: 'online', refetchOnReconnect: 'always' } as const) : {}),
			queryKey: [...check.queryKey, page],
		}
	})
	let blocked = $state<Page>()
	let checking = $derived(!session.guest && !rights.isFetchedAfterMount)
	let links = $derived(
		destinations(zh, !checking && !rights.isError && blocked !== page ? rights.data : undefined),
	)
	let current = $derived(links.find((item) => item.key === page))
	let permit = $derived(rights.data?.id === session.user.id && !rights.isError && !session.guest && !!current)
	let confirmation = $state('')
	let viewport = $state<HTMLDivElement>()
	function denied() {
		if (session.signal.aborted) return
		blocked = page
		session.cache.removeQueries({ queryKey: access(session, true).queryKey, type: 'inactive' })
	}
	async function retry() {
		const requested = page
		const owner = session
		const result = await rights.refetch({ cancelRefetch: requested !== 'usage' })
		// Revocation can tear down the entire shell while this read is pending.
		if (owner.signal.aborted || owner !== session || page !== requested) return false
		if (!result.isSuccess || result.data.id !== owner.user.id) return false
		blocked = undefined
		return requested === 'usage' && result.data.usage
	}
	$effect(() => {
		if (page) viewport?.scrollTo({ top: 0, behavior: 'instant' })
	})
	$effect(() => {
		const url = nav.url
		if (page === 'deletion' && url.hash.startsWith('#accountDeletionConfirm=')) {
			const raw = new URLSearchParams(url.hash.slice(1)).get('accountDeletionConfirm')
			confirmation = raw && /^[a-zA-Z0-9._-]{1,512}$/.test(raw) ? raw : '!'
			nav.go('/user/settings/deletion', true)
		} else if (page !== 'deletion') confirmation = ''
	})
	function go(event: MouseEvent & { currentTarget: HTMLAnchorElement }) {
		if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.button !== 0) return
		event.preventDefault()
		nav.go(event.currentTarget.href)
	}
</script>

<div class="mg-console" bind:this={viewport}>
	<header class="mg-top">
		<div class="mg-id">
			<a href="/user/settings/general" onclick={go}><ArrowLeft size={15} />{zh ? '个人设置' : 'Settings'}</a>
			<small class="digits">{page === 'deletion' ? 'ID / 08' : 'SYS / ACCESS'}</small>
		</div>
		<div class="mg-title">
			<h1>{current?.label ?? (zh ? '站点与账号' : 'Site & account')}</h1>
			{#if permit}<span><ShieldCheck size={16} /> @{session.user.username}</span>{/if}
		</div>
		{#if permit && links.length > 1 && page !== 'deletion'}
			<nav aria-label={zh ? '管理栏目' : 'Administration'}>
				{#each links as item}
					{#if item.key !== 'deletion'}<a
							onclick={go}
							aria-current={page === item.key ? 'page' : undefined}
							href={item.href}
						>
							{item.label}
						</a>{/if}
				{/each}
			</nav>
		{/if}
	</header>
	{#if checking}<p role="status">{zh ? '正在核对站点权限…' : 'Checking access…'}</p>
	{:else if !permit}
		<div class="mg-block mg-stack">
			<LockKeyhole size={26} />
			<p role="alert">
				{rights.isError
					? message(rights.error, zh)
					: rights.data?.incomplete
						? zh
							? '部分权限暂时无法核对，请重试。'
							: 'Could not check every permission. Try again.'
						: zh
							? '此账号不能使用这个功能，或站点尚未启用。'
							: 'This feature is unavailable for this account or site.'}
			</p>
			{#if !session.guest}<button class="action" onclick={retry} disabled={rights.isFetching}>
					{zh ? '重新检查' : 'Check again'}
				</button>{/if}
		</div>
	{:else}
		{#key page}
			{#if page === 'mail'}<Outgoing {session} {lang} {nav} />
			{:else if page === 'deletion'}<Deletion {session} {lang} {nav} bind:confirmation />
			{:else if page === 'accounts' || page === 'usage'}<Accounts
					{session}
					{lang}
					managed={page === 'accounts'}
					checking={rights.isFetching}
					checkUsage={retry}
					{denied}
				/>
			{:else if page}
				{#await openView('management/admin/Directory', () => import('./admin/Directory.svelte'))}
					<p role="status">{zh ? '正在读取站点管理界面…' : 'Loading site controls…'}</p>
				{:then panel}
					<panel.default {page} {session} {nav} {lang} />
				{:catch}
					<p role="alert" class="mg-error">
						{zh ? '无法加载站点管理界面，请刷新页面。' : 'Could not load site controls. Reload this page.'}
					</p>
				{/await}
			{/if}
		{/key}
	{/if}
</div>
