import * as sdk from '@sdk/sdk.gen'
import type { AdminUser, AdminProjectsListData, Project } from '@sdk/types.gen'
import { Failure, type Session } from '../../core/session'
import { sensitive, check } from '../access'
import { failure } from '../model'
export type Projects = NonNullable<AdminProjectsListData['query']>
export function ownerFilter(input: string) {
	if (!input.trim()) return undefined
	const id = Number(input)
	return /^[1-9]\d*$/.test(input) && Number.isSafeInteger(id) ? id : null
}
export function local(user: AdminUser) {
	return !user.bot_owner_id && user.issuer === 'local'
}
export function canTransfer(target: AdminUser, current: number | undefined) {
	return !!target.id && target.id !== current && target.status === 0 && !target.bot_owner_id
}
export function adminFailure(e: unknown, zh: boolean) {
	if (e instanceof Failure) {
		if (e.status === 404)
			return zh
				? '记录不存在或站点已收回访问权限。'
				: 'This record is missing or access is no longer available.'
		if (e.status === 412 || e.status === 503)
			return zh
				? '服务暂不可用。发送邮件前请确认本站已启用发信。'
				: 'Service unavailable. Check delivery settings before sending mail.'
		if (e.code === 1001) return zh ? '用户名已被使用。' : 'Username already taken.'
	}
	return failure(e, zh)
}
function secure<T>(
	s: Session,
	key: readonly unknown[],
	load: (ctx: { client: Session['client']; signal: AbortSignal }) => Promise<{ data: T }>,
	enabled = true,
) {
	return {
		...sensitive,
		enabled,
		queryKey: ['management', 'licensed', ...key],
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const result = await load({ client: s.client, signal })
			check(s, signal)
			return result.data
		},
	}
}
function search(page: number, q: string) {
	return { page, per_page: 20, q: q.trim() }
}
export function overview(s: Session) {
	return secure(s, ['overview'], (ctx) => sdk.adminOverview(ctx))
}
export function users(s: Session, page: number, q: string, enabled = true) {
	const query = search(page, q)
	return secure(s, ['users', query], (ctx) => sdk.adminUsersList({ ...ctx, query }), enabled)
}
export function projects(s: Session, query: Projects, enabled: boolean) {
	return secure(s, ['projects', query], (ctx) => sdk.adminProjectsList({ ...ctx, query }), enabled)
}
export function teams(s: Session, page: number, q: string) {
	const query = search(page, q)
	return secure(s, ['teams', query], (ctx) => sdk.adminTeamsList({ ...ctx, query }))
}
export function invites(s: Session, page: number, q: string, enabled: boolean) {
	const query = search(page, q)
	return secure(s, ['invites', query], (ctx) => sdk.adminInviteLinksList({ ...ctx, query }), enabled)
}
// Verify what the operator actually reviewed immediately before a mutation.
// The .81 API has no entity tag, so this does not replace transaction checks.
export async function freshUser(s: Session, selected: AdminUser, signal: AbortSignal) {
	if (!selected.id || !selected.username) throw new Failure(409)
	const res = await sdk.adminUsersList({ client: s.client, signal, query: search(1, selected.username) })
	check(s, signal)
	const next = res.data.items?.find((u) => u.id === selected.id)
	if (
		!next ||
		next.username !== selected.username ||
		next.email !== selected.email ||
		next.status !== selected.status ||
		next.is_admin !== selected.is_admin ||
		next.updated !== selected.updated ||
		next.bot_owner_id !== selected.bot_owner_id ||
		next.issuer !== selected.issuer
	)
		throw new Failure(409)
	return selected.id
}
export async function freshProject(s: Session, selected: Project, signal: AbortSignal) {
	if (!selected.id) throw new Failure(409)
	const res = await sdk.adminProjectsList({ client: s.client, signal, query: search(1, String(selected.id)) })
	check(s, signal)
	const next = res.data.items?.find((p) => p.id === selected.id)
	if (
		!next ||
		next.title !== selected.title ||
		next.owner?.id !== selected.owner?.id ||
		next.updated !== selected.updated
	)
		throw new Failure(409)
	return selected.id
}
export function inviteURL(token: string | undefined) {
	if (!token || !/^[A-Za-z0-9_-]{12,512}$/.test(token)) throw new Failure(500)
	return new URL('/register#invite-link=' + encodeURIComponent(token), location.origin).href
}
