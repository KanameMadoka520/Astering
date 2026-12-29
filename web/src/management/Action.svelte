<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import * as sdk from '@sdk/sdk.gen'
	import type { AccountManagementUser, AccountManagementResult } from '@sdk/types.gen'
	import { onMount } from 'svelte'
	import { Failure } from '../core/session'
	import { check, type PanelProps } from './access'
	import { failure, actions, statusName, units, type Operation } from './model'
	let {
		session,
		lang,
		row,
		action,
		checking,
		denied,
		close,
		success,
	}: Pick<PanelProps, 'session' | 'lang'> & {
		row: AccountManagementUser
		action: Operation
		checking: boolean
		denied: () => void
		close: (refresh: boolean) => void
		success: (data: AccountManagementResult) => void
	} = $props()
	let dialog: HTMLDialogElement
	let zh = $derived(lang === 'zh-CN'),
		busy = $state(false),
		reason = $state(''),
		username = $state(''),
		error = $state(''),
		failed = $state(false)
	let label = $derived(
		action === 'revoke'
			? zh
				? '撤销访问'
				: 'Revoke access'
			: action === 'disable'
				? zh
					? '停用账号'
					: 'Disable account'
				: zh
					? '启用账号'
					: 'Enable account',
	)
	const ctl = new AbortController()
	onMount(() => {
		dialog.showModal()
		return () => {
			ctl.abort()
			dialog.close()
		}
	})
	async function submit(e: SubmitEvent) {
		e.preventDefault()
		if (
			checking ||
			busy ||
			failed ||
			username !== row.username ||
			!actions(row, session.user.id).includes(action)
		)
			return
		busy = true
		error = ''
		const owner = session,
			signal = ctl.signal,
			opts = { client: owner.client, signal, path: { id: row.id } }
		const body = { confirm_username: username, reason: reason.trim() }
		try {
			const result =
				action === 'revoke'
					? await sdk.systemAccountsRevokeAccess({ ...opts, body })
					: await sdk.systemAccountsStatus({
							...opts,
							body: { ...body, expected_status: row.status, status: action === 'disable' ? 2 : 0 },
						})
			check(owner, signal)
			success(result.data)
		} catch (e) {
			if (signal.aborted || owner.signal.aborted) return
			if (e instanceof Failure && e.status === 403) return denied()
			// A lost receipt may hide a completed write. Require a fresh read before another attempt.
			failed = !(e instanceof Failure && [400, 422, 429].includes(e.status))
			error = failure(e, zh)
		} finally {
			busy = false
		}
	}
</script>

<dialog
	class="mg-modal"
	bind:this={dialog}
	oncancel={(e) => {
		e.preventDefault()
		if (!busy) close(failed)
	}}
	aria-labelledby="access-heading"
>
	<form class="mg-stack" onsubmit={submit} autocomplete="off">
		<h2 id="access-heading">{label} · @{row.username}</h2>
		<p>{row.name ? row.name + ' · ' : ''}#{row.id} · {statusName(row.status, zh)}</p>
		<div class="mg-caution">
			<p>
				{zh
					? '同时撤销此人及其机器人的会话、API 令牌和未兑换的授权码，停止阿罗娜任务。已有项目共享和公开链接保留。'
					: 'Revokes sessions, API tokens and pending codes for this account and its bots. Arona jobs stop. Project shares and public links remain.'}
			</p>
			<p>
				{zh
					? '当前记录包含 ' +
						row.sessions +
						' 个会话、' +
						row.api_tokens +
						' 个令牌和 ' +
						row.bots +
						' 个机器人。'
					: units(row.sessions, 'session') +
						', ' +
						units(row.api_tokens, 'token') +
						' and ' +
						units(row.bots, 'bot') +
						' on record.'}
			</p>
			{#if action === 'revoke'}<p>
					{zh
						? '登录权限保持原状，活跃账号可重新登录。'
						: 'The current status is unchanged. Active users can sign in again.'}
				</p>
			{:else if action === 'disable'}<p>
					{zh
						? '停用期间不能登录，已有资料将保留。'
						: 'The account cannot sign in while disabled. Data is preserved.'}
				</p>
			{:else}<p>
					{zh ? '恢复登录权限。旧令牌不会恢复。' : 'Sign-in will resume. Old tokens stay invalid.'}
				</p>{/if}
		</div>
		<label>
			{zh ? '原因（可选，写入管理记录）' : 'Reason (optional, recorded in audit log)'}<textarea
				rows="2"
				maxlength="250"
				bind:value={reason}
				readonly={busy}></textarea>
		</label>
		<label>
			{zh ? '输入用户名确认' : 'Enter username to confirm'} · {row.username}<input
				bind:value={username}
				required
				readonly={busy}
				autocapitalize="off"
				spellcheck="false"
			/>
		</label>
		{#if error}<p class="mg-error" role="alert">{error}</p>{/if}
		{#if checking}<p role="status">{zh ? '正在重新核对权限…' : 'Rechecking access…'}</p>{/if}
		<div class="mg-actions">
			<button class="action" type="button" aria-disabled={busy} onclick={() => !busy && close(failed)}>
				{failed ? (zh ? '返回核对' : 'Review list') : localize('misc.cancel', zh ? '取消' : 'Cancel')}
			</button>
			<button
				class="action mg-danger"
				disabled={username !== row.username}
				aria-disabled={busy || failed || checking || username !== row.username}
			>
				{busy ? (zh ? '正在提交…' : 'Saving…') : label}
			</button>
		</div>
	</form>
</dialog>
