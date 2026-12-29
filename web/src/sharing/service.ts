import * as sdk from '@sdk/sdk.gen'
import type {
	Project,
	TeamReadBody,
	TeamUser,
	TeamWritable,
	LinkSharingWritable,
	LinkSharing,
} from '@sdk/types.gen'
import { guard } from '../drive/service'
import { Failure, type Session } from '../core/session'
import { sameProfile, type Candidate, type Grant, type Tab } from './model'
type Request = { signal: AbortSignal }
const defaults = {
	retry: false,
	staleTime: 0,
	gcTime: 0,
	refetchOnWindowFocus: false,
	refetchOnReconnect: false,
} as const
const paging = (page: number, q = '') => ({ page, per_page: 30, q: q.trim() || undefined })
export function capabilities(s: Session) {
	return {
		...defaults,
		queryKey: ['sharing', 'info'],
		queryFn: async ({ signal }: Request) => {
			const { data } = await sdk.info({ client: s.client, signal })
			guard(s, signal)
			return { links: data.link_sharing_enabled === true, publicTeams: data.public_teams_enabled === true }
		},
	}
}
export function directory(s: Session, q: string, include_public: boolean, page: number) {
	const query = { ...paging(page, q), include_public }
	return {
		...defaults,
		refetchOnWindowFocus: 'always' as const,
		queryKey: ['sharing', 'teams', query],
		queryFn: async ({ signal }: Request) => {
			const { data } = await sdk.teamsList({ client: s.client, query, signal })
			guard(s, signal)
			return data
		},
	}
}
export function team(s: Session, id: number) {
	return {
		...defaults,
		refetchOnWindowFocus: 'always' as const,
		refetchInterval: 30000,
		queryKey: ['sharing', 'team', id],
		queryFn: async ({ signal }: Request) => {
			const { data } = await sdk.teamsRead({ client: s.client, path: { id }, signal })
			guard(s, signal)
			if (data.id !== id) throw new Failure(404)
			return data
		},
	}
}
export function project(s: Session, id: number) {
	return {
		...defaults,
		refetchOnWindowFocus: 'always' as const,
		refetchInterval: 30000,
		queryKey: ['sharing', 'project', id],
		queryFn: async ({ signal }: Request) => {
			const { data } = await sdk.projectsRead({ client: s.client, path: { id }, signal })
			guard(s, signal)
			if (data.id !== id) throw new Failure(404)
			return data
		},
	}
}
export function grants(s: Session, project: number, tab: Tab, q: string, page: number) {
	const query = tab === 'link' ? paging(page, q) : { ...paging(page, q), expand: 'grant_revision' }
	return {
		...defaults,
		queryKey: ['sharing', 'access', project, tab, query],
		queryFn: async ({ signal }: Request) => {
			const request = { client: s.client, signal, path: { project }, query }
			function collect(items: Grant[], pages?: number, total?: number, links: LinkSharing[] = []) {
				guard(s, signal)
				return { items, pages: Math.max(1, pages || 1), total: total ?? items.length, links }
			}
			if (tab === 'user') {
				const { data } = await sdk.projectUsersList(request)
				return collect(
					data.items?.map((item) => ({ kind: 'user', item })) ?? [],
					data.total_pages,
					data.total,
				)
			}
			if (tab === 'team') {
				const { data } = await sdk.projectTeamsList(request)
				return collect(
					data.items?.map((item) => ({ kind: 'team', item })) ?? [],
					data.total_pages,
					data.total,
				)
			}
			const { data } = await sdk.sharesList(request)
			// Fetch the credential only on demand via sharesRead.
			return collect(
				[],
				data.total_pages,
				data.total,
				data.items?.map(({ hash: _, ...item }) => item),
			)
		},
	}
}
export async function search(
	s: Session,
	kind: Candidate['kind'],
	q: string,
	page: number,
	signal: AbortSignal,
) {
	let rows: Candidate[], pages: number
	if (kind === 'user') {
		const { data } = await sdk.usersSearch({ client: s.client, query: { q: q.trim() }, signal })
		const items = (data.items ?? []).filter((i) => i.id && i.username)
		const start = (page - 1) * 30
		rows = items.slice(start, start + 30).map((item) => ({ kind: 'user', item }))
		pages = Math.ceil(items.length / 30)
	} else {
		const { data } = await sdk.teamsList({
			client: s.client,
			query: { ...paging(page, q), include_public: true },
			signal,
		})
		rows = (data.items ?? []).filter((i) => i.id && i.name).map((item) => ({ kind: 'team', item }))
		pages = data.total_pages || 1
	}
	guard(s, signal)
	return { rows, pages }
}
async function fresh(s: Session, id: number, admin = true) {
	const { data, response } = await sdk.teamsRead({ client: s.client, path: { id }, signal: s.signal })
	s.check()
	if (data.id !== id || (admin && data.max_permission !== 2)) throw new Failure(403)
	return { data, etag: response.headers.get('etag') }
}
function changed(s: Session) {
	s.check()
	// Access changes can affect every descendant and the user's team spaces.
	// Remove inactive records immediately, then reload visible queries.
	s.cache.removeQueries({
		type: 'inactive',
		predicate: (q) =>
			[
				'board',
				'views',
				'task',
				'projects',
				'calendar-tasks',
				'upcoming',
				'history',
				'compass',
				'sharing',
				'routine',
				'team',
			].includes(String(q.queryKey[0])),
	})
	void s.cache.invalidateQueries({ queryKey: ['projects'] })
}
export async function createTeam(s: Session, body: TeamWritable) {
	const { data } = await sdk.teamsCreate({ client: s.client, body, signal: s.signal })
	changed(s)
	if (!data.id) throw new Failure(500)
	return data.id
}
export async function updateTeam(s: Session, was: TeamReadBody, body: TeamWritable) {
	const id = was.id!
	const { data, etag } = await fresh(s, id)
	if (!sameProfile(data, was)) throw new Failure(412)
	await sdk.teamsUpdate({
		client: s.client,
		path: { id },
		headers: etag ? { 'If-Match': etag } : undefined,
		body,
		signal: s.signal,
	})
	changed(s)
}
export async function removeTeam(s: Session, was: TeamReadBody) {
	const id = was.id!
	const { data, etag } = await fresh(s, id)
	const roster = (t: TeamReadBody) => (t.members ?? []).map((m) => m.id + '-' + !!m.admin).join(':')
	if (!sameProfile(data, was) || roster(data) !== roster(was)) throw new Failure(412)
	await sdk.teamsDelete({
		client: s.client,
		path: { id },
		headers: etag ? { 'If-Match': etag } : undefined,
		signal: s.signal,
	})
	changed(s)
}
export async function invite(s: Session, id: number, person: Candidate, admin: boolean) {
	if (person.kind !== 'user' || !person.item.username) throw new Failure(400)
	const { etag } = await fresh(s, id)
	await sdk.teamsMembersAdd({
		client: s.client,
		path: { team: id },
		headers: etag ? { 'If-Match': etag } : undefined,
		body: { username: person.item.username, admin },
		signal: s.signal,
	})
	changed(s)
}
export async function membership(s: Session, id: number, person: TeamUser, toggle: boolean) {
	if (!person.username || !person.id) throw new Failure(400)
	const { data, etag } = await fresh(s, id, toggle || person.id !== s.user.id)
	const request = {
		client: s.client,
		path: { team: id, user: person.username },
		signal: s.signal,
		headers: etag ? { 'If-Match': etag } : undefined,
	}
	const member = data.members?.find((m) => m.id === person.id)
	if (!member || member.username !== person.username || !!member.admin !== !!person.admin)
		throw new Failure(412)
	if (toggle) {
		const result = await sdk.teamsMembersToggleAdmin(request)
		changed(s)
		if (!!result.data.admin === !!person.admin) throw new Failure(412)
	} else {
		await sdk.teamsMembersRemove(request)
		changed(s)
	}
}
class MissingRevision extends Error {}
class StaleGrant extends Error {}

function grantHeaders({ item }: Grant) {
	// Keep the revision from the row that opened the dialog. Looking it up
	// again here could make an old decision overwrite a more recent edit.
	const tag = 'grant_revision' in item && item.grant_revision
	if (typeof tag !== 'string' || !/^"[0-9a-f]{64}"$/.test(tag)) throw new MissingRevision()
	return { 'If-Match': tag }
}

type GrantChange = { add: Candidate; permission: number } | { direct: Grant; permission: number | null }
export async function grant(s: Session, p: Project, change: GrantChange) {
	try {
		await writeGrant(s, p, change)
	} catch (error) {
		if (error instanceof Failure && error.status === 412) throw new StaleGrant()
		throw error
	}
	changed(s)
}

async function writeGrant(s: Session, p: Project, change: GrantChange) {
	const project = p.id!
	if (!(project > 0) || p.is_archived || p.max_permission !== 2) throw new Failure(403)
	const create = 'add' in change
	const c = create ? change.add : change.direct
	const { permission } = change
	const opts = {
		client: s.client,
		signal: s.signal,
		headers: create ? undefined : grantHeaders(change.direct),
	}
	if (c.kind === 'user') {
		const user = c.item.username
		if (!user || c.item.id === p.owner?.id) throw new Failure(400)
		const path = { project, user }
		if (permission === null) await sdk.projectUsersDelete({ ...opts, path })
		else if (create)
			await sdk.projectUsersCreate({ ...opts, path: { project }, body: { username: user, permission } })
		else await sdk.projectUsersUpdate({ ...opts, path, body: { username: user, permission } })
	} else {
		const team = c.item.id
		if (!team) throw new Failure(400)
		const path = { project, team }
		if (permission === null) await sdk.projectTeamsDelete({ ...opts, path })
		else if (create)
			await sdk.projectTeamsCreate({ ...opts, path: { project }, body: { team_id: team, permission } })
		else await sdk.projectTeamsUpdate({ ...opts, path, body: { team_id: team, permission } })
	}
}
export async function readLink(s: Session, project: number, share: number, signal: AbortSignal) {
	const { data } = await sdk.sharesRead({ client: s.client, path: { project, share }, signal })
	guard(s, signal)
	if (data.id !== share || !data.hash) throw new Failure(404)
	return data
}
export async function makeLink(s: Session, project: number, body: LinkSharingWritable) {
	const { data } = await sdk.sharesCreate({ client: s.client, path: { project }, body, signal: s.signal })
	s.check()
	if (!data.id) throw new Failure(500)
	return data.id
}
export async function revokeLink(s: Session, project: number, share: number) {
	await sdk.sharesDelete({ client: s.client, path: { project, share }, signal: s.signal })
	s.check()
}
export function describe(error: unknown, zh: boolean) {
	if (error instanceof StaleGrant)
		return zh
			? '共享权限已被修改或撤销。本次操作没有生效。请关闭并刷新，核对最新权限。'
			: 'The record changed. Your changes were not applied. Close and refresh to review the latest access.'
	if (error instanceof MissingRevision)
		return zh
			? '无法确认当前权限版本，未提交更改。请刷新后重试，若仍有问题请联系管理员检查服务版本。'
			: 'The permission version is unavailable. Nothing was sent. Refresh or ask an administrator to check the server version.'
	const e = error instanceof Failure ? error : null
	if (e?.code === 6005 || e?.code === 7002 || e?.code === 6004)
		return zh
			? '对象已经在名单中，请刷新后直接修改。'
			: 'Already on the list. Refresh to edit the existing entry.'
	if (e?.code === 6006) return zh ? '团队至少需要保留一名成员。' : 'Keep at least one member on the team.'
	if (e?.code === 6011)
		return zh
			? '请先将另一位使用中且未申请注销的成员设为管理员。机器人无法接管团队。'
			: 'Choose another person with an active account as admin. Bots and accounts pending deletion cannot take over.'
	if (e?.code === 6010)
		return zh ? '请在外部身份服务中移除该成员。' : 'Remove this member at your identity provider.'
	if (e?.status === 412 || e?.status === 409)
		return zh
			? '记录已更改，请刷新核对后再操作。'
			: 'The record changed. Refresh and verify before continuing.'
	if (e?.status === 403 || e?.status === 401)
		return zh
			? '没有操作权限，或访问权已变更。请刷新后核对。'
			: 'Permission denied or changed. Refresh to review your access.'
	if (e?.status === 404) return zh ? '记录已移除或不可见。' : 'This record is no longer available.'
	if (e?.status === 400 || e?.status === 422)
		return zh ? '请检查填入的资料。' : 'Please check the information you entered.'
	return zh
		? '无法确认操作结果。请刷新核对，避免重复提交。'
		: 'Unable to confirm the outcome. Refresh before attempting again.'
}
export function ancestorGrants(s: Session, ancestors: Project[], kind: Grant['kind']) {
	return {
		...defaults,
		queryKey: ['sharing', 'inheritance', kind, ancestors.map((p) => [p.id, p.owner?.id, p.title])],
		queryFn: async ({ signal }: Request) => {
			const sources = ancestors.map((project) => ({ project, entries: [] as Grant[], failed: false }))
			let next = 0
			async function load() {
				while (next < sources.length) {
					guard(s, signal)
					const source = sources[next++]
					try {
						const seen = new Set<number>()
						for (let page = 1; ; page++) {
							const response = await grants(s, source.project.id!, kind, '', page).queryFn({ signal })
							for (const entry of response.items) {
								if (!entry.item.id || seen.has(entry.item.id)) throw new Failure(409)
								seen.add(entry.item.id)
								source.entries.push(entry)
							}
							if (page >= response.pages) break
							if (!response.items.length) throw new Failure(409)
						}
					} catch {
						guard(s, signal)
						source.entries = []
						source.failed = true
					}
				}
			}
			await Promise.all(Array.from({ length: Math.min(3, sources.length) }, load))
			guard(s, signal)
			return sources
		},
	}
}
