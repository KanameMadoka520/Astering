import type {
	AccountManagementUser,
	InstanceUserUsage,
	MailSettings,
	MailSettingsWritable,
} from '@sdk/types.gen'
import { Failure } from '../core/session'
import { message } from '../settings/service'
export function stamp(value: string | undefined, zh: boolean) {
	const date = new Date(value ?? '')
	return Number.isFinite(date.getTime()) && date.getUTCFullYear() > 1
		? date.toLocaleString(zh ? 'zh-CN' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' })
		: '—'
}
export function bytes(value: number) {
	if (!(value >= 0 && Number.isFinite(value))) return '—'
	const unit = Math.max(0, Math.min(5, Math.floor(Math.log2(value) / 10)))
	return (value / 1024 ** unit).toFixed(unit ? 1 : 0) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'][unit]
}
export function statusName(value: number | undefined, zh: boolean) {
	const states = zh
		? ['正常', '待验证邮箱', '已停用', '已锁定']
		: ['Active', 'Email pending', 'Disabled', 'Locked']
	return states[value ?? -1] ?? (zh ? '状态未知' : 'Unknown')
}
export function protectedText(code: string, zh: boolean) {
	const reasons: Record<string, string[]> = {
		self: ['无法在这里修改自己的登录权限。', 'You cannot change your own access here.'],
		superadmin: ['超级管理员受部署配置保护。', 'The deployment protects this superadmin.'],
		bot: ['请由所属账号在机器人设置中管理。', 'Managed by its owner in Bot accounts.'],
		deletion_scheduled: ['该账号已申请注销。', 'Account deletion has been scheduled.'],
		instance_admin: ['无法在这里停用站点管理员。', 'You cannot disable an instance admin here.'],
		verification_required: ['等待完成邮箱验证。', 'Waiting for email verification.'],
		locked: ['该账号已锁定。', 'Account locked.'],
	}
	return reasons[code]?.[zh ? 0 : 1] ?? ''
}
export function roles(row: InstanceUserUsage, zh: boolean) {
	return (
		[
			'is_superadmin' in row && row.is_superadmin ? (zh ? '超级管理员' : 'Superadmin') : '',
			row.is_instance_admin ? (zh ? '站点管理员' : 'Site admin') : '',
			row.is_usage_admin ? (zh ? '用量管理员' : 'Usage admin') : '',
			row.is_bot ? (zh ? '机器人' : 'Bot') : '',
		]
			.filter(Boolean)
			.join(' · ') || (zh ? '成员' : 'Member')
	)
}
export type Operation = 'enable' | 'disable' | 'revoke'
export function units(value: number | undefined, noun: 'account' | 'session' | 'token' | 'bot' | 'result') {
	return (value ?? '—') + ' ' + noun + (value === 1 ? '' : 's')
}
export function readFailure(e: unknown, zh: boolean) {
	if (e instanceof Failure && e.status >= 400 && e.status < 500) return failure(e, zh)
	return zh
		? '暂时无法读取数据，请检查网络后重试。'
		: 'Could not load data. Check your connection and try again.'
}
export function actions(row: InstanceUserUsage, me: number | undefined): Operation[] {
	if (!me || row.id === me || row.is_bot || row.deletion_scheduled || !('is_superadmin' in row)) return []
	const managed = row as AccountManagementUser
	if (managed.is_superadmin || managed.is_protected) return []
	const ops: Operation[] = []
	if (managed.can_change_status && !managed.is_instance_admin && (row.status === 0 || row.status === 2))
		ops.push(row.status === 0 ? 'disable' : 'enable')
	if (managed.can_revoke_access) ops.push('revoke')
	return ops
}
export function failure(e: unknown, zh: boolean) {
	if (e instanceof Failure) {
		const fixes: Record<number, string[]> = {
			1028: ['确认链接已失效，请重新申请。', 'Invalid or expired link. Submit a new request.'],
			1029: [
				'请使用申请注销的账号登录后重新打开邮件中的链接。',
				'Sign in to the account that requested deletion, then reopen the email link.',
			],
			1030: ['请先指定另一位正常使用的站点管理员。', 'Appoint another active site administrator first.'],
			1050: ['请先移除名下机器人账号的管理员角色。', 'Remove the administrator role from your bots first.'],
			1051: [
				'请先交接共享项目，或取消这些项目的个人、团队和链接共享。',
				'Transfer shared projects or remove their user, team and link shares.',
			],
			1052: [
				'请先将其他成员拥有的项目移出你的项目层级。',
				'Separate projects owned by other accounts from your project tree.',
			],
			1053: [
				'请先为每个团队指定另一位活跃的非机器人管理员。',
				'Assign another active human admin in each team.',
			],
		}
		if (e.code && fixes[e.code]) return fixes[e.code][zh ? 0 : 1]
		if (e.status === 409 || e.status === 412)
			return zh
				? '记录已变化，请重新加载，核对无误后再操作。'
				: 'This record changed. Reload and review it first.'
	}
	return message(e, zh)
}
export function mailDraft(input: MailSettings): MailSettingsWritable {
	return {
		enabled: !!input.enabled,
		host: input.host ?? '',
		port: input.port ?? 587,
		username: input.username ?? '',
		from_email: input.from_email ?? '',
		auth_type: input.auth_type ?? 'plain',
		tls_mode: input.tls_mode ?? 'auto',
		skip_tls_verify: !!input.skip_tls_verify,
		revision: input.revision ?? 0,
	}
}
export function validateMail(old: MailSettings, draft: MailSettingsWritable, zh: boolean): string {
	const host = draft.host?.trim() ?? '',
		user = draft.username?.trim() ?? '',
		sender = draft.from_email?.trim() ?? ''
	if ((draft.enabled && !host) || /[/?#\\@\s]/.test(host) || host.split(':').length === 2)
		return zh
			? '主机仅填写域名或 IP，不含协议或端口。'
			: 'Enter a hostname or IP address without scheme or port.'
	if (!draft.port || !Number.isInteger(draft.port) || draft.port < 1 || draft.port > 65535)
		return zh ? '端口范围为 1 到 65535。' : 'Port must be between 1 and 65535.'
	if ((draft.enabled && !sender) || (sender && !/^[^@\s]+@[^@\s]+$/.test(sender)))
		return zh ? '请填写有效的发信邮箱。' : 'Enter a valid sender address.'
	const changing = host.toLowerCase() !== (old.host ?? '').toLowerCase() || user !== (old.username ?? '')
	if (old.has_password && !draft.clear_password && !draft.password && changing)
		return zh
			? '修改主机或用户名时需要重新输入密码，或清除原密码。'
			: 'Re-enter the password or clear it after changing host or username.'
	if (
		draft.enabled &&
		draft.auth_type !== 'none' &&
		(!user || (!draft.password && (!old.has_password || draft.clear_password)))
	)
		return zh ? '启用 SMTP 认证需要用户名和密码。' : 'SMTP authentication needs a username and password.'
	return ''
}
