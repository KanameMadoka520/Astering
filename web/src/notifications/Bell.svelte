<script lang="ts">
	import { onMount } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { Bell } from '@lucide/svelte'
	import type { Lang } from '../board/types'
	import type { Session } from '../core/session'
	import { inbox } from './service'
	let {
		session,
		lang,
		online,
		open,
		onOpen,
	}: {
		session: Session
		lang: Lang
		online: boolean
		open: boolean
		onOpen: () => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let ready = $state(false)
	let visible = $state(document.visibilityState === 'visible')
	let cadence = $state(60_000)
	onMount(() => {
		// Give the deferred WebSocket handshake a chance to start the first
		// read. Servers without realtime still reach the HTTP fallback.
		const timer = setTimeout(() => (ready = true), 2400)
		const reduced = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData
		cadence = reduced ? 180_000 : 60_000
		const show = () => (visible = document.visibilityState === 'visible')
		document.addEventListener('visibilitychange', show)
		return () => {
			clearTimeout(timer)
			document.removeEventListener('visibilitychange', show)
		}
	})
	const list = createQuery(() => ({
		...inbox(session, 1),
		enabled: (session.realtime || ready || open) && visible && online && !session.guest,
		// A low-rate reconciliation still catches reads made by other devices.
		refetchInterval: session.realtime ? 300_000 : cadence,
		refetchIntervalInBackground: false,
	}))
	let unread = $derived(!list.isError ? list.data?.unread : undefined)
	let count = $derived(unread?.count ?? 0)
	let label = $derived(
		(zh ? '通知' : 'Notifications') +
			(count
				? zh
					? '，' + (unread?.exact ? '' : '至少 ') + count + ' 条未读'
					: ', ' + (unread?.exact ? '' : 'at least ') + count + ' unread'
				: ''),
	)
</script>

<button
	class="icon-key bell"
	aria-label={label}
	aria-haspopup="dialog"
	aria-expanded={open}
	title={label}
	onclick={onOpen}
>
	<Bell size={18} />{#if count}<b aria-hidden="true">
			{count > 99 ? '99+' : count + (!unread?.exact ? '+' : '')}
		</b>{/if}
</button>

<style>
	.bell {
		position: relative;
	}
	.bell b {
		font:
			650 10px/15px ui-monospace,
			monospace;
		text-align: center;
		position: absolute;
		inset: 2px 0 auto auto;
		color: #fff;
		background: #b62028;
		border-radius: 20px;
		min-width: 16px;
		padding-inline: 3px;
		box-shadow: 0 0 0 1px var(--surface);
	}
</style>
