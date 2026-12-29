<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import LanguageChoice from '../i18n/LanguageChoice.svelte'
	import { openView } from '../core/viewLoader'
	import { onMount, tick } from 'svelte'
	import { ArrowRight, Plus, Eye, EyeOff, KeyRound, X } from '@lucide/svelte'
	import { info } from '@sdk/sdk.gen'
	import { begin, readEntry, receive, receiveDenial, type Entry } from '../access/entry'
	import { legalLink } from '../core/instance'
	import type { AuthInfo, Provider, VikunjaInfos } from '@sdk/types.gen'
	import SignOutAll from './SignOutAll.svelte'
	import SourceLink from './SourceLink.svelte'
	import { loginNotice, type LoginNotice } from '../core/accountChanges'
	import type { Cooldown } from '../core/cooldown.svelte'
	import CooldownMessage from '../access/CooldownMessage.svelte'
	import { retryClearBrowser, anonymous, Failure, accounts, forget, type SignIn } from '../core/session'
	import type { RememberedAccount } from '@sdk/types.gen'
	import type { Lang } from '../board/types'
	import Brand from './Brand.svelte'
	let {
		lang,
		language,
		login,
		entry,
		change,
		navigate,
		offline = false,
		notice,
		partialSignOut,
		cleared,
		credentials,
		renewal,
		accountsChanged,
	}: {
		entry?: Entry
		change: (v?: Entry) => void
		navigate: (path: string) => void
		lang: Lang
		language: import('../i18n/locales').ChangeLanguage
		login: (req: SignIn) => Promise<void>
		offline?: boolean
		notice?: LoginNotice
		credentials: Cooldown
		renewal: Cooldown
		accountsChanged: boolean
		partialSignOut: boolean
		cleared: () => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	const reasons: Record<LoginNotice, [string, string]> = {
		expired: ['登录已失效，请重新登录。', 'Your session ended. Please sign in again.'],
		pending: [
			'账号尚未激活，请先点击邮件中的确认链接。',
			'Check your inbox and confirm your email before signing in.',
		],
		disabled: [
			'账号已停用，请查看邮件或联系管理员。',
			'This account is disabled. Check your email or contact your administrator.',
		],
		locked: [
			'登录失败次数过多，账号已锁定。请重置密码或联系管理员。',
			'Too many failed sign-in attempts. Reset your password or contact your administrator to unlock this account.',
		],
		bot: ['机器人账号无法登录网页，请改用个人账号。', 'Bots cannot sign in here. Use your personal account.'],
	}
	let username = $state(''),
		password = $state(''),
		otp = $state(''),
		long = $state(false),
		shown = $state(false),
		code = $state(false)
	let busy = $state(false),
		failure = $state(''),
		known = $state.raw<RememberedAccount[]>([])
	let otpInput = $state<HTMLInputElement>()
	let listMissing = $state(false)
	let locked = $derived(busy || !!credentials.seconds)
	let generation = 0
	async function refresh() {
		const current = ++generation
		if (!credentials.ready()) {
			listMissing = true
			return
		}
		try {
			const list = await accounts(scope.signal)
			if (generation !== current || scope.signal.aborted) return
			known = list
			listMissing = false
		} catch (e) {
			if (generation !== current || scope.signal.aborted) return
			credentials.capture(e)
			known = []
			listMissing = true
		}
	}

	let site = $state.raw<VikunjaInfos>()
	let privacy = $derived(legalLink(site?.legal?.privacy_policy_url))
	let imprint = $derived(legalLink(site?.legal?.imprint_url))
	let auth = $state.raw<AuthInfo>(),
		unavailable = $state(false)
	let callback = $state.raw<ReturnType<typeof receive>>()
	let authorizeAfterAccount = $state.raw<Extract<Entry, { kind: 'authorize' }>>()
	let challenge = $state<{ provider: string; target: string }>(),
		retryTarget = $state<string>(),
		providerError = $state('')
	let providerMessage = $state<HTMLParagraphElement>()
	let providers = $derived(auth?.openid_connect?.enabled ? (auth.openid_connect.providers ?? []) : [])
	let local = $derived(auth?.local?.enabled !== false)
	let directory = $derived(auth?.ldap?.enabled === true)
	let access = $derived(
		entry && ['register', 'confirm', 'reset', 'invalid', 'recover'].includes(entry.kind) ? entry : undefined,
	)
	const scope = new AbortController()
	async function discover() {
		unavailable = false
		try {
			site = (await info({ client: anonymous, signal: scope.signal })).data
			auth = site.auth || {}
		} catch {
			unavailable = true
		}
	}
	function choose(next?: Entry) {
		if (next && entry?.kind === 'authorize') authorizeAfterAccount = entry
		const destination = next ?? authorizeAfterAccount
		if (!next) authorizeAfterAccount = undefined
		password = ''
		otp = ''
		shown = false
		code = false
		failure = ''
		providerError = ''
		challenge = undefined
		retryTarget = undefined
		callback = undefined
		change(destination)
		if (!next) void refresh()
	}
	async function signAfterRegistration(username: string, password: string) {
		const authorize = authorizeAfterAccount
		await login({ kind: 'login', body: { username, password } })
		if (authorize) change(authorize)
	}
	function external(provider: Provider) {
		try {
			const target =
				challenge?.target ??
				retryTarget ??
				(entry?.kind === 'authorize'
					? '/oauth/authorize?' + new URLSearchParams(entry.body as Record<string, string>).toString()
					: location.pathname + location.search + location.hash)
			location.assign(begin(provider, challenge?.provider === provider.key, target))
		} catch {
			providerError = zh
				? '无法打开登录服务。请确认允许此页面使用会话存储。'
				: 'Unable to open the provider. Allow session storage and try again.'
		}
	}
	async function finish() {
		if (!callback || busy || !credentials.ready()) return
		const action = callback
		callback = undefined
		busy = true
		try {
			if (action.target.startsWith('/oauth/authorize?')) {
				const redirect = readEntry(new URL(action.target, location.origin))
				if (redirect?.kind === 'authorize') change(redirect)
			}
			await login({
				kind: 'openid',
				provider: action.provider,
				body: { ...action.body, totp_passcode: otp || undefined },
			})
			if (action.target !== '/' && !action.target.startsWith('/oauth/authorize?')) navigate(action.target)
		} catch (e) {
			if (e instanceof Failure && loginNotice(e)) choose(undefined)
			else if (credentials.capture(e)) {
				providerError = zh ? '请重新选择登录服务。' : 'Choose the sign-in provider again.'
			} else if (e instanceof Failure && (e.code === 1017 || e.code === 1039)) {
				challenge = { provider: action.provider, target: action.target }
				providerError = zh
					? '请再次选择刚才的登录服务，然后输入两步验证码。'
					: 'Select the same provider again, then enter your two-factor code.'
			} else
				providerError = zh
					? '登录授权已失效或被拒绝，请重新登录。'
					: 'Sign-in was refused or expired. Please start again.'
		} finally {
			busy = false
			otp = ''
		}
	}
	onMount(() => {
		if (accountsChanged) listMissing = true
		else if (!access && entry?.kind !== 'openid' && entry?.kind !== 'openid-denied') void refresh()
		void discover()
		if (entry?.kind === 'openid') {
			try {
				callback = receive(entry)
			} catch {
				callback = undefined
			}
			if (!callback) choose({ kind: 'invalid' })
			else if (!callback.factor) void finish()
		} else if (entry?.kind === 'openid-denied') {
			try {
				const declined = receiveDenial(entry)
				if (!declined) choose({ kind: 'invalid' })
				else {
					retryTarget = declined.target
					if (declined.factor) challenge = { provider: declined.provider, target: declined.target }
					providerError = zh
						? '你已在登录服务拒绝授权，可以重试或换一种登录方式。'
						: 'You declined access at the sign-in provider. Try again or choose another sign-in method.'
					void tick().then(() => {
						providerMessage?.focus({ preventScroll: true })
						providerMessage?.scrollIntoView({ block: 'center', behavior: 'instant' })
					})
				}
			} catch {
				choose({ kind: 'invalid' })
			}
		}
		return () => scope.abort()
	})
	async function run(op: () => Promise<void>, clock = credentials) {
		if (busy || !clock.ready()) return
		busy = true
		failure = ''
		try {
			await op()
		} catch (e) {
			if (clock.capture(e) || (e instanceof Failure && loginNotice(e) === notice && !!notice)) return
			if (e instanceof Failure && (e.code === 1017 || e.code === 1039)) {
				code = true
				otp = ''
				failure = zh ? '请输入新的两步验证码。' : 'Enter a fresh two-factor code.'
				await tick()
				otpInput?.focus()
			} else if (e instanceof Failure && e.status < 500)
				failure = zh ? '登录失败，请核对账号和密码，或重新登录。' : 'Check your credentials or sign in again.'
			else failure = zh ? '暂时无法连接，请检查网络后重试。' : 'Could not connect. Check your connection.'
		} finally {
			busy = false
		}
	}
	function submit(e: SubmitEvent) {
		e.preventDefault()
		void run(async () => {
			const target = retryTarget
			if (target?.startsWith('/oauth/authorize?')) {
				const redirect = readEntry(new URL(target, location.origin))
				if (redirect?.kind === 'authorize') change(redirect)
			}
			await login({
				kind: 'login',
				body: { username: username.trim(), password, long_token: long, ...(code && { totp_passcode: otp }) },
			})
			if (target && target !== '/' && !target.startsWith('/oauth/authorize?')) navigate(target)
		})
	}
</script>

<main class={['entry', { compact: access?.kind === 'register' }]}>
	<header>
		<Brand />
		<div class="rule"></div>
		<LanguageChoice {language} />
	</header>
	<section class="plate">
		<div class="legend">
			<div class="digits">
				<span class="anchor"></span>
				{zh ? '雪线观测站' : 'Snowline observatory'} <span class="division"></span> 01
			</div>
			<h1>Astering<span>✦</span></h1>
			<strong>{zh ? 'Aster的AI集成工业系统' : 'Aster’s AI-integrated industrial system'}</strong>
		</div>
		<div class="cross"><Plus strokeWidth={1} size={26} /></div>
		<div class="motto">
			{zh ? '记录行动，让一路走来的点滴渐成星群。' : 'Record your steps. Watch a constellation take shape.'}
		</div>
	</section>
	<section class="door">
		{#if access}
			{#if !local && access.kind !== 'invalid'}
				<div role="alert" class="issue">
					{zh
						? '此站点已关闭本地账号服务，请使用组织提供的登录方式。'
						: 'Local accounts are disabled. Use the sign-in method provided by your organization.'}
					<button type="button" class="action" onclick={() => choose()}>
						{zh ? '返回登录' : 'Back to sign in'}
					</button>
				</div>
			{:else if access.kind === 'register' && !access.invitation && unavailable}
				<div role="alert" class="issue">
					{zh ? '无法读取注册设置。' : 'Could not load registration options.'}<button
						type="button"
						class="action"
						onclick={discover}
					>
						{localize('misc.retry', zh ? '重试' : 'Retry')}
					</button><button type="button" class="action" onclick={() => choose()}>
						{zh ? '返回登录' : 'Back to sign in'}
					</button>
				</div>
			{:else}
				{#await openView('access/Account', () => import('../access/Account.svelte'))}
					<p role="status">{zh ? '正在打开账号页面…' : 'Opening account page…'}</p>
				{:then account}
					{#key access}<account.default
							{credentials}
							entry={access}
							{zh}
							registration={auth ? local && !!auth.local?.registration_enabled : undefined}
							signIn={signAfterRegistration}
							back={() => choose()}
						/>{/key}
				{:catch}<p role="alert">
						{zh ? '账号页面加载失败，请重新打开原链接。' : 'Reopen the original link to retry.'}
					</p>{/await}
			{/if}
		{:else if callback?.factor}
			<form
				onsubmit={(e) => {
					e.preventDefault()
					void finish()
				}}
			>
				<h2>{localize('user.auth.totpTitle', zh ? '两步验证' : 'Two-factor verification')}</h2>
				<CooldownMessage {zh} clock={credentials} />
				<label>
					{localize('user.auth.totpTitle', zh ? '两步验证码' : 'Verification code')}<input
						required
						autocomplete="one-time-code"
						inputmode="numeric"
						bind:value={otp}
					/>
				</label>
				<button type="submit" class="primary action" disabled={locked}>
					{zh ? '完成登录' : 'Finish sign-in'}<ArrowRight class="flow-icon" size={18} />
				</button>
				<button type="button" class="action" disabled={busy} onclick={() => choose()}>
					{localize('misc.cancel', zh ? '取消' : 'Cancel')}
				</button>
			</form>
		{:else}
			<form onsubmit={submit}>
				<div class="top">
					<KeyRound size={20} />
					<div class="tape"></div>
				</div>
				<h2>{localize('user.auth.login', zh ? '登录工作台' : 'Sign in')}</h2>
				{#if site?.demo_mode_enabled}<p class="notice">
						{zh ? '演示环境，请勿保存重要资料。' : 'Demo site. Do not store important data here.'}
					</p>{/if}
				{#if site?.motd?.trim()}<p class="notice bulletin">{site.motd}</p>{/if}
				{#if entry?.kind === 'remove'}<p class="notice">
						{zh
							? '请先登录要注销的账号，再核对注销申请。'
							: 'Sign in to the account you wish to delete to review the request.'}
					</p>
				{:else if entry?.kind === 'authorize'}<p class="notice">
						{zh ? '登录后可核对应用权限，再决定是否授权。' : 'Review app access after signing in.'}
					</p>{/if}
				{#if notice}<p class="notice session-rejected" role="status">
						{reasons[notice][zh ? 0 : 1]}
					</p>{:else if offline}
					<CooldownMessage {zh} clock={renewal} />
					<p class="issue">
						{zh ? '无法恢复登录。' : 'Unable to restore your session.'}
						<button
							type="button"
							class="action"
							disabled={busy || !!renewal.seconds}
							onclick={() => run(() => login({ kind: 'resume' }), renewal)}
						>
							{localize('misc.retry', zh ? '重试' : 'Retry')}
						</button>
					</p>{/if}
				<CooldownMessage {zh} clock={credentials} />
				{#if failure}<p class="issue" role="alert">{failure}</p>{/if}
				{#if partialSignOut}
					<p role="alert">
						{zh
							? '当前登录已退出，其他账号的退出状态尚未确认。请核对后重试。'
							: 'Your current session ended. We could not confirm the remaining sign-outs. Review and retry.'}
					</p>
					<SignOutAll
						{zh}
						busy={locked}
						action={() =>
							run(async () => {
								await retryClearBrowser(scope.signal)
								generation++
								known = []
								listMissing = false
								cleared()
							})}
					/>
				{/if}
				{#if listMissing}
					<button type="button" class="action" disabled={locked} onclick={() => run(refresh)}>
						{zh ? '重新加载此浏览器记住的账号' : 'Reload remembered accounts'}
					</button>
				{/if}
				{#each known as entry (entry.session_id)}
					<div class="remember">
						<button
							type="button"
							disabled={locked}
							class="action"
							onclick={() => run(() => login({ kind: 'switch', session_id: entry.session_id! }))}
						>
							{entry.name || entry.username}<ArrowRight class="flow-icon" size={16} />
						</button>
						<button
							type="button"
							disabled={locked}
							class="icon-key"
							aria-label={(zh ? '从此设备移除 ' : 'Forget ') + entry.username}
							onclick={() =>
								run(async () => {
									await forget(entry.session_id!, scope.signal)
									await refresh()
								})}
						>
							<X size={16} />
						</button>
					</div>
				{/each}
				{#if local || directory}
					<label>
						{directory && !local
							? zh
								? '组织账号'
								: 'Directory username'
							: localize('user.auth.usernameEmail', zh
								? '用户名或邮箱'
								: 'Username or email')}
						<input
							autocomplete="username"
							required
							autocapitalize="off"
							spellcheck="false"
							bind:value={username}
						/>
					</label>
					<label for="password">{localize('user.auth.password', zh ? '密码' : 'Password')}</label>
					<div class="password">
						<input
							id="password"
							type={shown ? 'text' : 'password'}
							required
							autocomplete="current-password"
							bind:value={password}
						/>
						<button
							type="button"
							class="icon-key"
							aria-label={shown ? (localize('user.auth.hidePassword', zh ? '隐藏密码' : 'Hide password')) : localize('user.auth.showPassword', zh ? '显示密码' : 'Show password')}
							onclick={() => (shown = !shown)}
						>
							{#if shown}<EyeOff size={18} />{:else}<Eye size={18} />{/if}
						</button>
					</div>
					{#if code}<label>
							{localize('user.auth.totpTitle', zh ? '两步验证码' : 'Verification code')}<input
								bind:this={otpInput}
								required
								autocomplete="one-time-code"
								inputmode="numeric"
								bind:value={otp}
							/>
						</label>{/if}
					<label class="stay">
						<input type="checkbox" bind:checked={long} />{localize('user.auth.remember', zh ? '保持登录状态' : 'Stay signed in')}
					</label>
					<button class="action primary" type="submit" disabled={locked}>
						{busy ? (localize('user.auth.authenticating', zh ? '正在验证…' : 'Verifying…')) : localize('user.auth.login', zh ? '登录' : 'Sign in')}
						<ArrowRight class="flow-icon" size={20} />
					</button>
					{#if local}
						<div class="more">
							<button
								class="action"
								type="button"
								disabled={busy}
								onclick={() => choose({ kind: 'recover' })}
							>
								{localize('user.auth.forgotPassword', zh ? '忘记密码？' : 'Forgot password?')}
							</button>
							{#if auth?.local?.registration_enabled}<button
									class="action"
									type="button"
									disabled={busy}
									onclick={() => choose({ kind: 'register' })}
								>
									{localize('user.auth.createAccount', zh ? '创建账号' : 'Create account')}
								</button>{/if}
						</div>
					{/if}
				{:else if !providers.length}<p class="issue">
						{zh
							? '当前没有可用的登录方式，请联系管理员。'
							: 'No sign-in method is available. Contact your administrator.'}
					</p>
				{/if}
				{#if unavailable}<div class="more" role="status">
						{zh ? '其他登录方式未加载' : 'Other sign-in options unavailable'}<button
							disabled={busy}
							type="button"
							class="action"
							onclick={discover}
						>
							{localize('misc.retry', zh ? '重试' : 'Retry')}
						</button>
					</div>{/if}
				{#if providerError}<p class="issue" role="alert" tabindex="-1" bind:this={providerMessage}>
						{providerError}
					</p>{/if}
				{#each providers as provider (provider.key)}
					<button class="action provider" type="button" disabled={locked} onclick={() => external(provider)}>
						{zh ? '使用 ' + provider.name + ' 登录' : 'Sign in with ' + provider.name}<ArrowRight class="flow-icon" size={18} />
					</button>
				{/each}
			</form>
		{/if}
	</section>
	<footer>
		<SourceLink {zh} />
		<span class="digits">Astering / AGPL-3.0</span><a href="/credits/YHMX.txt" target="_blank" rel="noopener">
			YHMX · Field Terminal (2026) · CC BY-NC 4.0
		</a>
		{#if privacy}<a href={privacy} target="_blank" rel="noopener noreferrer">
				{zh ? '隐私政策' : 'Privacy policy'}
			</a>{/if}
		{#if imprint}<a href={imprint} target="_blank" rel="noopener noreferrer">
				{zh ? '法律声明' : 'Legal notice'}
			</a>{/if}
	</footer>
</main>

<style>
	.more {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		align-items: center;
		margin-top: 8px;
		gap: 4px;
		font-size: 0.875rem;
	}
	.more .action {
		padding: 8px 0;
		min-height: 44px;
		background: transparent;
		border: 0;
	}
	.provider {
		width: 100%;
		margin-top: 12px;
		justify-content: space-between;
		white-space: normal;
		overflow-wrap: anywhere;
		min-height: 46px;
	}
	.bulletin {
		overflow-wrap: anywhere;
		white-space: pre-wrap;
		max-block-size: min(8rem, 24dvh);
		overflow-y: auto;
	}
	.notice {
		font-size: 0.875rem;
		line-height: 1.55;
		border-left: 3px solid var(--accent);
		padding-inline-start: 10px;
	}
	form,
	.door {
		min-width: 0;
	}

	.entry {
		margin: auto;
		min-height: 100%;
		width: 100%;
		background: var(--paper);
		display: grid;
		grid-template-rows: auto 1fr auto;
		grid-template-columns: 58% 42%;
		overflow: auto;
	}
	header,
	footer {
		grid-column: 1/-1;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 16px;
		padding: 10px clamp(16px, 3vw, 54px);
		border-bottom: 1px solid var(--line);
		flex-wrap: wrap;
	}
	footer {
		border: 0;
		border-top: 1px solid var(--line);
		font-size: 0.72rem;
		color: var(--muted);
		gap: 10px;
	}
	.rule {
		flex: 1;
		height: 1px;
		background: var(--line);
	}
	.plate {
		isolation: isolate;
		position: relative;
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		gap: 18rem;
		padding: clamp(28px, 5vw, 110px);
		color: #171819;
		background: #dedfdd url('../art/scene-01.webp') center / cover no-repeat;
		overflow: hidden;
	}
	.plate:after {
		position: absolute;
		inset: 0;
		z-index: -1;
		content: '';
		background: linear-gradient(#f5f5f3 0%, #f5f5f3c4 19%, transparent 50%);
	}
	.plate .digits {
		display: flex;
		gap: 12px;
		align-items: center;
		font-size: 0.78rem;
	}
	.anchor {
		width: 12px;
		height: 12px;
		background: var(--hot);
		transform: rotate(45deg);
		border: 3px solid var(--accent);
		outline: 1px solid;
	}
	.division {
		display: inline-block;
		width: 48px;
		height: 1px;
		background: currentColor;
	}
	h1 {
		font: 860 clamp(38px, 9vw, 260px)/0.95 var(--display);
		letter-spacing: -0.034em;
		margin: 4vh 0 12px -0.04em;
	}
	h1 span {
		display: inline-block;
		font: 500 0.27em var(--font);
		color: #0065b3;
		vertical-align: top;
		transform: translate(-0.14em, -0.08em);
	}
	strong {
		font-size: clamp(1rem, 1.8vw, 2.1rem);
		letter-spacing: -0.035em;
	}
	.cross {
		position: absolute;
		top: 2.4vw;
		right: 2.4vw;
	}
	.motto {
		background: #171819;
		color: white;
		padding: 10px 16px;
		font-weight: 600;
		align-self: start;
		border-left: 8px solid var(--accent);
		font-size: clamp(0.875rem, 1.08vw, 1.25rem);
	}
	.door {
		background: var(--surface);
		display: grid;
		align-items: center;
		padding: clamp(28px, 5vw, 120px);
	}
	form {
		margin: 0 auto;
		width: min(100%, 25rem);
		min-width: 0;
	}
	.top,
	.remember {
		display: flex;
		align-items: center;
		gap: 8px;
		justify-content: space-between;
	}
	.remember {
		border-bottom: 1px solid var(--line);
	}
	.remember .action {
		overflow-wrap: anywhere;
		justify-content: space-between;
		flex: 1;
	}
	h2 {
		font-size: clamp(1.7rem, 2.6vw, 3rem);
		letter-spacing: -0.04em;
		margin: 12px 0 32px;
	}
	label {
		display: block;
		font-weight: 660;
		font-size: 0.875rem;
		margin: 20px 0 7px;
	}
	label input:not([type='checkbox']) {
		margin-top: 7px;
	}
	input:not([type='checkbox']) {
		width: 100%;
		min-height: 48px;
		padding: 10px 12px;
		font-size: 1rem;
		color: var(--ink);
		font-weight: 440;
		background: var(--paper);
		border: 1px solid var(--line);
		border-bottom: 2px solid var(--muted);
		border-radius: 0;
	}
	.password {
		position: relative;
	}
	.password input {
		padding-inline-end: 50px;
	}
	.password button {
		position: absolute;
		top: 2px;
		inset-inline-end: 2px;
		height: 44px;
		width: 44px;
	}
	.stay {
		display: flex;
		gap: 8px;
		align-items: center;
		min-height: 42px;
		font-weight: 470;
		margin: 8px 0 24px;
	}
	.stay input {
		accent-color: var(--blue);
		margin: 0;
		width: 17px;
		height: 17px;
	}
	.primary {
		justify-content: space-between;
		padding: 10px 18px;
		width: 100%;
	}
	@media (max-width: 760px) {
		.entry {
			display: flex;
			flex-direction: column;
		}
		.door {
			flex: 1;
			padding: 24px max(20px, 6vw);
		}
		.plate {
			gap: 0;
			min-height: clamp(116px, 23dvh, 225px);
			background-position: center 58%;
			padding: 22px max(20px, 6vw);
			justify-content: center;
			overflow: clip;
			flex-shrink: 0;
		}
		.plate:after {
			background: linear-gradient(90deg, #f5f5f3e8, transparent);
		}
		.plate .digits,
		.motto {
			display: none;
		}
		h1 {
			font-size: clamp(40px, 14vw, 90px);
			margin: 0 0 8px;
		}
		strong {
			font-size: 0.86rem;
			background: #f5f5f3;
		}
		.top {
			display: none;
		}
		h2 {
			margin: 0 0 20px;
		}
		header {
			padding: 4px 14px;
		}
	}
	@media (max-height: 530px) and (max-width: 760px) {
		.plate {
			display: none;
		}
	}
	@media (max-width: 760px) and (max-height: 840px) {
		.compact .plate {
			padding-block: 12px;
			min-height: 74px;
		}
		.compact strong {
			display: none;
		}
		.compact h1 {
			font-size: clamp(34px, 10vw, 46px);
			margin: 0;
		}
		.compact .door {
			padding-block: 16px;
		}
	}
</style>
