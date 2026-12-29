<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount } from 'svelte'
	import { KeyRound, QrCode, ShieldCheck } from '@lucide/svelte'
	import { enroll, changeFactor, factor, factorKey, factorQR, message, type TOTP } from './service'
	import type { Context } from './model'
	let { nav, session, lang, exit }: Pick<Context, 'nav' | 'session' | 'lang' | 'exit'> = $props()
	let zh = $derived(lang === 'zh-CN')
	let qr = $state('')
	let secret = $state('')
	// A tab can become visible again before an earlier reveal finishes.
	let generation = 0
	let current = $state<TOTP>(),
		busy = $state(false),
		pass = $state(''),
		code = $state(''),
		issue = $state(''),
		cancel = $state(false)
	const life = new AbortController()
	let ready = $derived(!busy && !!current && !!pass && (current === 'absent' || /^\d{6}$/.test(code)))
	function hide() {
		generation++
		if (qr) URL.revokeObjectURL(qr)
		qr = secret = ''
	}
	function forget(event: Event) {
		if (event.type !== 'pagehide' && !document.hidden) return
		hide()
		code = pass = ''
	}
	async function action(kind: 'load' | 'show' | 'key' | 'submit') {
		if (busy || (kind === 'submit' && !ready)) return
		busy = true
		issue = ''
		hide()
		const turn = generation
		const visible = () => !life.signal.aborted && !document.hidden && turn === generation
		try {
			if (kind === 'load') {
				cancel = false
				current = await factor(session, life.signal)
				return
			}
			if (kind === 'submit' && current !== 'absent') {
				const enable = current === 'pending' && !cancel
				await changeFactor(session, life.signal, pass, code, enable)
				if (life.signal.aborted) return
				busy = false
				if (enable) {
					session.close()
					exit()
				} else {
					current = 'absent'
					cancel = false
				}
				return
			}
			if (kind === 'submit') {
				await enroll(session, life.signal, pass)
				current = 'pending'
			}
			if (!visible()) return
			if (kind === 'key') {
				const value = await factorKey(session, life.signal)
				if (visible()) secret = value
			} else {
				const image = await factorQR(session, life.signal)
				if (visible()) qr = image
				else URL.revokeObjectURL(image)
			}
		} catch (e) {
			if (!life.signal.aborted) issue = message(e, zh)
		} finally {
			if (kind === 'submit' || kind === 'load') code = pass = ''
			busy = false
		}
	}
	onMount(() => {
		const off = nav.guard(() => !busy)
		document.addEventListener('visibilitychange', forget)
		window.addEventListener('pagehide', forget)
		void action('load')
		return () => {
			off()
			life.abort()
			hide()
			pass = code = ''
			document.removeEventListener('visibilitychange', forget)
			window.removeEventListener('pagehide', forget)
		}
	})
</script>

<section>
	<div class="row">
		<h3>
			<ShieldCheck size={19} />{localize(
				'user.settings.totp.title',
				zh ? '两步验证' : 'Two-factor authentication',
			)}
		</h3>
		<button class="action" disabled={busy} onclick={() => action('load')}>
			{zh ? '刷新状态' : 'Refresh status'}
		</button>
	</div>
	{#if current}
		{#if current === 'absent'}
			<p>
				{zh
					? '尚未开启。用手机身份验证器扫描二维码，登录时输入每 30 秒更新的六位动态码。请先输入当前密码。'
					: 'Not enabled. Scan a QR code with an authenticator app and use a six-digit code at sign-in. Enter your current password to start.'}
			</p>
		{:else if current === 'pending'}
			<p>
				{zh
					? '尚未启用。在验证器中扫码，或手动输入密钥。离开此页面会隐藏二维码和密钥。'
					: 'Setup pending. Scan the code or enter the key in your authenticator. Leaving this tab hides both.'}
			</p>
			<div class="row">
				<button class="action" disabled={busy} onclick={() => (qr ? hide() : action('show'))}>
					<QrCode size={18} />
					{qr ? (zh ? '收起二维码' : 'Hide QR') : zh ? '显示二维码' : 'Show QR code'}
				</button>
				<button class="action" disabled={busy} onclick={() => (secret ? hide() : action('key'))}>
					<KeyRound size={18} />
					{secret ? (zh ? '隐藏密钥' : 'Hide key') : zh ? '查看密钥' : 'Show key'}
				</button>
			</div>
			{#if qr || secret}
				<div class="qr">
					{#if qr}
						<img
							src={qr}
							alt={localize('user.settings.totp.qrAlt', zh ? '验证器二维码' : 'Authenticator QR code')}
						/>
					{:else}
						<code>{secret}</code>
					{/if}
					<div>
						<p>
							{zh ? '密钥和二维码只供本人使用，请勿转发或截图分享。' : 'Keep the key and QR code private.'}
						</p>
					</div>
				</div>
			{/if}
			<label class="check">
				<input type="checkbox" bind:checked={cancel} />{zh
					? '取消本次绑定，作废未启用的密钥'
					: 'Discard the pending setup key'}
			</label>
			{#if !cancel}<p>
					{zh
						? '启用后所有设备都会退出。请使用新动态码重新登录。'
						: 'Enabling signs every device out. Sign in with a fresh code.'}
				</p>{/if}
		{:else}
			<p>
				{zh
					? '已开启。关闭后，密码即可用于登录。请用当前密码和新的动态码确认。'
					: 'Enabled. Disabling restores password-only sign-in. Confirm with a fresh code and your password.'}
			</p>
		{/if}
		<form
			onsubmit={(e) => {
				e.preventDefault()
				void action('submit')
			}}
		>
			<input type="hidden" name="username" value={session.user.username} autocomplete="username" />
			<label>
				{localize('user.settings.currentPassword', zh ? '当前密码' : 'Current password')}<input
					type="password"
					autocomplete="current-password"
					required
					bind:value={pass}
					disabled={busy}
				/>
			</label>
			{#if current !== 'absent'}
				<label>
					{localize('user.settings.totp.passcode', zh ? '六位动态码' : 'Six-digit code')}<input
						type="text"
						inputmode="numeric"
						pattern={'[0-9]{6}'}
						maxlength="6"
						autocomplete="one-time-code"
						bind:value={code}
						disabled={busy}
						required
					/>
				</label>
			{/if}
			<button class="action solid" type="submit" disabled={!ready}>
				{current === 'absent'
					? zh
						? '生成绑定二维码'
						: 'Create setup QR'
					: current === 'enabled'
						? localize('user.settings.totp.disable', zh ? '关闭两步验证' : 'Disable two-factor')
						: cancel
							? zh
								? '取消绑定'
								: 'Discard setup'
							: zh
								? '启用并退出'
								: 'Enable and sign out'}
			</button>
		</form>
	{/if}
	{#if busy}<p role="status">{zh ? '正在核对…' : 'Checking…'}</p>{/if}
	{#if issue}<p role="alert" class="issue">{issue}</p>{/if}
</section>

<style>
	form {
		max-width: 28rem;
	}
	.qr {
		display: flex;
		align-items: center;
		gap: 12px;
		flex-wrap: wrap;
	}
	img {
		width: min(100%, 300px);
		height: auto;
	}
	.qr div {
		flex: 1 1 11rem;
		min-width: 0;
	}
	code {
		display: block;
		min-width: 0;
		max-width: 100%;
		overflow-wrap: anywhere;
		user-select: all;
		font: 500 0.92rem/1.6 var(--mono);
		background: var(--paper);
		padding: 10px;
	}
</style>
