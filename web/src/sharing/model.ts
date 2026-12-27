import type { Lang } from '../board/types'
import type { Session } from '../core/session'
import type { Navigation } from '../core/navigation.svelte'
export type Context = { session: Session; lang: Lang; nav: Navigation }
export type ProjectContext = Context & { project: Project; projects: Project[] }
import type {
	Project,
	LinkSharing,
	Team,
	TeamUser,
	TeamWithPermission,
	User,
	UserWithPermission,
} from '@sdk/types.gen'

export type Candidate = { kind: 'user'; item: User } | { kind: 'team'; item: Team }
export type Grant = { kind: 'user'; item: UserWithPermission } | { kind: 'team'; item: TeamWithPermission }
export type Tab = Grant['kind'] | 'link'
export type Prompt = {
	title: string
	text: string
	label: string
	// All destructive team deletions must include the exact current team name.
	confirm?: string
	danger?: boolean
	execute: () => Promise<void>
}
export function display(member: User | TeamUser) {
	return member.name?.trim() || member.username || '#' + member.id
}
export function label(person: Candidate, zh: boolean) {
	if (person.kind === 'team')
		return (person.item.name || (zh ? '非公开团队' : 'Private team')) + ' #' + person.item.id
	return display(person.item) + (person.item.name?.trim() ? ' @' + person.item.username : '')
}
export function role(level: number | undefined, zh: boolean) {
	switch (level) {
		case 0:
			return zh ? '查看' : 'View'
		case 1:
			return zh ? '编辑' : 'Edit'
		case 2:
			return zh ? '管理' : 'Manage'
		default:
			return zh ? '未知权限' : 'Unknown role'
	}
}
export function route(path: string): number | 'new' | 'directory' {
	const id = Number(/^\/teams\/([1-9]\d*)\/edit\/?$/.exec(path)?.[1])
	if (Number.isSafeInteger(id)) return id
	return /^\/teams\/new\/?$/.test(path) ? 'new' : 'directory'
}
export function validTeamName(name: string) {
	return !!name.trim() && [...name.trim()].length <= 250
}
export function adminCounts(members: TeamUser[] = []) {
	let total = 0,
		people = 0
	for (const member of members) {
		if (!member.admin) continue
		total++
		if (!member.bot_owner_id) people++
	}
	return { total, people }
}
export function allowedMemberActions(
	team: Team,
	person: TeamUser,
	current: number,
	admin: boolean,
	counts = adminCounts(team.members ?? []),
) {
	const lastAdmin = !!person.admin && (counts.total <= 1 || (!person.bot_owner_id && counts.people <= 1))
	const foreignBot = !!person.bot_owner_id && current !== person.bot_owner_id
	const me = person.id === current
	return {
		me,
		lastAdmin,
		remove: (admin || me) && !lastAdmin && !team.external_id && (team.members?.length ?? 0) > 1,
		toggle: admin && !lastAdmin && (!foreignBot || !!person.admin),
	}
}
export function parents(current: Project, projects: Project[]) {
	const byId = new Map(projects.map((p) => [p.id, p]))
	const seen = new Set([current.id])
	const list: Project[] = []
	let id = current.parent_project_id
	while (id && id > 0 && !seen.has(id)) {
		seen.add(id)
		const item = byId.get(id)
		if (!item) break
		list.push(item)
		id = item.parent_project_id
	}
	return { list, incomplete: !!id && id > 0 }
}
export function validPassword(value: string) {
	return new TextEncoder().encode(value).length <= 72 && !value.includes('\0')
}
// Treat hashes as credentials. Never open these URLs ourselves or store them in query data.
export function shareURL(origin: string, item: LinkSharing, view?: number) {
	if (!item.hash || !/^[a-zA-Z0-9_-]+$/.test(item.hash)) return ''
	const url = new URL('/', origin)
	if (view && Number.isSafeInteger(view) && view > 0) url.searchParams.set('view', String(view))
	url.hash = 'share-auth-token=' + item.hash
	return url.href
}
export function sameProfile(a: Team, b: Team) {
	return (
		a.name === b.name && !!a.is_public === !!b.is_public && (a.description || '') === (b.description || '')
	)
}
export type Source = { project: Project; entries: Grant[]; failed: boolean }
export function inherited(sources: Source[], person: Candidate) {
	if (!person.item.id) return undefined
	let nearest: { project: Project; level: number } | undefined
	for (const source of sources) {
		if (source.failed) continue
		const p = source.project
		const match = source.entries.find((e) => e.kind === person.kind && e.item.id === person.item.id)
		const level = person.kind === 'user' && p.owner?.id === person.item.id ? 2 : match?.item.permission
		if (typeof level === 'number') {
			if (level === 2) return { project: p, level }
			nearest ??= { project: p, level }
		}
	}
	return nearest
}
