export type Audience = { member_ids: number[]; team_ids: number[] }
export type AudienceChoice = Audience | null
export type AudienceKind = 'members' | 'groups'
export type AudienceOption = { id: number; name: string; username?: string }
export const audienceLimit = 100
export const audienceFields = { members: 'member_ids', groups: 'team_ids' } as const
export const authorOnly = (): Audience => ({ member_ids: [], team_ids: [] })

function recipientIds(value: unknown): number[] | undefined {
	if (!Array.isArray(value) || !value.every((id) => Number.isSafeInteger(id) && id > 0)) return undefined
	return [...new Set<number>(value)].sort((a, b) => a - b)
}

export function parseAudience(raw: unknown): AudienceChoice | undefined {
	if (raw === null) return null
	if (!raw || typeof raw !== 'object') return undefined
	const value = raw as Partial<Audience>
	const members = recipientIds(value.member_ids)
	const teams = recipientIds(value.team_ids)
	return members && teams ? { member_ids: members, team_ids: teams } : undefined
}

export function sameAudience(a: AudienceChoice | undefined, b: AudienceChoice | undefined) {
	if (a === b) return true
	return !!(
		a &&
		b &&
		a.member_ids.length === b.member_ids.length &&
		a.team_ids.length === b.team_ids.length &&
		a.member_ids.every((id, i) => id === b.member_ids[i]) &&
		a.team_ids.every((id, i) => id === b.team_ids[i])
	)
}
