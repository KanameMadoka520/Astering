<script lang="ts">
	import { localize, messages } from '../i18n/messages.svelte'
	import { onMount } from 'svelte'
	import { ArrowLeft, ArrowRight, MailCheck, KeyRound, Check } from '@lucide/svelte'
	import {
		authPasswordReset,
		authConfirmEmail,
		authPasswordToken,
		authRegister,
		inviteLinksCheck,
	} from '@sdk/sdk.gen'
	import { anonymous, Failure } from '../core/session'
	import type { Cooldown } from '../core/cooldown.svelte'
	import CooldownMessage from './CooldownMessage.svelte'
	import type { Entry } from './entry'
	import type { PublicInviteLink } from '@sdk/types.gen'
	let {
		entry,
		zh,
		back,
		registration,
		credentials,
		signIn,
	}: {
		credentials: Cooldown
		entry: Entry
		zh: boolean
		back: () => void
		registration?: boolean
		signIn: (username: string, password: string) => Promise<void>
	} = $props()
	let email = $state(''),
		username = $state(''),
		password = $state(''),
		repeat = $state('')
	let busy = $state(false),
		done = $state(false),
		mailPending = $state(false),
		error = $state(''),
		inviteError = $state<'offline' | 'refused'>()
	let invited = $state.raw<PublicInviteLink>()
	const guard = new AbortController()
	const opts = { client: anonymous, signal: guard.signal }
	const title = $derived(
		entry.kind === 'register'
			? localize('user.auth.createAccount', zh ? '创建账号' : 'Create account')
			: entry.kind === 'recover'
				? localize('user.auth.resetPassword', zh ? '找回密码' : 'Recover your account')
				: entry.kind === 'reset'
					? localize('user.auth.resetPassword', zh ? '设置新密码' : 'Set a new password')
					: entry.kind === 'confirm'
						? zh
							? '确认邮箱'
							: 'Confirm email'
						: zh
							? '链接无效'
							: 'Invalid link',
	)
	let invitation = $derived(entry.kind === 'register' ? entry.invitation : undefined)
	let offered = $derived(entry.kind !== 'register' || (invitation ? !!invited : registration === true))
	const completed = $derived(
		entry.kind === 'register'
			? mailPending
				? zh
					? '账号已创建。请查收确认邮件，确认邮箱后再登录。'
					: 'Account created. Check your inbox and confirm your email before signing in.'
				: zh
					? '账号已创建，请登录。'
					: 'Account created. Sign in to continue.'
			: entry.kind === 'recover'
				? zh
					? '如果该邮箱关联了可用账号且站点已开启邮件，请查收重置链接。'
					: 'If mail is enabled and an account exists, check your inbox for the reset link.'
				: entry.kind === 'reset'
					? zh
						? '已设置新密码。请用新密码重新登录。'
						: 'Password updated. Sign in with your new password.'
					: localize('user.auth.confirmEmailSuccess', zh ? '邮箱已确认。' : 'Email confirmed.'),
	)
	async function check() {
		if (!invitation || busy) return
		if (!credentials.ready()) {
			inviteError = 'offline'
			return
		}
		busy = true
		try {
			invited = (await inviteLinksCheck({ ...opts, body: { token: invitation } })).data
		} catch (e) {
			credentials.capture(e)
			inviteError =
				e instanceof Failure && e.status >= 400 && e.status < 500 && e.status !== 429 ? 'refused' : 'offline'
		} finally {
			busy = false
		}
	}
	onMount(() => {
		void check()
		return () => guard.abort()
	})
	async function submit(e: SubmitEvent) {
		e.preventDefault()
		if (busy || done || !offered || !credentials.ready()) return
		error = ''
		if (entry.kind === 'register' || entry.kind === 'reset') {
			if (Array.from(password).length < 8 || new TextEncoder().encode(password).length > 72) {
				error = zh ? '密码至少 8 个字符，最多 72 字节。' : 'Use at least 8 characters and at most 72 bytes.'
				return
			}
			if (password !== repeat) {
				error = zh ? '两次密码不一致，请重新输入。' : 'Passwords do not match.'
				return
			}
		}
		busy = true
		try {
			switch (entry.kind) {
				case 'confirm':
					await authConfirmEmail({ ...opts, body: { token: entry.token } })
					break
				case 'reset':
					await authPasswordReset({ ...opts, body: { token: entry.token, new_password: password } })
					break
				case 'recover':
					try {
						await authPasswordToken({ ...opts, body: { email: email.trim() } })
					} catch (e) {
						if (!(e instanceof Failure && e.code === 1005)) throw e
					}
					break
				case 'register': {
					const name = username.trim()
					const secret = password
					await authRegister({
						...opts,
						body: {
							username: name,
							email: email.trim(),
							password: secret,
							language: messages.choice,
							invite_token: invitation,
						},
					})
					if (guard.signal.aborted) return
					done = true
					password = repeat = ''
					try {
						await signIn(name, secret)
					} catch (e) {
						mailPending = e instanceof Failure && e.code === 1012
						credentials.capture(e)
					}
					return
				}
				default:
					return
			}
			done = true
			password = ''
			repeat = ''
		} catch (e) {
			if (credentials.capture(e)) return
			if (e instanceof Failure && [1001, 1002].includes(e.code || 0))
				error = zh ? '用户名或邮箱已被使用，请尝试登录。' : 'Username or email is in use. Try signing in.'
			else if (e instanceof Failure && [1009, 1010].includes(e.code || 0))
				error = zh
					? '链接已失效或使用过，请申请新链接。'
					: 'This link is invalid or has already been used. Request a new one.'
			else if (e instanceof Failure && e.status < 500)
				error = zh
					? '请求未通过，请核对输入和链接是否有效。'
					: 'Request refused. Check your input and the link.'
			else
				error = zh
					? '暂时无法完成，请检查连接后重试。'
					: 'Could not complete the request. Check the connection and retry.'
		} finally {
			busy = false
		}
	}
</script>

<form onsubmit={submit} aria-busy={busy}>
	<div class="top">
		{#if done}<Check size={22} />{:else if entry.kind === 'confirm' || entry.kind === 'recover'}<MailCheck
				size={22}
			/>{:else}<KeyRound size={22} />{/if}
		<div class="tape"></div>
	</div>
	<h2>{title}</h2>
	<CooldownMessage {zh} clock={credentials} />
	{#if done}
		<p role="status">{completed}</p>
	{:else if entry.kind === 'invalid'}
		<p role="alert">
			{zh ? '请从原邮件或应用打开完整链接。' : 'Open the full link from the original message or app.'}
		</p>
	{:else if !offered}
		{#if invitation}
			{#if inviteError}{#if !busy && !credentials.visible}<p class="issue" role="alert">
						{inviteError === 'refused'
							? zh
								? '此邀请暂不可用，请联系邀请人核对链接。'
								: 'This invitation is unavailable. Check the link with the sender.'
							: zh
								? '无法核验此邀请，请检查网络后重试。'
								: 'Could not verify the invitation. Check your connection and retry.'}
					</p>{/if}
				<button type="button" class="action" aria-disabled={busy || !!credentials.seconds} onclick={check}>
					{busy ? (zh ? '正在核验邀请…' : 'Checking invitation…') : zh ? '重新核验' : 'Retry'}
				</button>
			{:else}<p role="status">{zh ? '正在核验邀请…' : 'Checking invitation…'}</p>{/if}
		{:else}<p role="status">
				{registration === false
					? zh
						? '当前仅接受邀请注册。请联系管理员。'
						: 'Registration is by invitation only. Contact your administrator.'
					: zh
						? '正在确认注册方式…'
						: 'Checking registration…'}
			</p>{/if}
	{:else}
		{#if entry.kind === 'confirm'}<p>
				{zh
					? '请确认这是你本人申请注册或更换的邮箱。'
					: 'Confirm only if you requested account creation or an email change.'}
			</p>{/if}
		{#if entry.kind === 'register'}
			{#if invited?.teams?.length}<p>{zh ? '注册后将加入以下团队' : 'Teams you will join'}</p>
				<ul>
					{#each invited.teams as team}<li>{team.name}</li>{/each}
				</ul>{/if}
			<label>
				{localize('user.auth.username', zh ? '用户名' : 'Username')}<input
					bind:value={username}
					required
					autocomplete="username"
					autocapitalize="off"
					spellcheck="false"
					maxlength="250"
				/>
			</label>
		{/if}
		{#if entry.kind === 'register' || entry.kind === 'recover'}
			<label>
				{localize('user.auth.email', zh ? '邮箱地址' : 'Email address')}<input
					type="email"
					required
					autocomplete="email"
					bind:value={email}
					autocapitalize="off"
					spellcheck="false"
				/>
			</label>
		{/if}
		{#if entry.kind === 'register' || entry.kind === 'reset'}
			<label>
				{localize('user.settings.newPassword', zh ? '新密码' : 'New password')}<input
					type="password"
					required
					autocomplete="new-password"
					bind:value={password}
					aria-describedby="requirement"
				/>
			</label>
			<small id="requirement">
				{zh ? '至少 8 个字符，最多 72 字节。' : 'At least 8 characters, up to 72 bytes.'}
			</small>
			<label>
				{zh ? '再次输入新密码' : 'Confirm password'}<input
					type="password"
					required
					autocomplete="new-password"
					bind:value={repeat}
				/>
			</label>
		{/if}
		{#if error}<p role="alert" class="issue">{error}</p>{/if}
		<button class="primary action" type="submit" disabled={busy || !!credentials.seconds}>
			{busy
				? zh
					? '处理中…'
					: 'Submitting…'
				: entry.kind === 'recover'
					? localize('user.auth.resetPasswordAction', zh ? '发送重置链接' : 'Send reset link')
					: title}<ArrowRight class="flow-icon" size={18} />
		</button>
	{/if}
	<button class="action back" type="button" disabled={busy} onclick={back}>
		<ArrowLeft class="flow-icon" size={16} />{localize('user.auth.login', zh ? '返回登录' : 'Back to sign in')}
	</button>
</form>

<style>
	form {
		width: min(100%, 25rem);
		min-width: 0;
		margin-inline: auto;
		overflow-wrap: anywhere;
	}
	.top {
		display: flex;
		align-items: center;
		gap: 12px;
	}
	h2 {
		margin: 12px 0 24px;
		font-size: clamp(1.7rem, 2.6vw, 3rem);
		letter-spacing: -0.04em;
	}
	label {
		font-size: 0.875rem;
		display: block;
		font-weight: 650;
		margin-top: 16px;
	}
	input {
		width: 100%;
		margin-top: 7px;
		min-height: 46px;
		padding: 10px 12px;
		font-size: 1rem;
		font-weight: 440;
		background: var(--paper);
		color: var(--ink);
		border: 1px solid var(--line);
		border-bottom: 2px solid var(--muted);
		border-radius: 0;
	}
	small {
		color: var(--muted);
		display: block;
		margin-top: 6px;
	}
	p,
	li {
		line-height: 1.55;
	}
	.primary {
		margin-top: 24px;
		width: 100%;
		padding: 10px 18px;
		justify-content: space-between;
	}
	.back {
		margin-top: 14px;
	}
	.action[aria-disabled='true'] {
		opacity: 0.6;
		cursor: not-allowed;
	}
	@media (max-width: 760px) {
		.action {
			min-height: 44px;
		}
		.top {
			display: none;
		}
		h2 {
			margin-top: 0;
		}
	}
	@media (max-width: 760px) and (max-height: 840px) {
		label {
			margin-top: 11px;
		}
		input {
			min-height: 44px;
			margin-top: 5px;
		}
		.primary {
			margin-top: 16px;
		}
		.back {
			margin-top: 6px;
		}
	}
</style>
