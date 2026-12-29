import { info, projectTeamsList, projectUsersList, sharesList } from '@sdk/sdk.gen'
import type { Session } from '../core/session'

function total({ total }: { total?: number }) {
	if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0)
		throw new Error('Invalid sharing count')
	return total
}

export function copyAudience(session: Session, project: number, canReadLinks: boolean) {
	return {
		queryKey: ['copy-audience', project, canReadLinks],
		retry: false,
		staleTime: 0,
		gcTime: 0,
		refetchOnWindowFocus: 'always' as const,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const request = { client: session.client, path: { project }, query: { page: 1, per_page: 1 }, signal }
			const [users, teams, site] = await Promise.all([
				projectUsersList(request),
				projectTeamsList(request),
				info({ client: session.client, signal }),
			])
			const linksEnabled = site.data.link_sharing_enabled === true
			// Store counts only. The authorized listing can return an invitation credential.
			const links = linksEnabled && canReadLinks ? total((await sharesList(request)).data) : undefined
			signal.throwIfAborted()
			session.check()
			return { users: total(users.data), teams: total(teams.data), links, linksEnabled }
		},
	}
}
