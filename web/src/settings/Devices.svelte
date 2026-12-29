<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { onMount, tick } from 'svelte'
	import { Laptop, Smartphone, RefreshCw, LogOut } from '@lucide/svelte'
	import type { Context } from './model'
	import { devices, message, revoke, type Device } from './service'
	import Pager from '../sharing/Pager.svelte'
	import Modal from '../drive/Modal.svelte'
	import { zoneFor } from '../history/dates'
	import { formatDate } from '../drive/model'
	import { pageNumber, reconcilePage, showPage } from '../core/pageNumber'
	import { sessionDevice } from './sessionDevice'
	let { nav, session, lang }: Pick<Context, 'nav' | 'session' | 'lang'> = $props()
	let zh = $derived(lang === 'zh-CN'),
		zone = $derived(zoneFor(session.user.settings?.timezone))
	let page = $derived(pageNumber(nav.url.searchParams.get('page')))
	let selected = $state.raw<Device>(),
		busy = $state(false),
		issue = $state(''),
		status = $state('')
	const query = createQuery(() => devices(session, page))
	const life = new AbortController()
	let opener: HTMLButtonElement | undefined
	$effect(() => {
		if (!busy && !selected && query.isSuccess && !query.isFetching) reconcilePage(nav, query.data.pages)
	})
	onMount(() => {
		const off = nav.guard(() => !busy)
		return () => {
			off()
			life.abort()
		}
	})
	function close() {
		if (!busy) {
			selected = undefined
			issue = ''
			const target = opener
			opener = undefined
			void tick().then(() => {
				if (!life.signal.aborted && target?.isConnected && document.activeElement === document.body)
					target.focus({ preventScroll: true })
			})
		}
	}
	async function signout() {
		if (busy || !selected || selected.current) return
		busy = true
		issue = ''
		try {
			await revoke(session, selected.id, life.signal)
			if (life.signal.aborted) return
			selected = undefined
			status = zh ? '该登录已撤销。' : 'Session revoked.'
		} catch (e) {
			if (!life.signal.aborted) issue = message(e, zh)
		} finally {
			busy = false
		}
	}
</script>

<section>
	<div class="row">
		<h3>
			{localize('user.settings.sessions.title', zh ? '登录设备' : 'Active sessions')} · {query.data?.total ??
				'—'}
		</h3>
		<button
			class="icon-key"
			disabled={query.isFetching || busy}
			aria-label={zh ? '刷新设备' : 'Refresh sessions'}
			onclick={() => {
				status = ''
				void query.refetch()
			}}
		>
			<RefreshCw size={17} />
		</button>
	</div>
	<p>
		{zh
			? '每次登录会创建一条记录，同一台设备可能出现多次。撤销某条登录只会让该次登录失效。'
			: 'Every sign-in creates a session. A device may appear several times. Revoking a session ends that sign-in only.'}
	</p>
	{#if status}<p role="status">{status}</p>{/if}
	{#if query.isError}<p class="issue" role="alert">{message(query.error, zh)}</p>
	{:else if query.isPending}<p role="status">
			{localize('misc.loading', zh ? '正在读取登录设备…' : 'Loading sessions…')}
		</p>
	{:else if query.data}
		<ul>
			{#each query.data.items as row (row.id)}
				{const label = $derived(sessionDevice(row.device))}
				<li>
					{#if /iphone|ipad|mobile|android/i.test(row.device)}<Smartphone size={21} />{:else}<Laptop
							size={21}
						/>{/if}
					<div>
						{#if label}
							<details>
								<summary><strong><bdi>{label}</bdi></strong></summary>
								<small><bdi dir="ltr">{row.device}</bdi></small>
							</details>
						{:else}
							<strong>
								<bdi>
									{row.device ||
										localize('user.settings.sessions.unknownDevice', zh ? '未知设备' : 'Unknown device')}
								</bdi>
							</strong>
						{/if}
						<small><bdi dir="ltr">{row.ip}</bdi> · {zone}</small>
						<small>
							{localize('user.settings.sessions.lastActive', zh ? '最近活动' : 'Last active')}
							{formatDate(row.active, lang, zone, true)} · {zh ? '首次登录' : 'Signed in'}
							{formatDate(row.created, lang, zone, true)}
						</small>
					</div>
					{#if row.current}<b>{localize('user.settings.sessions.current', zh ? '本次登录' : 'Current')}</b>
					{:else}<button
							class="action"
							onclick={(e) => {
								opener = e.currentTarget
								selected = row
								status = ''
							}}
						>
							<LogOut size={15} />{localize('user.settings.sessions.revoke', zh ? '撤销' : 'Revoke')}
						</button>{/if}
				</li>
			{/each}
		</ul>
		<Pager {zh} {page} pages={query.data.pages} change={(n) => showPage(nav, n)} />
	{/if}
</section>
{#if selected}
	<Modal
		{lang}
		title={localize('user.settings.sessions.delete.header', zh ? '撤销这个登录？' : 'Revoke this session?')}
		kicker={sessionDevice(selected.device) ??
			localize('user.settings.sessions.title', zh ? '登录设备' : 'Active sessions')}
		locked={busy}
		{close}
	>
		<strong><bdi dir="ltr">{selected.ip}</bdi></strong>
		<small><bdi>{selected.device}</bdi></small>
		<p>{zh ? '该次登录将立即失效，下次访问需要重新登录。' : 'The next visit will require a new sign-in.'}</p>
		{#if issue}<p role="alert" class="issue">{issue}</p>{/if}
		{#snippet footer()}
			<button class="action" disabled={busy} onclick={close}>
				{localize('misc.cancel', zh ? '取消' : 'Cancel')}
			</button>
			<button class="action solid" disabled={busy} onclick={signout}>
				{localize('user.settings.sessions.delete.confirm', zh ? '确认撤销' : 'Revoke session')}
			</button>
		{/snippet}
	</Modal>
{/if}

<style>
	ul {
		padding: 0;
		margin: 0;
	}
	li {
		border-top: 1px solid var(--line);
		display: grid;
		align-items: center;
		gap: 12px;
		grid-template-columns: 24px minmax(0, 1fr) auto;
		padding-block: 15px;
	}
	li b {
		font-size: 0.8rem;
		color: var(--success);
	}
	small {
		display: block;
		color: var(--muted);
		margin-top: 5px;
	}
	li strong {
		font-size: 0.87rem;
		font-weight: 650;
		line-height: 1.55;
	}
	bdi {
		overflow-wrap: anywhere;
	}
	summary {
		cursor: pointer;
		padding-block: 0.4rem;
	}
	summary::marker {
		color: var(--muted);
	}
	li .action {
		white-space: nowrap;
	}
	@container settings (max-width:510px) {
		li {
			grid-template-columns: 24px minmax(0, 1fr);
			gap: 7px;
		}
		li button,
		li b {
			grid-column: 2;
			justify-self: start;
		}
	}
</style>
