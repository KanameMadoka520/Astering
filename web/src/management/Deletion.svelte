<script lang="ts">
	import * as sdk from '@sdk/sdk.gen'
	import { onDestroy } from 'svelte'
	import { Undo2, Mail, TriangleAlert } from '@lucide/svelte'
	import { Failure } from '../core/session'
	import { identity } from '../settings/service'
	import { scheduled, check, type PanelProps } from './access'
	import { failure, stamp } from './model'
	let { nav, session, lang, confirmation = $bindable() }: PanelProps & { confirmation: string } = $props()
	let zh = $derived(lang === 'zh-CN'),
		local = $derived(session.user.is_local_user !== false),
		at = $derived(session.user.deletion_scheduled_at),
		pending = $derived(scheduled(at))
	let password = $state(''),
		confirm = $state(false),
		busy = $state(false),
		error = $state(''),
		success = $state(''),
		requested = $state(false)
	const controller = new AbortController()
	onDestroy(() => controller.abort())
	let mode = $derived(pending || requested ? 'cancel' : confirmation ? 'confirm' : 'request')
	async function submit(event: SubmitEvent) {
		event.preventDefault()
		if (busy || (!confirm && mode !== 'cancel') || (!password && local && mode !== 'confirm')) return
		const job = mode
		const opts = { client: session.client, signal: controller.signal }
		busy = true
		success = ''
		error = ''
		try {
			if (job === 'confirm') await sdk.userDeletionConfirm({ ...opts, body: { token: confirmation } })
			else if (job === 'request') await sdk.userDeletionRequest({ ...opts, body: { password } })
			else await sdk.userDeletionCancel({ ...opts, body: { password } })
			check(session, controller.signal)
			confirm = false
			confirmation = ''
			requested = job === 'request'
			success =
				job === 'request'
					? zh
						? '已提交申请。请查收确认邮件，链接 24 小时内有效。'
						: 'Request accepted. Check your email. The link expires in 24 hours.'
					: job === 'confirm'
						? zh
							? '已确认注销申请。你仍可在执行前撤销。'
							: 'Deletion scheduled. You can still cancel before removal.'
						: zh
							? '已撤销注销申请，之前的确认链接已失效。'
							: 'Request cancelled. Previous confirmation links are now invalid.'
			if (job !== 'request') await identity(session, controller.signal)
		} catch (e) {
			error =
				e instanceof Failure && e.status === 503
					? zh
						? '站点当前无法发送确认邮件，请联系管理员检查发信设置。'
						: 'Email is unavailable. Ask an administrator to check delivery settings.'
					: failure(e, zh)
		} finally {
			password = ''
			busy = false
		}
	}
</script>

<div class="mg-stack" style="max-width:760px">
	<section class="mg-block mg-stack">
		<h2 class="mg-row"><TriangleAlert size={18} />{zh ? '注销' : 'Delete'} @{session.user.username}</h2>
		<p>
			{zh
				? '注销将删除你的个人资料、私人项目、对话和设置。其他项目仍在使用的文件会保留。'
				: 'This removes your profile, private projects, conversations and settings. Files used by other projects are preserved.'}
		</p>
		<p>
			{zh
				? '请先导出需要的资料，交接共享项目、团队管理和自动化工作。'
				: 'Export anything you need, then hand over shared projects, team administration and automations.'}
		</p>
		<button class="action" onclick={() => nav.go('/user/settings/data-export')}>
			{zh ? '导出个人数据' : 'Export personal data'}
		</button>
	</section>
	{#if success}<p class="mg-safe" role="status">{success}</p>{/if}
	<form class="mg-block mg-stack" onsubmit={submit}>
		{#if mode === 'cancel'}
			<h2>{zh ? '保留账号' : 'Keep this account'}</h2>
			{#if pending}<p class="mg-caution">
					{zh ? '计划注销时间' : 'Scheduled for'} <strong>{stamp(at, zh)}</strong>
				</p>{/if}
			<p>
				{zh
					? '撤销后，已有的确认链接将无法再使用。'
					: 'Cancelling invalidates outstanding confirmation links.'}
			</p>
		{:else if mode === 'confirm'}
			<h2>{zh ? '确认邮件中的申请' : 'Confirm email request'}</h2>
			<p>
				{zh
					? '请核对上方用户名，确认后将安排在 72 小时后注销。'
					: 'Check the username above. Confirmation schedules removal in 72 hours.'}
			</p>
		{:else}
			<h2>{zh ? '先通过邮件确认' : 'Verify by email first'}</h2>
			<p>
				{zh
					? '申请后寄送确认邮件。只有打开邮件链接并再次确认后，才会安排在 72 小时后注销。'
					: 'A confirmation email will be sent. Deletion is scheduled 72 hours after you confirm using the link.'}
			</p>
		{/if}
		{#if mode !== 'confirm' && local}
			<label>
				{zh ? '当前密码' : 'Current password'}<input
					type="password"
					autocomplete="current-password"
					bind:value={password}
					required
					disabled={busy}
				/>
			</label>
		{/if}
		{#if mode !== 'cancel'}
			<label class="mg-check">
				<input type="checkbox" required bind:checked={confirm} disabled={busy} />{zh
					? '我已核对账号并了解注销后数据无法恢复。'
					: 'I checked this account and understand removal is permanent.'}
			</label>
		{/if}
		{#if error}<p class="mg-error" role="alert">{error}</p>{/if}
		<div class="mg-actions">
			<button
				class={['action', mode === 'cancel' ? 'primary' : 'mg-danger']}
				disabled={busy || (!confirm && mode !== 'cancel')}
			>
				{#if mode === 'cancel'}<Undo2 size={16} />{zh ? '撤销申请' : 'Cancel request'}
				{:else if mode === 'confirm'}{zh ? '确认安排注销' : 'Schedule deletion'}
				{:else}<Mail size={16} />{zh ? '发送确认邮件' : 'Email confirmation link'}{/if}
			</button>
			{#if mode === 'confirm'}<button
					class="action"
					type="button"
					disabled={busy}
					onclick={() => {
						confirmation = ''
						confirm = false
						error = ''
					}}
				>
					{zh ? '放弃本次确认' : 'Discard link'}
				</button>{/if}
		</div>
	</form>
</div>
