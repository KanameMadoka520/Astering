<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { Copy, KeyRound } from '@lucide/svelte'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Lang } from '../board/types'
	import type { Session } from '../core/session'
	import './delivery.css'
	let { session, lang, nav }: { session: Session; lang: Lang; nav: Navigation } = $props()
	let zh = $derived(lang === 'zh-CN')
	let target = $derived(
		'/user/settings/api-tokens?' +
			new URLSearchParams({ title: zh ? '通知订阅' : 'Notifications', scopes: 'feeds:access' }).toString(),
	)
	const url = location.origin + '/api/v2/notifications.atom'
	let copyStatus = $state(''),
		field = $state<HTMLInputElement>()
	async function copy() {
		try {
			await navigator.clipboard.writeText(url)
			copyStatus = zh ? '地址已复制。' : 'Feed URL copied.'
		} catch {
			field?.select()
			copyStatus = zh ? '已选中地址，请手动复制。' : 'URL selected. Copy it manually.'
		}
	}
</script>

<div class="dispatch">
	<div class="report">
		<header>
			<span class="digits"><span class="tape"></span> ASTERING / ATOM</span>
			<h1>{zh ? '通知订阅' : 'Notification feed'}</h1>
			<button class="action frame" onclick={() => nav.go('/notifications')}>
				{zh ? '返回通知中心' : 'Back to inbox'}
			</button>
		</header>
		<section>
			<h2>{zh ? '使用 Atom 阅读器' : 'Use an Atom reader'}</h2>
			<p>
				{zh
					? '可在支持 HTTP Basic 的阅读器中查看最近通知。读取订阅不会将站内通知标为已读。'
					: 'Check recent notifications with a reader that supports HTTP Basic. Fetching the feed does not mark them as read.'}
			</p>
			<label>
				{zh ? '订阅地址' : 'Feed URL'}
				<input type="url" readonly value={url} bind:this={field} onfocus={(e) => e.currentTarget.select()} />
			</label>
			<div class="row">
				<button class="action frame" onclick={copy}><Copy size={16} />{zh ? '复制地址' : 'Copy URL'}</button>
				<span role="status">{copyStatus}</span>
			</div>
			<p>{localize('user.auth.username', zh ? '用户名' : 'Username')} · <strong>{session.user.username}</strong></p>
			<p>
				{zh
					? '在阅读器的密码栏填写仅授予 feeds:access 的 API 令牌。请勿使用登录密码，避免把令牌放进订阅网址。'
					: 'Use an API token with only feeds:access as the reader password. Keep the token out of the URL and do not enter your account password.'}
			</p>
			<button class="action solid" onclick={() => nav.go(target)}>
				<KeyRound size={16} />{zh ? '准备订阅令牌' : 'Set up a feed token'}
			</button>
		</section>
	</div>
</div>
