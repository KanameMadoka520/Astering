<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import * as sdk from '@sdk/sdk.gen'
	import { onDestroy } from 'svelte'
	import { MailCheck, RotateCw, Save, Send } from '@lucide/svelte'
	import { sensitive, check, type PanelProps } from './access'
	import { failure, mailDraft, validateMail } from './model'
	import type { MailSettings, MailSettingsWritable } from '@sdk/types.gen'
	import { Failure } from '../core/session'
	let { session, lang, nav }: PanelProps = $props()
	let zh = $derived(lang === 'zh-CN')
	const read = createQuery(() => ({
		...sensitive,
		refetchOnWindowFocus: false,
		queryKey: ['management', 'smtp', session.user.id],
		queryFn: async ({ signal }) => {
			const result = await sdk.systemMailSettings({ client: session.client, signal })
			check(session, signal)
			return result.data
		},
	}))
	const ctl = new AbortController()
	onDestroy(() => ctl.abort())
	let original = $state.raw<MailSettings>(),
		draft = $state<MailSettingsWritable>({})
	let secret = $state(''),
		clear = $state(false),
		review = $state(false),
		busy = $state(false),
		error = $state(''),
		saved = $state(false),
		stale = $state(false),
		recipient = $state(''),
		testBusy = $state(false),
		testError = $state(''),
		testAccepted = $state(false)
	let changed = $derived(
		!!original && (!!secret || clear || JSON.stringify(mailDraft(original)) !== JSON.stringify(draft)),
	)
	let warning = $derived(
		!!original &&
			(clear ||
				draft.skip_tls_verify ||
				(original.enabled && !draft.enabled) ||
				(draft.enabled && draft.auth_type === 'none')),
	)
	function reset(data: MailSettings) {
		original = data
		draft = mailDraft(data)
		clear = false
		review = false
		secret = ''
		saved = false
		error = ''
		stale = false
		testError = ''
		testAccepted = false
	}
	$effect(() => {
		if (!original && read.data) reset(read.data)
	})
	$effect(() =>
		nav.guard(
			(quit) =>
				!busy &&
				(!changed ||
					(!quit &&
						window.confirm(zh ? '离开将放弃尚未保存的发信配置。' : 'Discard unsaved mail settings?'))),
		),
	)
	async function reload() {
		if (
			busy ||
			(changed &&
				!window.confirm(zh ? '重新加载将丢弃当前修改，继续吗？' : 'Reload and discard unsaved changes?'))
		)
			return
		const result = await read.refetch()
		if (result.isSuccess) reset(result.data)
	}
	async function submit(e: SubmitEvent) {
		e.preventDefault()
		if (!original || busy || testBusy || stale || !changed || read.isFetching || (warning && !review)) return
		const body = { ...draft, clear_password: clear, ...(secret && !clear ? { password: secret } : {}) }
		error = validateMail(original, body, zh)
		if (error) return
		busy = true
		saved = false
		try {
			const { data } = await sdk.systemSaveMailSettings({ client: session.client, body, signal: ctl.signal })
			check(session, ctl.signal)
			reset(data)
			saved = true
			session.cache.setQueryData(['management', 'smtp', session.user.id], data)
			await session.cache.invalidateQueries({ queryKey: ['settings', 'capabilities'] })
		} catch (e) {
			stale = e instanceof Failure && e.status === 409
			error = failure(e, zh)
		} finally {
			busy = false
			secret = ''
			review = false
		}
	}
	async function sendTest(e: SubmitEvent) {
		e.preventDefault()
		if (!original?.enabled || changed || stale || busy || testBusy || read.isFetching || !recipient.trim())
			return
		testBusy = true
		testError = ''
		testAccepted = false
		try {
			await sdk.systemTestMail({
				client: session.client,
				body: { recipient: recipient.trim(), revision: original.revision ?? 0 },
				headers: { 'Accept-Language': lang },
				signal: ctl.signal,
			})
			check(session, ctl.signal)
			testAccepted = true
		} catch (e) {
			if (ctl.signal.aborted) return
			stale = e instanceof Failure && e.status === 409
			testError =
				e instanceof Failure && [422, 429, 502, 504].includes(e.status) && e.detail
					? e.detail
					: failure(e, zh)
		} finally {
			testBusy = false
		}
	}
</script>

<div class="mg-stack" style="max-width:920px">
	<div class="mg-line">
		<p>
			{zh
				? '站点邮件用于账号验证、密码重置和通知。'
				: 'Site email is used for verification, password recovery and notifications.'}
		</p>
		<button class="action" disabled={busy || testBusy || read.isFetching} onclick={reload}>
			<RotateCw size={15} />{zh ? '重新加载' : 'Reload'}
		</button>
	</div>
	{#if read.isError}<p role="alert" class="mg-error">{failure(read.error, zh)}</p>
	{:else if original}
		<form
			class="mg-stack"
			onsubmit={submit}
			autocomplete="off"
			oninput={(e) => {
				if ((e.target as HTMLInputElement).name !== 'review') review = false
				saved = false
				error = ''
				testAccepted = false
				testError = ''
			}}
		>
			<fieldset class="mg-stack mg-block" disabled={busy || testBusy || read.isFetching}>
				<div class="mg-line">
					<label class="mg-check">
						<input type="checkbox" bind:checked={draft.enabled} />{zh
							? '启用 SMTP 发信'
							: 'Enable SMTP delivery'}
					</label>
					<span class="mg-muted">
						{original.source === 'saved'
							? zh
								? '站点设置'
								: 'Saved settings'
							: zh
								? '部署环境'
								: 'Deployment defaults'} · REV {original.revision ?? 0}
					</span>
				</div>
				<div class="mg-fields">
					<label>
						{zh ? 'SMTP 主机' : 'SMTP host'}<input
							bind:value={draft.host}
							required={draft.enabled}
							placeholder="smtp.example.org"
							maxlength="253"
							spellcheck="false"
							autocapitalize="off"
						/>
					</label>
					<label>
						{zh ? '端口' : 'Port'}<input bind:value={draft.port} type="number" min="1" max="65535" required />
					</label>
					<label>
						{zh ? '发信邮箱' : 'Sender address'}<input
							bind:value={draft.from_email}
							required={draft.enabled}
							type="email"
							placeholder="mail@example.org"
							maxlength="320"
						/>
					</label>
				</div>
				<div class="mg-fields">
					<label>
						{zh ? '连接加密' : 'Transport'}<select bind:value={draft.tls_mode}>
							<option value="auto">{zh ? '自动' : 'Automatic'}</option><option value="starttls">
								STARTTLS
							</option><option value="tls">TLS</option>
						</select><small>
							{zh
								? '通常 465 用 TLS，587 用 STARTTLS，以服务商要求为准。'
								: 'Providers usually use TLS on 465 or STARTTLS on 587. Check their instructions.'}
						</small>
					</label>
					<label>
						{zh ? '身份认证' : 'Authentication'}<select bind:value={draft.auth_type}>
							<option value="plain">PLAIN</option><option value="login">LOGIN</option><option
								value="cram-md5"
							>
								CRAM-MD5
							</option><option value="none">{zh ? '无认证' : 'None'}</option>
						</select>
					</label>
				</div>
				<div class="mg-fields">
					<label>
						{zh ? 'SMTP 用户名' : 'SMTP username'}<input
							type="text"
							bind:value={draft.username}
							required={draft.enabled && draft.auth_type !== 'none'}
							maxlength="320"
							spellcheck="false"
							autocapitalize="off"
						/>
					</label>
					<label>
						{zh ? 'SMTP 密码或授权码' : 'SMTP password or app key'}<input
							type="password"
							maxlength="4096"
							bind:value={secret}
							disabled={clear}
							autocomplete="new-password"
							placeholder={original.has_password
								? zh
									? '已保存，留空保留'
									: 'Saved, leave blank to keep'
								: zh
									? '当前未设置'
									: 'Not configured'}
						/>
						<small>
							{zh
								? '更换主机或用户名时，请重新输入密码或清除原密码。'
								: 'Re-enter or clear credentials after changing host or username.'}
						</small>
					</label>
				</div>
				<details open={original.skip_tls_verify}>
					<summary>{zh ? '凭据与证书' : 'Credentials & certificates'}</summary>
					{#if original.has_password}<label class="mg-check">
							<input type="checkbox" bind:checked={clear} onchange={() => (secret = '')} />{zh
								? '清除已保存的发信密码'
								: 'Remove stored SMTP password'}
						</label>{/if}
					<label class="mg-check">
						<input type="checkbox" bind:checked={draft.skip_tls_verify} />{zh
							? '跳过 TLS 证书验证（不推荐）'
							: 'Skip TLS certificate verification (unsafe)'}
					</label>
				</details>
				{#if warning && changed}
					<div class="mg-caution">
						{#if clear}<p>{zh ? '现有密码将无法恢复。' : 'The saved password cannot be recovered.'}</p>{/if}
						{#if draft.skip_tls_verify}<p>
								{zh
									? '跳过证书验证可能泄露密码和邮件内容。'
									: 'Disabling verification can expose credentials and messages.'}
							</p>{/if}
						{#if draft.enabled && draft.auth_type === 'none'}<p>
								{zh
									? '请确认服务器允许免认证投递。'
									: 'Check that the server permits delivery without authentication.'}
							</p>{/if}
						{#if original.enabled && !draft.enabled}<p>
								{zh
									? '停用后无法通过本站发送验证和找回邮件。'
									: 'Turning this off blocks verification and password recovery email.'}
							</p>{/if}
						<label class="mg-check">
							<input type="checkbox" name="review" required bind:checked={review} />{zh
								? '已了解影响，仍要保存'
								: 'I understand and want to save'}
						</label>
					</div>
				{/if}
				{#if error}<p class="mg-error" role="alert">{error}</p>{/if}
				{#if saved}<p class="mg-safe mg-row" role="status">
						<MailCheck size={18} />{zh
							? '发信配置已保存，尚未验证实际投递。'
							: 'Saved. Delivery has not been tested.'}
					</p>{/if}
				<div class="mg-actions">
					<button class="action primary" disabled={!changed || stale || (warning && !review)}>
						<Save size={16} />
						{busy
							? localize('misc.saving', zh ? '正在保存…' : 'Saving…')
							: zh
								? '保存发信配置'
								: 'Save mail settings'}
					</button>
					{#if changed}<button type="button" class="action" onclick={() => original && reset(original)}>
							{zh ? '放弃修改' : 'Discard changes'}
						</button>{/if}
				</div>
			</fieldset>
		</form>
		<form class="mg-stack mg-block" onsubmit={sendTest} aria-busy={testBusy}>
			<h3>{zh ? '测试邮件投递' : 'Test mail delivery'}</h3>
			<p class="mg-muted">
				{changed || stale
					? zh
						? '先保存更改或重新加载配置，再发送测试邮件。'
						: 'Save your changes or reload the settings before testing.'
					: !original.enabled
						? zh
							? '启用 SMTP 发信并保存后即可测试。'
							: 'Enable and save SMTP to test delivery.'
						: zh
							? '用已保存的发信配置发送一封测试邮件。请选择你可以查看的邮箱。'
							: 'Send a test message with the saved settings. Use an inbox you can check.'}
			</p>
			<label class="test-address">
				{zh ? '测试收件邮箱' : 'Test recipient'}
				<input
					type="email"
					required
					maxlength="320"
					autocomplete="email"
					placeholder="you@example.org"
					bind:value={recipient}
					disabled={testBusy}
					oninput={() => {
						testError = ''
						testAccepted = false
					}}
				/>
			</label>
			<div class="mg-actions">
				<button
					class="action"
					disabled={!original.enabled ||
						changed ||
						stale ||
						busy ||
						testBusy ||
						read.isFetching ||
						!recipient.trim()}
				>
					<Send size={16} />
					{testBusy
						? zh
							? '正在发送测试邮件…'
							: 'Sending test email…'
						: zh
							? '发送测试邮件'
							: 'Send test email'}
				</button>
			</div>
			{#if testError}<p class="mg-error" role="alert">{testError}</p>{/if}
			{#if testAccepted}<p class="mg-safe mg-row" role="status">
					<MailCheck size={18} />
					{zh
						? '邮件中继已接收测试邮件。请查收收件箱和垃圾邮件。'
						: 'The SMTP relay accepted the test email. Check your inbox and spam folder.'}
				</p>{/if}
		</form>
	{:else}<p role="status">{zh ? '正在读取发信配置…' : 'Reading mail settings…'}</p>{/if}
</div>

<style>
	fieldset {
		margin: 0;
	}
	.test-address {
		display: grid;
		gap: 0.4rem;
		max-width: 24rem;
	}
</style>
