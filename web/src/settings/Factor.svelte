<script lang="ts">
	import { onMount } from 'svelte'
	import { QrCode, ShieldCheck } from '@lucide/svelte'
	import { enroll, changeFactor, factor, factorDetails, message, type TOTP } from './service'
	import type { Context } from './model'
	let { nav, session, lang, exit }: Pick<Context, 'nav' | 'session' | 'lang' | 'exit'> = $props()
	let zh = $derived(lang === 'zh-CN')
	let setup = $state.raw<{ secret: string; qr: string }>()
	let current = $state<TOTP>(),
		busy = $state(false),
		pass = $state(''),
		code = $state(''),
		issue = $state(''),
		shown = $state(false),
		cancel = $state(false)
	const life = new AbortController()
	let ready = $derived(!busy && !!current && !!pass && (current === 'absent' || /^\d{6}$/.test(code)))
	function hide() {
		if (setup) URL.revokeObjectURL(setup.qr)
		setup = undefined
		shown = false
	}
	function forget() {
		if (document.hidden) {
			hide()
			code = pass = ''
		}
	}
	async function action(kind: 'load' | 'show' | 'submit') {
		if (busy || (kind === 'submit' && !ready)) return
		busy = true
		issue = ''
		try {
			if (kind === 'load') {
				hide()
				current = await factor(session, life.signal)
				return
			}
			if (kind === 'submit' && current !== 'absent') {
				const enable = current === 'pending' && !cancel
				await changeFactor(session, life.signal, pass, code, enable)
				if (life.signal.aborted) return
				hide()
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
			hide()
			const result = await factorDetails(session, life.signal)
			if (life.signal.aborted || document.hidden) URL.revokeObjectURL(result.qr)
			else setup = result
		} catch (e) {
			if (!life.signal.aborted) issue = message(e, zh)
		} finally {
			if (kind !== 'show') code = pass = ''
			busy = false
		}
	}
	onMount(() => {
		const off = nav.guard(() => !busy)
		document.addEventListener('visibilitychange', forget)
		void action('load')
		return () => {
			off()
			life.abort()
			hide()
			pass = code = ''
			document.removeEventListener('visibilitychange', forget)
		}
	})
</script>

<section>
	<div class="row">
		<h3><ShieldCheck size={19} />{zh ? '两步验证' : 'Two-factor authentication'}</h3>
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
					? '已生成密钥，尚未启用。请扫码或输入密钥，将账号添加至验证器。切到后台会隐藏二维码。'
					: 'Setup pending. Scan or enter the key into your authenticator. The QR code is hidden when you leave this tab.'}
			</p>
			{#if setup}
				<div class="qr">
					<img src={setup.qr} alt={zh ? '验证器二维码' : 'Authenticator QR code'} />
					<div>
						<p>
							{zh ? '密钥和二维码只供本人使用，请勿转发或截图分享。' : 'Keep the key and QR code private.'}
						</p>
						<button class="action" onclick={() => (shown = !shown)}>
							{shown ? (zh ? '隐藏密钥' : 'Hide key') : zh ? '查看密钥' : 'Show key'}
						</button>
						{#if shown}<code>{setup.secret}</code>{/if}
						<button class="action" onclick={hide}>{zh ? '收起二维码' : 'Hide QR'}</button>
					</div>
				</div>
			{:else}
				<button class="action" disabled={busy} onclick={() => action('show')}>
					<QrCode size={18} />{zh ? '显示二维码' : 'Show QR code'}
				</button>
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
				{zh ? '当前密码' : 'Current password'}<input
					type="password"
					autocomplete="current-password"
					required
					bind:value={pass}
					disabled={busy}
				/>
			</label>
			{#if current !== 'absent'}
				<label>
					{zh ? '六位动态码' : 'Six-digit code'}<input
						type="text"
						inputmode="numeric"
						pattern="[0-9]{6}"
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
						? zh
							? '关闭两步验证'
							: 'Disable two-factor'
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
		width: min(100%, 264px);
		height: auto;
	}
	.qr div {
		flex: 1 1 11rem;
		min-width: 0;
	}
	code {
		display: block;
		font: 500 0.92rem/1.6 var(--mono);
		background: var(--paper);
		padding: 10px;
	}
</style>
