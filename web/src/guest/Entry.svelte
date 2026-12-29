<script lang="ts">
	import { localize, messages } from '../i18n/messages.svelte'
	import { invitations } from './invitationText'
	import { onMount } from 'svelte'
	import { KeyRound, Link2, LogOut } from '@lucide/svelte'
	import LanguageChoice from '../i18n/LanguageChoice.svelte'
	import { QueryClientProvider } from '@tanstack/svelte-query'
	import { visit, Failure, type Session } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Invitation } from './invitation'
	import type { Lang } from '../board/types'
	import Brand from '../shell/Brand.svelte'
	import SharedProject from './SharedProject.svelte'
	let {
		invite,
		lang,
		nav,
		language,
	}: { invite: Invitation; lang: Lang; nav: Navigation; language: import('../i18n/locales').ChangeLanguage } = $props()
	let zh = $derived(lang === 'zh-CN')
	let busy = $state(false),
		password = $state(''),
		mode = $state<'open' | 'unlock' | 'wrong' | 'unavailable' | 'offline'>('open')
	let guest = $state.raw<Session>()
	const life = new AbortController()
	function expired() {
		guest?.close()
		guest = undefined
		mode = 'unavailable'
		document.title = 'Astering'
	}
	function exit() {
		if (!nav.mayLeave()) return
		expired()
		history.replaceState(null, '', '/')
		location.reload()
	}
	async function enter() {
		if (busy || !invite.share) return
		busy = true
		try {
			const next = await visit(invite.share, password, life.signal, expired)
			if (life.signal.aborted) {
				next.close()
				return
			}
			guest = next
			password = ''
		} catch (error) {
			if (life.signal.aborted) return
			mode =
				error instanceof Failure
					? error.code === 13001
						? 'unlock'
						: error.code === 13002
							? 'wrong'
							: error.status >= 500 || error.status === 429
								? 'offline'
								: 'unavailable'
					: 'offline'
			if (mode === 'wrong') password = ''
		} finally {
			busy = false
		}
	}
	onMount(() => {
		if (invite.share) void enter()
		else expired()
		return () => {
			life.abort()
			guest?.close()
		}
	})
</script>

<header class="guest">
	<Brand />
	<div><Link2 size={16} />{invitations[messages.choice][0]}</div>
	<LanguageChoice {language} compact />
	<button class="action" onclick={exit}>
		<LogOut size={15} />{localize('misc.close', zh ? '离开' : 'Leave')}
	</button>
</header>
{#if guest}
	{#key guest}
		<QueryClientProvider client={guest.cache}>
			<SharedProject session={guest} {nav} {lang} {invite} {expired} />
		</QueryClientProvider>
	{/key}
{:else}
	<main>
		<section>
			<span class="digits">ASTERING / ACCESS</span>
			{#if mode === 'unavailable'}
				<h1>{zh ? '请重新打开原分享链接' : 'Reopen the original link'}</h1>
				<p>
					{zh
						? '访问凭证不会保存在此设备上。若原链接也已失效，请向分享者索取新链接。'
						: 'This device does not keep guest credentials. If the original link has expired, ask the sender for a new one.'}
				</p>
			{:else if mode === 'offline'}
				<p role="alert">
					{localize(
						'sharing.projectLoadError',
						zh ? '暂时无法访问项目。请稍后重试。' : 'Could not access the project. Please try again later.',
					)}
				</p>
				<button class="action" disabled={busy} onclick={enter}>
					{localize('sharing.retry', zh ? '重试' : 'Retry')}
				</button>
			{:else if mode === 'open'}
				<p role="status">
					{localize('sharing.authenticating', zh ? '正在核对访问权限…' : 'Checking access…')}
				</p>
			{:else}
				<h1>{localize('user.auth.password', zh ? '输入分享密码' : 'Enter the share password')}</h1>
				<p id="share-password-help">
					{localize('sharing.passwordRequired', '')}
					{invitations[messages.choice][1]}
				</p>
				<form
					onsubmit={(e) => {
						e.preventDefault()
						void enter()
					}}
				>
					<input
						type="password"
						bind:value={password}
						aria-label={localize('user.auth.password', zh ? '分享密码' : 'Share password')}
						aria-describedby={mode === 'wrong'
							? 'share-password-help share-password-error'
							: 'share-password-help'}
						aria-invalid={mode === 'wrong'}
						autocomplete="off"
						disabled={busy}
						required
					/>
					{#if mode === 'wrong'}<p role="alert" id="share-password-error">
							{localize('sharing.invalidPassword', zh ? '分享密码不正确。' : 'Incorrect share password.')}
						</p>{/if}
					<button class="action solid" disabled={busy || !password}>
						<KeyRound size={16} />{localize('misc.confirm', zh ? '打开项目' : 'Open project')}
					</button>
				</form>
			{/if}
		</section>
	</main>
{/if}

<style>
	header,
	header div {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	header {
		border-bottom: 1px solid var(--line);
		flex-wrap: wrap;
		padding: 4px 12px;
		background: var(--surface);
	}
	header div {
		margin-inline-end: auto;
		min-width: 0;
		overflow-wrap: anywhere;
		font-size: 0.8rem;
		color: var(--muted);
	}
	main {
		display: grid;
		place-items: center;
		flex: 1;
		overflow: auto;
		min-height: 0;
		padding: 16px;
		background-image: radial-gradient(var(--line) 1px, transparent 1px);
		background-size: 16px 16px;
	}
	section {
		background: var(--surface);
		border: 1px solid var(--line);
		border-top: 5px solid var(--ink);
		padding: clamp(16px, 5vw, 36px);
		width: min(26rem, 100%);
		box-shadow: 6px 6px var(--mark);
	}
	.digits {
		color: var(--muted);
		font-size: 0.77rem;
	}
	h1 {
		font-size: 1.42rem;
	}
	p {
		font-size: 0.9rem;
		line-height: 1.65;
	}
	form {
		display: grid;
		gap: 12px;
	}
	input {
		border: 1px solid var(--line);
		padding: 10px;
		min-width: 0;
		width: 100%;
		font-size: 1rem;
	}
	[role='alert'] {
		color: var(--error);
	}
	@media (max-width: 430px) {
		header :global(.brand) {
			font-size: 0;
			gap: 0;
		}
		header {
			padding-inline: 6px;
			gap: 5px;
		}
	}
</style>
