<script lang="ts">
	import * as sdk from '@sdk/sdk.gen'
	import { onMount } from 'svelte'
	import { Undo2, Mail, TriangleAlert } from '@lucide/svelte'
	import { Failure } from '../core/session'
	import { identity } from '../settings/service'
	import { formatDate } from '../drive/model'
	import { zoneFor } from '../history/dates'
	import { scheduled, check, type PanelProps } from './access'
	import { failure } from './model'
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
		refreshNeeded = $state(false),
		requested = $state(false)
	const controller = new AbortController()
	let verifyAfterLoss: 'cancel' | 'confirm' | undefined
	onMount(() => {
		const leave = nav.guard(() => !busy)
		return () => {
			leave()
			controller.abort()
		}
	})
	let mode: 'confirm' | 'cancel' | 'request' = $derived(
		pending ? 'cancel' : confirmation ? 'confirm' : requested ? 'cancel' : 'request',
	)
	async function refreshSchedule() {
		try {
			const fresh = await identity(session, controller.signal)
			refreshNeeded = false
			if (verifyAfterLoss && scheduled(fresh.deletion_scheduled_at) === (verifyAfterLoss === 'confirm')) {
				success =
					verifyAfterLoss === 'confirm'
						? zh
							? '已核对当前状态，账号已安排注销。'
							: 'Status checked. Account deletion is scheduled.'
						: zh
							? '已核对当前状态，账号没有待执行的注销计划。'
							: 'Status checked. No account deletion is scheduled.'
				error = ''
				confirmation = ''
				requested = false
			}
			verifyAfterLoss = undefined
		} catch {
			if (!controller.signal.aborted) refreshNeeded = true
		}
	}
	async function reloadSchedule() {
		busy = true
		try {
			await refreshSchedule()
		} finally {
			busy = false
		}
	}
	async function submit(event: SubmitEvent) {
		event.preventDefault()
		if (
			busy ||
			refreshNeeded ||
			(!confirm && mode !== 'cancel') ||
			(!password && local && mode !== 'confirm')
		)
			return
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
			if (job !== 'request') await refreshSchedule()
		} catch (e) {
			if (controller.signal.aborted) return
			// A gateway outage can affect any step. Only the explicit mail
			// failure from the request endpoint says anything about delivery.
			const mailFailure =
				job === 'request' &&
				e instanceof Failure &&
				e.status === 503 &&
				e.detail === 'Email delivery is unavailable. Please try again later.'
			error = mailFailure
				? zh
					? '站点当前无法发送确认邮件，请联系管理员检查发信设置。'
					: 'Email is unavailable. Ask an administrator to check delivery settings.'
				: failure(e, zh)
			if (job !== 'request' && (!(e instanceof Failure) || e.status >= 500)) {
				// The operation may have reached the server. Re-read the live
				// schedule without replaying a confirmation or cancellation.
				confirm = false
				// GET /user cannot prove an unconfirmed email link was
				// invalidated. Only reconcile a visible schedule transition.
				verifyAfterLoss = job === 'confirm' || pending ? job : undefined
				await refreshSchedule()
			}
		} finally {
			password = ''
			busy = false
		}
	}
</script>

{#snippet overview()}
	<section class="mg-block mg-stack">
		<h2 class="mg-row"><TriangleAlert size={18} />{zh ? '注销' : 'Delete'} @{session.user.username}</h2>
		<p>
			{zh
				? '注销会删除你的个人资料、私人项目与任务、私人星图、笔记、对话、机器人、令牌及个人设置。团队星图会由原团队保留。'
				: 'Deletion removes your profile, private projects and tasks, private Compass spaces, notes, conversations, bots, tokens and personal settings. Team Compass spaces stay with their team.'}
		</p>
		<p>
			{zh
				? '请先交接共享项目、团队管理和自动化。网盘中仍被保留项目、对话或星图引用的文件会继续保留。'
				: 'Hand over shared projects, team administration and automations first. Drive files still used by retained projects, conversations or Compass are kept.'}
		</p>
		<p>
			{zh
				? '个人数据导出包含项目、任务和任务附件。请在星图内导出私人星图，在网盘下载需要保留的文件。'
				: 'Personal data export includes projects, tasks and task attachments. Export private spaces from Compass and download any files you need from Drive.'}
		</p>
		<div class="mg-actions">
			<button class="action" onclick={() => nav.go('/user/settings/data-export')}>
				{zh ? '导出个人数据' : 'Export personal data'}
			</button>
			<button class="action" onclick={() => nav.go('/compass')}>{zh ? '打开星图' : 'Open Compass'}</button>
			<button class="action" onclick={() => nav.go('/drive')}>{zh ? '打开网盘' : 'Open Drive'}</button>
		</div>
	</section>
{/snippet}

<div class="mg-stack" style="max-width:760px">
	{#if mode === 'request' && !refreshNeeded}{@render overview()}{/if}
	{#if success}<p class="mg-safe" role="status">{success}</p>{/if}
	{#if refreshNeeded}
		<section class="mg-block mg-stack">
			<p class="mg-error" role="alert">
				{zh ? '暂时无法刷新注销状态。' : 'The deletion status could not be refreshed.'}
			</p>
			<button class="action" disabled={busy} onclick={reloadSchedule}>
				{zh ? '刷新注销状态' : 'Refresh deletion status'}
			</button>
		</section>
	{:else}<form class="mg-block mg-stack" onsubmit={submit}>
			{#if mode === 'cancel'}
				<h2>{zh ? '保留账号' : 'Keep this account'}</h2>
				{#if pending}<p class="mg-caution">
						{zh ? '计划注销时间' : 'Scheduled for'}
						<strong>{formatDate(at, lang, zoneFor(session.user.settings?.timezone), true)}</strong>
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
		</form>{/if}
	{#if mode !== 'request' || refreshNeeded}{@render overview()}{/if}
</div>
