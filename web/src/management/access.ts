import { modules } from '../core/modules'
import * as sdk from '@sdk/sdk.gen'
import { Failure, type Session } from '../core/session'
import type { Context } from '../settings/model'
export type Props = Pick<Context, 'session' | 'lang' | 'nav' | 'exit'>
export type PanelProps = Pick<Context, 'session' | 'lang' | 'nav'>
export const path = {
	accounts: '/user/settings/accounts',
	usage: '/user/settings/usage',
	mail: '/user/settings/mail-server',
	overview: '/admin',
	users: '/admin/users',
	projects: '/admin/projects',
	invites: '/admin/invite-links',
	deletion: '/user/settings/deletion',
} as const
export type Page = keyof typeof path
export function pageAt(url: URL): Page | undefined {
	const name = url.pathname.replace(/\/$/, '')
	return (Object.keys(path) as Page[]).find((k) => path[k] === name)
}
type Permissions = {
	id: number
	admin: boolean
	features: string[]
	accounts: boolean
	usage: boolean
	mail: boolean
	deletion: boolean
}
export function destinations(zh: boolean, rights?: Permissions) {
	const admin = rights?.admin && rights.features.includes('administration')
	const labels: Record<Page, string> = {
		accounts: zh ? '账号管理' : 'Accounts',
		usage: zh ? '用量统计' : 'Storage & activity',
		mail: zh ? '发信配置' : 'Outgoing mail',
		overview: zh ? '站点概览' : 'Site overview',
		users: zh ? '用户与角色' : 'Users & roles',
		projects: zh ? '项目归属' : 'Project owners',
		invites: zh ? '邀请链接' : 'Invitations',
		deletion: zh ? '注销账号' : 'Delete account',
	}
	return (Object.keys(path) as Page[])
		.filter((key) => {
			switch (key) {
				case 'overview':
				case 'users':
				case 'projects':
					return admin
				case 'invites':
					return admin && rights?.features.includes('invitations')
				default:
					return rights?.[key]
			}
		})
		.map((key) => ({ key, label: labels[key], href: path[key] }))
}
export function scheduled(at: string | undefined) {
	const instant = at ? Date.parse(at) : NaN
	return Number.isFinite(instant) && instant > 0
}
export const sensitive = { gcTime: 0, retry: false, refetchOnWindowFocus: true, staleTime: 0 } as const
export function check(s: Session, signal: AbortSignal) {
	s.check()
	signal.throwIfAborted()
}
export function access(s: Session, menu = false) {
	const id = s.user.id
	return {
		...sensitive,
		staleTime: menu ? 30000 : 0,
		queryKey: ['management', 'access', id, menu],
		enabled: !s.guest,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const opt = { client: s.client, signal }
			const [account, usage, mail, profile, info] = await Promise.all([
				sdk.systemAccountsAccess(opt).catch(() => null),
				sdk.systemUsageAccess(opt).catch(() => null),
				sdk.systemSettingsAccess(opt).catch(() => null),
				menu ? Promise.resolve({ data: s.user }) : sdk.userShow(opt),
				menu
					? s.cache
							.fetchQuery({
								queryKey: ['settings', 'capabilities'],
								staleTime: 60000,
								queryFn: ({ signal }) => sdk.info({ ...opt, signal }).then((v) => v.data),
							})
							.catch(() => null)
					: sdk
							.info(opt)
							.then((v) => v.data)
							.catch(() => null),
			])
			check(s, signal)
			if (!id || profile.data.id !== id) throw new Failure(401)
			if (!menu) s.user = profile.data
			return {
				id,
				admin: profile.data.is_admin === true,
				features: modules(info),
				accounts: account?.data.current_user_id === id && account.data.can_manage_accounts === true,
				usage: usage?.data.can_view_usage === true,
				mail: mail?.data.can_manage_mail === true,
				deletion: info?.user_deletion_enabled === true || scheduled(profile.data.deletion_scheduled_at),
				incomplete: !account || !usage || !mail || !info,
			}
		},
	}
}
