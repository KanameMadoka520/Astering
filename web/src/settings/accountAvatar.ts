import { avatarGet, userGetAvatarProvider } from '@sdk/sdk.gen'
import type { Session } from '../core/session'

export const accountAvatarKey = ['settings', 'account-avatar'] as const
const illustrated = ['initials', 'marble']
const photographed = ['upload', 'ldap', 'openid', 'gravatar']

export function accountAvatar(session: Session) {
	return {
		queryKey: accountAvatarKey,
		gcTime: 0,
		staleTime: Infinity,
		refetchOnWindowFocus: false,
		queryFn: async ({ signal }: { signal: AbortSignal }): Promise<Blob | null> => {
			const username = session.user.username
			if (!username || session.guest) return null
			const req = { client: session.client, signal }
			const { data } = await userGetAvatarProvider(req)
			const provider = data.avatar_provider
			if (!provider || (!illustrated.includes(provider) && !photographed.includes(provider))) return null
			const photo = await avatarGet({
				...req,
				path: { username },
				query: { size: 64 },
				cache: 'no-cache',
				parseAs: 'blob',
			})
			session.check()
			signal.throwIfAborted()
			if (!(photo.data instanceof Blob) || !photo.data.type.startsWith('image/')) return null
			if (photo.data.type === 'image/svg+xml' && !illustrated.includes(provider)) return null
			return photo.data
		},
	}
}
