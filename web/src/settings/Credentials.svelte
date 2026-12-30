<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount } from 'svelte'
	import { Mail, LockKeyhole } from '@lucide/svelte'
	import { type Context, validPassword } from './model'
	import { accountEmail, identity, message, password } from './service'
	let {
		nav,
		session,
		lang,
		exit,
		email,
	}: Pick<Context, 'nav' | 'session' | 'lang' | 'exit'> & { email: boolean } = $props()
	let zh = $derived(lang === 'zh-CN')
	let value = $state(''),
		current = $state(''),
		repeat = $state(''),
		issue = $state(''),
		status = $state(''),
		busy = $state(false)
	let ready = $derived(
		!busy &&
			!!current &&
			(email
				? !!value.trim() && value.trim() !== session.user.email
				: validPassword(value) && value === repeat && value !== current),
	)
	const life = new AbortController()
	let reading: AbortController | undefined
	function reset() {
		value = repeat = current = ''
	}
	async function readEmail(initial = false) {
		if (reading || (!initial && (busy || document.hidden)) || life.signal.aborted) return
		const request = new AbortController()
		reading = request
		const previous = session.user
		try {
			const user = await identity(session, request.signal)
			if (previous.email !== user.email || previous.pending_email !== user.pending_email) status = ''
		} catch (e) {
			if (initial && !request.signal.aborted) issue = message(e, zh)
		} finally {
			if (reading === request) reading = undefined
			if (initial && !life.signal.aborted) busy = false
		}
	}
	const foreground = () => void readEmail()
	onMount(() => {
		const off = nav.guard(() => !busy)
		if (email) {
			busy = true
			void readEmail(true)
			document.addEventListener('visibilitychange', foreground)
			window.addEventListener('focus', foreground)
		}
		return () => {
			off()
			document.removeEventListener('visibilitychange', foreground)
			window.removeEventListener('focus', foreground)
			life.abort()
			reading?.abort()
			reset()
		}
	})
	async function send(mode: 'save' | 'cancel' | 'resend') {
		if (busy || (mode === 'save' && !ready)) return
		reading?.abort()
		busy = true
		issue = status = ''
		try {
			if (email) {
				const user = await accountEmail(
					session,
					life.signal,
					mode === 'save' ? { password: current, new_email: value.trim() } : mode,
				)
				if (life.signal.aborted) return
				if (mode === 'save') reset()
				status =
					mode === 'cancel'
						? zh
							? '邮箱变更已取消。'
							: 'Email change cancelled.'
						: user.pending_email
							? zh
								? '已提交发送申请。请在新邮箱查收确认链接。'
								: 'Confirmation email queued. Check your new inbox for the link.'
							: zh
								? '收件邮箱已更新。'
								: 'Email updated.'
			} else {
				await password(session, life.signal, current, value)
				if (life.signal.aborted) return
				reset()
				busy = false
				session.close()
				exit()
			}
		} catch (e) {
			if (!life.signal.aborted) {
				current = ''
				issue = message(e, zh)
			}
		} finally {
			busy = false
		}
	}
</script>

<section>
	<h3>
		{#if email}<Mail size={18} />{localize(
				'user.settings.updateEmailTitle',
				zh ? '收件邮箱' : 'Account email',
			)}{:else}<LockKeyhole size={18} />{localize('user.auth.password', zh ? '登录密码' : 'Password')}{/if}
	</h3>
	{#if email}
		<p>
			{localize('user.settings.currentEmail', zh ? '当前邮箱' : 'Current email')} ·
			<strong>{session.user.email || localize('misc.notSet', zh ? '暂未设置' : 'Not set')}</strong>
		</p>
		{#if session.user.pending_email}
			<aside>
				<strong>{zh ? '等待确认' : 'Pending confirmation'} · {session.user.pending_email}</strong>
				<p>
					{zh
						? '确认之前，原邮箱继续接收通知。如果新邮箱没有收到，请检查垃圾邮件或重发。'
						: 'Until verified, notifications go to your current inbox. Check spam or resend if the link is missing.'}
				</p>
				<button class="action" disabled={busy} onclick={() => send('resend')}>
					{localize('user.settings.updateEmailResend', zh ? '重发确认邮件' : 'Resend confirmation')}
				</button>
				<button class="action" disabled={busy} onclick={() => send('cancel')}>
					{localize('user.settings.updateEmailCancel', zh ? '取消变更' : 'Cancel change')}
				</button>
			</aside>
		{:else}
			<p>
				{zh
					? '如果服务器启用邮件确认，你会在新邮箱收到验证链接。'
					: 'When confirmation is enabled, your new address will receive a verification link.'}
			</p>
		{/if}
	{:else}
		<p>
			{zh
				? '新密码至少 8 个字符，最多 72 字节。修改后所有设备都会退出，包括这台设备。'
				: 'Use at least eight characters and at most 72 bytes. Every session will sign out, including this one.'}
		</p>
	{/if}
	{#if session.user.is_local_user}
		<form
			onsubmit={(e) => {
				e.preventDefault()
				void send('save')
			}}
		>
			<input type="hidden" name="username" value={session.user.username} autocomplete="username" />
			{#if email}<label>
					{localize('user.settings.updateEmailNew', zh ? '新邮箱' : 'New email')}<input
						type="email"
						autocomplete="email"
						required
						disabled={busy}
						bind:value
					/>
				</label>{/if}
			<label>
				{localize('user.settings.currentPassword', zh ? '当前密码' : 'Current password')}<input
					type="password"
					autocomplete="current-password"
					required
					disabled={busy}
					bind:value={current}
				/>
			</label>
			{#if !email}
				<label>
					{localize('user.settings.newPassword', zh ? '新密码' : 'New password')}<input
						type="password"
						autocomplete="new-password"
						required
						disabled={busy}
						bind:value
					/>
				</label>
				<label>
					{zh ? '再次输入新密码' : 'Confirm password'}<input
						type="password"
						autocomplete="new-password"
						required
						disabled={busy}
						bind:value={repeat}
					/>
				</label>
				{#if value && !validPassword(value)}<p class="issue">
						{zh ? '请核对新密码长度。' : 'Check password length.'}
					</p>
				{:else if repeat && repeat !== value}<p class="issue">
						{zh ? '两次输入不一致。' : 'Passwords differ.'}
					</p>
				{:else if value && current === value}<p class="issue">
						{zh ? '请使用与原密码不同的新密码。' : 'Choose a different password.'}
					</p>{/if}
			{/if}
			<button class="action solid" type="submit" disabled={!ready}>
				{email
					? localize('user.settings.updateEmailTitle', zh ? '更改邮箱' : 'Change email')
					: zh
						? '更新密码并退出'
						: 'Update and sign out'}
			</button>
		</form>
	{:else}<p>{zh ? '由外部登录服务管理。' : 'Managed by your identity provider.'}</p>{/if}
	{#if issue}<p class="issue" role="alert">{issue}</p>{/if}
	{#if status || busy}<p role="status">{busy ? (zh ? '正在核对…' : 'Checking…') : status}</p>{/if}
</section>

<style>
	form {
		max-width: 32rem;
	}
	aside {
		background: var(--paper);
		border-left: 3px solid var(--blue);
		padding: 12px;
	}
</style>
