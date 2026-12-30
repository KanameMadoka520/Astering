import type { ChatProfile } from '../core/chatProfiles'
import { applyConversationPatch, isStreamRecord, streamRevision } from './patch'
import type { Conversation, ChatTurn, AssistantOptions, AssistantProfile, Settings } from '@sdk/types.gen'

// One run occupies one event stream. A reconnect always starts with a snapshot.
// Do not merge events across chat/turn IDs or buffer an unbounded partial frame.
type Activity = Pick<
	Conversation,
	| 'latest_reply_id'
	| 'unread'
	| 'compacting'
	| 'compact_progress'
	| 'compact_error'
	| 'compact_text'
	| 'compactions'
> & { turn: ChatTurn }
export async function* activities(bytes: ReadableStream<Uint8Array>, signal: AbortSignal) {
	const reader = bytes.getReader(),
		decoder = new TextDecoder()
	let pending = '',
		revision = 0
	let baseline: Record<string, unknown> | undefined
	try {
		while (true) {
			const { done, value } = await reader.read()
			signal.throwIfAborted()
			if (done) return
			pending += decoder.decode(value, { stream: true })
			let end
			while ((end = pending.search(/\r?\n\r?\n/)) >= 0) {
				const frame = pending.slice(0, end)
				pending = pending.slice(end + (pending[end] === '\r' ? 4 : 2))
				const lines = frame.split(/\r?\n/)
				const name = lines
					.find((line) => line.startsWith('event:'))
					?.slice(6)
					.trim()
				if (!name || !['activity', 'snapshot', 'delta'].includes(name)) continue
				const payload = lines
					.filter((line) => line.startsWith('data:'))
					.map((line) => line.slice(5))
					.join('\n')
				const data: unknown = JSON.parse(payload)
				if (!isStreamRecord(data)) throw new Error('incomplete_activity')
				if (name === 'activity') {
					revision = 0
					baseline = data
				} else if (name === 'snapshot') {
					if (!isStreamRecord(data.snapshot)) throw new Error('invalid_snapshot')
					baseline = data.snapshot
					revision = streamRevision(data.revision)
				} else {
					if (!baseline || revision === 0 || data.base !== revision || data.revision !== revision + 1)
						throw new Error('stale_delta')
					baseline = applyConversationPatch(baseline, data.patch)
					revision += 1
				}
				const msg = baseline as Activity
				if (!msg?.turn?.id || !msg.turn.status) throw new Error('incomplete_activity')
				yield msg
			}
			if (pending.length > 32 * 1024 * 1024) throw new Error('activity_overflow')
		}
	} finally {
		await reader.cancel().catch(() => {})
		reader.releaseLock()
	}
}
export function models(settings: Settings | undefined) {
	return [...(settings?.connections ?? []), ...(settings?.shared_connections ?? [])]
		.filter((item) => item.kind === 'chat' && item.id)
		.map((item) => ({
			id: item.id!,
			name: item.name || item.model || item.id!,
			model: item.model,
			search: item.web_search_protocol || undefined,
			shared: 'shared_by' in item ? item.shared_by : undefined,
			images: (item.resolved?.input_types ?? ('input_types' in item ? item.input_types : []))?.includes(
				'image',
			),
		}))
}
export function profiles(settings: Settings | undefined, zh: boolean): AssistantProfile[] {
	const read: AssistantOptions = {
		mode: 'read',
		approval: 'smart',
		search_mode: 'auto',
		tool_modules: { project_tasks: 'read', compass: 'off', notes: 'off', wellness: 'off' },
		max_rounds: 8,
		max_operations: 20,
		timeout_seconds: 120,
	}
	const write: AssistantOptions = {
		...read,
		mode: 'write',
		approval: 'review',
		tool_modules: { ...read.tool_modules, project_tasks: 'write' },
		max_rounds: 12,
		max_operations: 30,
		timeout_seconds: 180,
	}
	return [
		{ id: 'ask', name: zh ? '查询与建议' : 'Ask', options: read },
		{ id: 'plan', name: zh ? '计划并逐项审核' : 'Review each change', options: write },
		{
			id: 'assist',
			name: zh ? '协助执行' : 'Assist',
			options: { ...write, approval: 'smart', max_rounds: 16, max_operations: 40 },
		},
		{
			id: 'batch',
			name: zh ? '批量处理' : 'Batch',
			options: { ...write, max_rounds: 24, max_operations: 80, timeout_seconds: 300 },
		},
		...(settings?.preferences?.profiles ?? []),
	]
}
// An explicit preset belongs to this draft, even if a different device
// removes it. Only a genuinely unselected draft follows the account default.
export function selectedProfile(
	choices: AssistantProfile[],
	requested: string,
	accountDefault?: string,
	changes?: AssistantProfile,
): AssistantProfile | undefined {
	const id = requested || accountDefault || 'ask'
	const selected = choices.find((item) => item.id === id)
	return selected && changes?.id === id ? changes : selected
}
// .81's API allowed an MCP list in profiles. Like the previous web client,
// treat the current composer's explicit picks as the only source of grants.
export function chatOptions(options: AssistantOptions | undefined, remotes: readonly string[]) {
	return { ...options, mcp_server_ids: [...remotes] }
}

export function canRestoreProfile(
	options: AssistantOptions | undefined,
	account: AssistantOptions | undefined,
) {
	if (!options || options.mode === 'write' || options.approval === 'unattended' || options.enable_subagents)
		return false
	if (options.search_mode === 'required' || (options.search_mode !== 'off' && account?.search_mode === 'off'))
		return false
	// Copying a tab can copy session storage. A saved reference can retain
	// restrictions, but never activate modules that the account default closes.
	const access = (profile: AssistantOptions | undefined) => ({
		project_tasks: profile?.tool_modules?.project_tasks !== 'off',
		compass: !!profile?.tool_modules?.compass && profile.tool_modules.compass !== 'off',
		notes: !!profile?.tool_modules?.notes && profile.tool_modules.notes !== 'off',
		wellness: !!profile?.tool_modules?.wellness && profile.tool_modules.wellness !== 'off',
	})
	const requested = access(options)
	const baseline = access(account)
	return (Object.keys(requested) as (keyof typeof requested)[]).every(
		(key) => !requested[key] || baseline[key],
	)
}

export function profileRestricted(
	candidate: AssistantProfile | undefined,
	account: AssistantProfile | undefined,
	stored: ChatProfile | null | undefined,
	active: { preset: string; profileRevision?: number },
	revision: number,
	hasHistory: boolean,
) {
	if (!candidate) return true
	if (active.preset) return active.profileRevision !== undefined && active.profileRevision !== revision
	if (stored === false) return true
	if (stored) return stored.revision !== revision || !canRestoreProfile(candidate.options, account?.options)
	// A new account default is not evidence that tools were enabled in a prior conversation.
	return hasHistory && !canRestoreProfile(candidate.options, undefined)
}

export function selectedModel(
	list: ReturnType<typeof models>,
	manual?: string,
	bound?: string,
	account?: string,
) {
	const id = manual || bound || account
	return list.find((item) => item.id === id)
}

export function chatOnly(zh: boolean): AssistantProfile {
	return {
		id: '',
		name: zh ? '仅对话' : 'Chat only',
		options: {
			mode: 'read',
			approval: 'review',
			allow_delete: false,
			search_mode: 'off',
			enable_subagents: false,
			tool_modules: { project_tasks: 'off', compass: 'off', notes: 'off', wellness: 'off' },
		},
	}
}
export function unsupported(opts: AssistantOptions, hasSearch = false) {
	return opts.search_mode === 'required' && !hasSearch
}
