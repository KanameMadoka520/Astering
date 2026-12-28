import * as sdk from '@sdk/sdk.gen'
import type { JsonPatchOp, UserGeneralSettingsWritable, Session as LoginSession } from '@sdk/types.gen'
import { Failure, type Session } from '../core/session'
import { invalidateDrive } from '../drive/service'
import { accountAvatarKey } from './accountAvatar'
import { validPassword } from './model'
import { rememberProject } from './preferred'
type Request = { signal: AbortSignal }
function guard(s: Session, signal: AbortSignal) {
	s.check()
	signal.throwIfAborted()
}
const fresh = { gcTime: 0, retry: false, refetchOnWindowFocus: false, staleTime: 0 } as const
export const capabilities = (s: Session) => ({
	queryKey: ['settings', 'capabilities'],
	staleTime: 60000,
	queryFn: async ({ signal }: Request) => {
		const { data } = await sdk.info({ client: s.client, signal })
		guard(s, signal)
		return data
	},
})
export const zones = (s: Session) => ({
	queryKey: ['settings', 'zones'],
	staleTime: 3600000,
	queryFn: async ({ signal }: Request) => {
		const { data } = await sdk.userTimezones({ client: s.client, signal })
		guard(s, signal)
		return data ?? []
	},
})
export async function identity(s: Session, signal: AbortSignal) {
	const { data } = await sdk.userShow({ client: s.client, signal })
	guard(s, signal)
	if (!data.id || s.user.id !== data.id) throw new Failure(401)
	s.user = data
	return data
}
export const general = (s: Session) => ({
	...fresh,
	queryKey: ['settings', 'general'],
	queryFn: async ({ signal }: Request) => {
		const { data } = await sdk.userSettingsRead({ client: s.client, signal })
		guard(s, signal)
		return data
	},
})
export async function writeSettings(s: Session, patch: UserGeneralSettingsWritable, signal: AbortSignal) {
	// .81 lists a JSON Patch array in generated types but supports RFC 7396.
	// Send only changed keys. Never put back a stale full settings document.
	const { response, error } = await sdk.patchUserSettingsRead({
		client: s.client,
		headers: { 'Content-Type': 'application/merge-patch+json' },
		body: patch as unknown as JsonPatchOp[],
		signal,
		throwOnError: false,
	})
	guard(s, signal)
	if (response?.status !== 304 && (error || !response?.ok)) throw error ?? new Failure(500)
}
export async function readSettings(s: Session, timezoneChanged: boolean, signal: AbortSignal) {
	const previousZone = s.user.settings?.timezone
	const updated = await identity(s, signal)
	if (!updated.settings) throw new Failure(500)
	rememberProject(updated)
	s.cache.setQueryData(['settings', 'general'], updated.settings)
	if (timezoneChanged || previousZone !== updated.settings.timezone)
		for (const key of ['calendar-tasks', 'upcoming', 'history', 'views', 'notes'])
			void s.cache.invalidateQueries({ queryKey: [key] })
	return updated.settings
}
export async function store(s: Session, patch: UserGeneralSettingsWritable, signal: AbortSignal) {
	await writeSettings(s, patch, signal)
	return readSettings(s, !!patch.timezone, signal)
}
export type Device = {
	id: string
	device: string
	ip: string
	created: string
	active: string
	current: boolean
}
function device(s: Session, row: LoginSession): Device {
	if (!row.id || !/^[a-zA-Z0-9._-]{1,256}$/.test(row.id) || row.id === '.' || row.id === '..')
		throw new Failure(500)
	return {
		id: row.id,
		device: row.device_info ?? '',
		ip: row.ip_address ?? '',
		created: row.created ?? '',
		active: row.last_active ?? '',
		current: s.isCurrentSession(row.id),
	}
}
export const devices = (s: Session, page: number) => ({
	...fresh,
	queryKey: ['settings', 'sessions', page],
	queryFn: async ({ signal }: Request) => {
		const { data } = await sdk.sessionsList({ client: s.client, signal, query: { page, per_page: 20 } })
		guard(s, signal)
		return {
			items: (data.items ?? []).map((row) => device(s, row)),
			pages: Math.max(data.total_pages ?? 1, 1),
			total: data.total ?? 0,
		}
	},
})
export async function revoke(s: Session, sid: string, signal: AbortSignal) {
	if (device(s, { id: sid }).current) throw new Failure(400)
	await sdk.sessionsDelete({ client: s.client, signal, path: { session: sid } })
	guard(s, signal)
	await s.cache.invalidateQueries({ queryKey: ['settings', 'sessions'] })
}
export async function accountEmail(
	s: Session,
	signal: AbortSignal,
	body: { password: string; new_email: string } | 'resend' | 'cancel',
) {
	const req = { client: s.client, signal }
	if (body === 'cancel') await sdk.userCancelEmailUpdate(req)
	else if (body === 'resend') await sdk.userResendEmailConfirmation(req)
	else await sdk.userUpdateEmail({ ...req, body })
	guard(s, signal)
	return identity(s, signal)
}
export async function password(s: Session, signal: AbortSignal, old_password: string, new_password: string) {
	if (!old_password || !validPassword(new_password)) throw new Failure(400)
	await sdk.userChangePassword({ client: s.client, signal, body: { old_password, new_password } })
	guard(s, signal)
}
export type TOTP = 'absent' | 'pending' | 'enabled'
export async function factor(s: Session, signal: AbortSignal): Promise<TOTP> {
	try {
		const { data } = await sdk.totpGet({ client: s.client, signal, cache: 'no-store' })
		guard(s, signal)
		if (data.enabled === true) return 'enabled'
		if (data.enabled === false && data.secret) return 'pending'
		throw new Failure(500)
	} catch (e) {
		if (e instanceof Failure && e.code === 1016) return 'absent'
		throw e
	}
}
export async function factorKey(s: Session, signal: AbortSignal) {
	const { data } = await sdk.totpGet({ client: s.client, signal, cache: 'no-store' })
	guard(s, signal)
	if (data.enabled !== false || !data.secret) throw new Failure(409)
	return data.secret
}
export async function factorQR(s: Session, signal: AbortSignal) {
	const photo = await sdk.totpQrcode({ client: s.client, signal, cache: 'no-store', parseAs: 'blob' })
	guard(s, signal)
	if (!(photo.data instanceof Blob) || !/^image\/(?:png|jpeg)$/i.test(photo.data.type)) throw new Failure(500)
	return URL.createObjectURL(photo.data)
}
export async function enroll(s: Session, signal: AbortSignal, password: string) {
	const { data } = await sdk.totpEnroll({ client: s.client, signal, cache: 'no-store', body: { password } })
	guard(s, signal)
	if (data.enabled !== false || !data.secret) throw new Failure(500)
}
export async function changeFactor(
	s: Session,
	signal: AbortSignal,
	password: string,
	code: string,
	enable: boolean,
) {
	if (!password || !/^\d{6}$/.test(code)) throw new Failure(400)
	const req = { client: s.client, signal }
	if (enable) await sdk.totpEnable({ ...req, body: { password, passcode: code } })
	else await sdk.totpDisable({ ...req, body: { password, totp_passcode: code } })
	guard(s, signal)
}
export async function avatar(s: Session, signal: AbortSignal) {
	const req = { client: s.client, signal }
	const [current, photo] = await Promise.all([
		sdk.userGetAvatarProvider(req),
		sdk.avatarGet({
			...req,
			path: { username: s.user.username! },
			query: { size: 256 },
			parseAs: 'blob',
			cache: 'no-cache',
		}),
	])
	guard(s, signal)
	if (!(photo.data instanceof Blob) || !photo.data.type.startsWith('image/')) throw new Failure(500)
	return {
		provider: current.data.avatar_provider || 'default',
		url: URL.createObjectURL(photo.data),
		gravatar: photo.response.headers.get('x-astering-gravatar'),
	}
}
export async function changeAvatar(s: Session, signal: AbortSignal, avatar_provider: string) {
	const { data } = await sdk.userSetAvatarProvider({ client: s.client, signal, body: { avatar_provider } })
	guard(s, signal)
	if (data.avatar_provider !== avatar_provider) throw new Failure(500)
	void s.cache.invalidateQueries({ queryKey: accountAvatarKey })
	await invalidateDrive(s)
}
export async function uploadAvatar(
	s: Session,
	signal: AbortSignal,
	avatar: File,
	webp: boolean,
	progress: (loaded: number, total?: number) => void,
) {
	await sdk.userAvatarUpload({
		client: s.client,
		signal,
		body: { avatar },
		headers: { 'X-Vikunja-Image-Mode': webp ? 'webp' : 'original' },
		fetch: s.upload(progress),
	})
	guard(s, signal)
	void s.cache.invalidateQueries({ queryKey: accountAvatarKey })
	await invalidateDrive(s)
}
export function message(e: unknown, zh: boolean) {
	if (e instanceof Failure) {
		if (e.code === 1036)
			return zh
				? '请等一分钟后再申请确认邮件。'
				: 'Wait a minute before requesting another confirmation email.'
		if (e.status === 429) return zh ? '操作过于频繁，请稍后重试。' : 'Too many requests. Try again later.'
		if (e.code === 1002) return zh ? '邮箱已被使用，请检查地址。' : 'Email already in use.'
		if (e.code === 1011) return zh ? '当前密码不正确。' : 'Incorrect current password.'
		if (e.code === 1017 || e.code === 1039)
			return zh ? '请使用最新且尚未使用的六位动态码。' : 'Enter a fresh, unused six-digit code.'
		if (e.code === 1025) return zh ? '从列表中选择有效时区。' : 'Choose a valid time zone from the list.'
		if (e.code === 3017)
			return zh ? '默认项目需要有写入权限。' : 'You need write access to the default project.'
		if (e.code === 4012 || e.status === 413)
			return zh ? '文件超过服务器大小限制。' : 'This file exceeds the server limit.'
		if (e.status === 401 || e.status === 403)
			return zh ? '访问权限已变更，请刷新后重试。' : 'Access changed. Sign in again.'
		if (e.status >= 400 && e.status < 500)
			return zh ? '请核对输入并刷新状态。' : 'Check your input and refresh the current status.'
	}
	return zh
		? '无法确认服务器结果。请先核对当前状态，再重试。'
		: 'Could not verify the result. Check the current status before retrying.'
}
