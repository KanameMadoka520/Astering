<script lang="ts">
	import { localize } from '../../i18n/messages.svelte'
	import * as sdk from '@sdk/sdk.gen'
	import type { AdminUser } from '@sdk/types.gen'
	import { onMount } from 'svelte'
	import { check, type PanelProps } from '../access'
	import { adminFailure, freshUser, local } from './service'
	import { statusName } from '../model'
	import { validPassword } from '../../settings/model'
	let {
		session,
		lang,
		user,
		close,
	}: Pick<PanelProps, 'session' | 'lang'> & { user: AdminUser | null; close: (done?: string) => void } =
		$props()
	let zh = $derived(lang === 'zh-CN')
	const ctl = new AbortController()
	let dialog: HTMLDialogElement
	onMount(() => {
		dialog.showModal()
		return () => {
			ctl.abort()
			dialog.close()
		}
	})
	type Job = 'create' | 'role' | 'status' | 'password' | 'link' | 'scheduled' | 'now'
	let labels = $derived<Record<Job, string>>({
		create: zh ? '创建用户' : 'Create user',
		role: user?.is_admin
			? zh
				? '移除管理角色'
				: 'Remove administrator role'
			: zh
				? '授予管理角色'
				: 'Grant administrator role',
		status: zh ? '修改状态' : 'Change status',
		password: zh ? '设置新密码' : 'Set password',
		link: zh ? '发送重置邮件' : 'Send password reset',
		scheduled: zh ? '发送注销确认邮件' : 'Email deletion request',
		now: zh ? '立即注销' : 'Remove immediately',
	})
	let choices = $derived.by(() => {
		const items: Job[] = ['status']
		if (!user) return [] as Job[]
		if (!user.bot_owner_id || user.is_admin) items.push('role')
		if (local(user)) items.push('password', 'link')
		if (!user.bot_owner_id) items.push('scheduled', 'now')
		return items
	})
	let job = $state<Job>('status'),
		name = $state(''),
		username = $state(''),
		password = $state(''),
		repeated = $state(''),
		email = $state(''),
		confirm = $state(''),
		error = $state(''),
		busy = $state(false),
		reviewed = $state(false),
		admin = $state(false),
		skip = $state(false),
		status = $state(-1)
	let target = $derived(user?.username ?? username.trim()),
		current = $derived(user ? job : 'create')
	let passwordOK = $derived(
		!(current === 'create' || current === 'password') || (validPassword(password) && password === repeated),
	)
	let ready = $derived(
		!busy &&
			passwordOK &&
			!!target &&
			(!user || confirm === target) &&
			(current !== 'status' || (status >= 0 && status <= 3 && status !== user?.status)) &&
			(!(current === 'now' || current === 'role' || (current === 'create' && (admin || skip))) || reviewed),
	)
	async function submit(e: SubmitEvent) {
		e.preventDefault()
		if (!ready || (user && (user.id === session.user.id || !choices.includes(job)))) return
		busy = true
		error = ''
		const signal = ctl.signal,
			ctx = { client: session.client, signal }
		try {
			if (!user) {
				await sdk.adminUsersCreate({
					...ctx,
					body: {
						name: name.trim(),
						username: username.trim(),
						password,
						email: email.trim(),
						is_admin: admin,
						skip_email_confirm: skip,
						language: lang,
					},
				})
			} else {
				const path = { id: await freshUser(session, user, signal) }
				switch (job) {
					case 'role':
						await sdk.adminUsersPatchAdmin({ ...ctx, path, body: { is_admin: !user.is_admin } })
						break
					case 'status':
						await sdk.adminUsersPatchStatus({ ...ctx, path, body: { status } })
						break
					case 'password':
						await sdk.adminUsersSetPassword({ ...ctx, path, body: { new_password: password } })
						break
					case 'link':
						await sdk.adminUsersPasswordResetEmail({ ...ctx, path })
						break
					case 'scheduled':
					case 'now':
						await sdk.adminUsersDelete({ ...ctx, path, query: { mode: job } })
						break
					default:
						return
				}
			}
			check(session, signal)
			close(
				'@' +
					target +
					' · ' +
					(current === 'link' || current === 'scheduled'
						? zh
							? '已提交邮件请求，请核对投递结果。'
							: 'Mail requested. Check delivery.'
						: labels[current] + (zh ? '已完成' : ' completed')),
			)
			if (current === 'now') void session.cache.invalidateQueries({ queryKey: ['projects'] })
		} catch (e) {
			error = adminFailure(e, zh)
		} finally {
			password = ''
			repeated = ''
			reviewed = false
			busy = false
		}
	}
</script>

<dialog
	class="mg-modal"
	aria-labelledby="admin-title"
	bind:this={dialog}
	oncancel={(e) => {
		e.preventDefault()
		if (!busy) close()
	}}
>
	<form class="mg-stack" onsubmit={submit} autocomplete="off">
		<h2 id="admin-title">{user ? '@' + user.username + ' · #' + user.id : labels.create}</h2>
		{#if user}
			<p>
				{user.email ?? '—'} · {statusName(user.status, zh)} · {user.is_admin
					? zh
						? '站点管理员'
						: 'Site admin'
					: zh
						? '成员'
						: 'Member'}
			</p>
			{#if user.auth_provider}<p>{user.auth_provider}</p>{/if}
			<label>
				{zh ? '本次操作' : 'Action'}
				<select
					bind:value={job}
					disabled={busy}
					onchange={() => {
						confirm = ''
						password = ''
						repeated = ''
						reviewed = false
						error = ''
					}}
				>
					{#each choices as key}<option value={key}>{labels[key]}</option>{/each}
				</select>
			</label>
			{#if job === 'status'}
				<label>
					{zh ? '新的登录状态' : 'New status'}
					<select bind:value={status} disabled={busy}>
						<option value={-1} disabled>{zh ? '选择状态' : 'Select status'}</option>
						{#each [0, 1, 2, 3] as value}
							<option {value} disabled={user.status === value}>{statusName(value, zh)}</option>
						{/each}
					</select>
				</label>
				<p>
					{zh
						? '改为非正常状态将使现有会话失效。改回正常前请先核实账号归属和邮箱。'
						: 'Non-active status invalidates sessions. Verify ownership and email before activation.'}
				</p>
			{:else if job === 'role'}
				<p class="mg-caution">
					{zh
						? '站点管理员可查看用户邮箱、管理账号和项目归属。请先核对授权范围。'
						: 'Site administrators can see email addresses, manage users and reassign projects. Check the intended privileges.'}
				</p>
			{:else if job === 'now'}
				<p class="mg-caution">
					{zh
						? '此操作不会等待邮件确认。账号与其私人项目将立即删除，无法撤销。先确保资料已交接。'
						: 'Permanent removal starts immediately without email confirmation. Transfer data before deleting this account and its private projects.'}
				</p>
			{:else if job === 'scheduled'}
				<p>
					{zh
						? '只有用户通过邮件确认，才会安排在 72 小时后注销。'
						: 'Deletion starts 72 hours after the recipient confirms by email.'}
				</p>
			{:else if job === 'password'}<p>
					{zh
						? '设置密码将撤销登录会话。不会自动恢复已停用的账号。'
						: 'This revokes sessions and does not reactivate the account.'}
				</p>
			{/if}
		{:else}
			<label>
				{localize('user.auth.username', zh ? '用户名' : 'Username')}<input
					required
					maxlength="250"
					bind:value={username}
					disabled={busy}
					autocapitalize="off"
				/>
			</label>
			<label>
				{zh ? '显示名称（可选）' : 'Display name (optional)'}<input
					maxlength="250"
					bind:value={name}
					disabled={busy}
				/>
			</label>
			<label>
				{zh ? '联系邮箱' : 'Email'}<input
					type="email"
					required
					maxlength="320"
					bind:value={email}
					disabled={busy}
				/>
			</label>
			<label class="mg-check">
				<input type="checkbox" bind:checked={admin} disabled={busy} onchange={() => (reviewed = false)} />{zh
					? '授予站点管理员角色'
					: 'Grant site administration'}
			</label>
			<label class="mg-check">
				<input type="checkbox" bind:checked={skip} disabled={busy} onchange={() => (reviewed = false)} />{zh
					? '已核实邮箱，跳过验证'
					: 'Email already verified, skip verification'}
			</label>
		{/if}
		{#if current === 'password' || current === 'create'}
			<label>
				{zh ? '新密码' : 'New password'}<input
					required
					type="password"
					autocomplete="new-password"
					bind:value={password}
					disabled={busy}
				/>
				<small>
					{zh
						? '至少 8 个字符，UTF-8 编码不超过 72 字节。'
						: 'At least 8 characters and at most 72 UTF-8 bytes.'}
				</small>
			</label>
			<label>
				{zh ? '再次输入新密码' : 'Repeat new password'}<input
					type="password"
					required
					autocomplete="new-password"
					bind:value={repeated}
					disabled={busy}
				/>
			</label>
			{#if repeated && !passwordOK}<p role="status">
					{zh ? '请检查密码长度和两次输入是否一致。' : 'Check password length and matching values.'}
				</p>{/if}
		{/if}
		{#if user}
			<label>
				{zh ? '输入用户名确认' : 'Enter username to confirm'} · {user.username}<input
					required
					bind:value={confirm}
					disabled={busy}
					autocapitalize="off"
					spellcheck="false"
				/>
			</label>
		{/if}
		{#if current === 'role' || current === 'now' || (current === 'create' && (admin || skip))}
			<label class="mg-check">
				<input required type="checkbox" bind:checked={reviewed} disabled={busy} />{zh
					? '已核对账号并了解操作影响'
					: 'I verified the account and understand the impact'}
			</label>
		{/if}
		{#if error}<p class="mg-error" role="alert">{error}</p>{/if}
		<div class="mg-actions">
			<button type="button" class="action" onclick={() => close()} disabled={busy}>
				{localize('misc.cancel', zh ? '取消' : 'Cancel')}
			</button>
			<button class={['action', current === 'now' ? 'mg-danger' : 'primary']} disabled={!ready}>
				{labels[current]}
			</button>
		</div>
	</form>
</dialog>
