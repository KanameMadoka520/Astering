import { settings, settingsKey } from './modelQuery'
import { versioned } from './precondition'
import * as sdk from '@sdk/sdk.gen'
import type {
	Connection,
	ConnectionWritable,
	Settings,
	SettingsWritable,
	ShareControl,
	SharedChoiceWritable,
	AiShareRecipient,
	SpeechProvider,
	McpConnectionWritable,
} from '@sdk/types.gen'
import { Failure, type Session } from '../core/session'

type FallbackKey = { id: string; api_key?: string }
type ConnectionWithFallbackKeys = Connection & { fallback_keys?: readonly { id: string }[] | null }
export type Entry = ConnectionWritable & { fallback_keys?: FallbackKey[] }
export const fallbackKeyLimit = 7
export type Kind = NonNullable<Entry['kind']>
export type Role = SharedChoiceWritable['role']
export const roles: Role[] = ['assistant', 'cleanup', 'transcription']
export type Revision = { data: Settings; revision: string }

// A saved key never enters the browser, and a newly typed one stays out of the snapshot.
export function connectionDraft(entry: Entry | McpConnectionWritable, ...options: unknown[]) {
	const { api_key, fallback_keys, ...fields } = entry as Entry
	return JSON.stringify([fields, !!api_key, fallback_keys?.map((key) => [key.id, !!key.api_key]), ...options])
}
export function canDiscardConnection(changed: boolean, zh: boolean, physical: boolean) {
	return (
		!changed ||
		(!physical &&
			window.confirm(zh ? '放弃尚未保存的连接设置？' : 'Discard the unsaved connection settings?'))
	)
}
export const channel = (kind: Kind) =>
	({
		chat: ['openai-chat', 'openai-responses', 'anthropic', 'gemini'],
		transcription: [
			'openai-transcription',
			'openai-audio',
			'openai-realtime',
			'gemini',
			'dashscope-asr',
			'qwen-asr-realtime',
			'dashscope-file-asr',
			'volcengine-asr',
			'elevenlabs-transcription',
			'elevenlabs-realtime',
			'soniox-realtime',
			'mimo-asr',
			'sensevoice',
		],
	})[kind] as Entry['protocol'][]

export function writable(c: Connection): Entry {
	const {
		has_key: _key,
		resolved: _resolved,
		fallback_keys: _fallbackKeys,
		...rest
	} = c as ConnectionWithFallbackKeys
	return { ...rest, speech: rest.speech ? { ...rest.speech } : undefined }
}

export function savedFallbackKeys(c?: Connection): FallbackKey[] {
	return ((c as ConnectionWithFallbackKeys | undefined)?.fallback_keys ?? []).map(({ id }) => ({ id }))
}

export function officialOpenAI(c: Connection) {
	if (!c.protocol?.startsWith('openai-')) return false
	try {
		const url = new URL(c.base_url ?? '')
		return url.origin === 'https://api.openai.com' && !url.username && !url.password
	} catch {
		return false
	}
}

export type ConnectionForm = { draft: Entry; words: string; input: string }

export function privateAddress(value: string) {
	if (/[?#]/.test(value)) return true
	try {
		const url = new URL(value)
		return !!(url.username || url.password)
	} catch {
		return value.includes('@')
	}
}

export function temporaryConnection({ draft, words, input }: ConnectionForm): ConnectionForm {
	const { api_key: _key, fallback_keys, ...fields } = draft
	for (const name of ['base_url', 'web_search_base_url'] as const) {
		const value = fields[name]
		if (value && privateAddress(value)) delete fields[name]
	}
	return {
		draft: {
			...fields,
			speech: fields.speech ? { ...fields.speech } : undefined,
			fallback_keys: fallback_keys?.map(({ id }) => ({ id })),
		},
		words,
		input,
	}
}

export function asBody(data: Settings, change?: Entry, remove?: string): SettingsWritable {
	const { assistant, cleanup, transcription, persona } = data
	const connections = (data.connections ?? []).filter((c) => c.id !== remove).map(writable)
	const body: SettingsWritable = { assistant, cleanup, transcription, persona, connections }
	if (change) {
		const found = connections.findIndex((c) => c.id === change.id)
		if (found >= 0) connections[found] = change
		else connections.push(change)
	}
	for (const role of roles) {
		if (body[role] && (body[role] === remove || (body[role] === change?.id && change?.speech?.disabled)))
			body[role] = ''
	}
	return body
}

export function chosen(data: Settings, role: Role, id: string) {
	return [...(data.connections ?? []), ...(data.shared_connections ?? [])].find(
		(c) =>
			c.id === id &&
			c.kind === (role === 'transcription' ? 'transcription' : 'chat') &&
			(!('speech' in c) || !c.speech?.disabled),
	)
}
export function host(raw?: string) {
	try {
		return new URL(raw ?? '').host
	} catch {
		return ''
	}
}

export const sharedDestinationConflict = (err: unknown) =>
	err instanceof Failure && err.detail === 'ai_shared_destination_changed'

export function explain(err: unknown, zh: boolean) {
	if (sharedDestinationConflict(err))
		return zh
			? '此连接仍有有效共享。更换服务地址、协议或服务账户前，请新建连接，或先撤销现有授权。'
			: 'This connection has active grants. To change its endpoint, protocol, or service account, create a new connection or revoke the existing grants first.'
	if (err instanceof Failure) {
		if (err.status === 409 || err.status === 404)
			return zh ? '记录已变化，刷新后再试。' : 'The record has changed. Refresh and retry.'
		if (err.status === 422 || err.status === 400)
			return zh
				? '请检查协议、地址和选项。更改密钥使用的地址后须重新填写密钥。'
				: 'Check the protocol, URL and options. A new endpoint needs a new key.'
		if (err.status === 403)
			return zh
				? '你没有此操作的权限。请刷新后查看可用的连接。'
				: 'This action is unavailable. Refresh to see the connections you can use.'
	}
	return zh
		? '请求未完成。请检查网络，刷新确认保存状态。'
		: 'Request incomplete. Check your connection and refresh to verify the result.'
}

const account = (s: Session) => ({ client: s.client, signal: s.signal })
async function verified(
	s: Session,
	{ data, response }: { data: Settings; response: Response },
): Promise<Revision> {
	s.check()
	const revision = response.headers.get('x-astering-settings-version')
	if (!revision) throw new Failure(409)
	// An older in-flight directory read must not undo the model choice just saved.
	await s.cache.cancelQueries({ queryKey: settingsKey }, { revert: false })
	s.check()
	s.cache.setQueryData(settingsKey, versioned(data, response))
	return { data, revision }
}

export async function fetchSettings(s: Session) {
	const { settingsVersion: revision, ...data } = await s.cache.fetchQuery({ ...settings(s), staleTime: 0 })
	s.check()
	if (!revision) throw new Failure(409)
	return { data, revision }
}

export async function save(s: Session, { revision }: Revision, body: SettingsWritable) {
	return verified(
		s,
		await sdk.tcyAiSaveSettings({
			...account(s),
			headers: { 'x-astering-settings-version': revision },
			body,
		}),
	)
}

export async function changeDefault(s: Session, snapshot: Revision, role: Role, id: string) {
	const expected_id = snapshot.data[role] ?? ''
	if (id.startsWith('shared-') || (!id && expected_id.startsWith('shared-'))) {
		return verified(
			s,
			await sdk.aiConnectionShareChoose({ ...account(s), body: { role, expected_id, connection_id: id } }),
		)
	}
	const body = asBody(snapshot.data)
	body[role] = id
	return save(s, snapshot, body)
}

export async function presets(s: Session): Promise<SpeechProvider[]> {
	const { data } = await sdk.tcyAiSpeechProviders(account(s))
	s.check()
	return data ?? []
}
// The checked-in SDK is the .81 contract. Newer servers may restrict a
// previously shared connection while keeping its old grants revocable.
export const revokeOnly = (control?: ShareControl) =>
	!!control && 'revoke_only' in control && control.revoke_only === true

export async function recipients(
	s: Session,
	control: ShareControl,
	page: number,
	q: string,
	shared_only: boolean,
	signal: AbortSignal,
) {
	const { connection_id, version } = control
	const { data } = await sdk.aiConnectionShareTargets({
		client: s.client,
		signal,
		query: { connection_id, version, page, per_page: 12, q, shared_only },
	})
	s.check()
	return data
}
export async function grant(
	s: Session,
	c: ShareControl,
	recipients: AiShareRecipient[],
	days: number,
	automations: boolean,
) {
	const { connection_id, version } = c
	await sdk.aiConnectionShareGrant({
		...account(s),
		body: { connection_id, version, recipients, days, allow_automations: automations },
	})
	s.check()
}
export async function revoke(s: Session, id: string) {
	await sdk.aiConnectionShareRevoke({ ...account(s), path: { id } })
	s.check()
}

export { settings } from './modelQuery'
export { modal, closeModal } from '../shell/modal'

export function diagnose(e: unknown, zh: boolean) {
	if (e instanceof Failure) {
		const messages: Record<string, [string, string]> = {
			provider_credentials_rejected: [
				'服务商拒绝了认证。请检查密钥与模型权限。',
				'Provider rejected authentication. Check your key and model access.',
			],
			provider_busy: ['服务商暂时限流，请稍后重试。', 'Rate limited by the provider. Retry later.'],
			provider_configuration_rejected: [
				'服务商拒绝了请求。请检查协议、地址和模型。',
				'Request rejected. Check protocol, URL and model.',
			],
			provider_response_limit: ['服务商返回内容超出限制。', 'The provider response exceeded the size limit.'],
			provider_check_failed: [
				'未能完成连接验证。请检查地址、网络及服务商状态。',
				'Connection check failed. Check URL, network and service status.',
			],
			provider_timeout: ['验证超时，请稍后重试。', 'Connection check timed out. Please retry later.'],
		}
		const message = messages[e.detail ?? '']
		if (Array.isArray(message)) return message[zh ? 0 : 1]
	}
	return explain(e, zh)
}
