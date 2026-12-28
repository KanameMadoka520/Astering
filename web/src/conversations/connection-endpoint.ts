import type { Entry } from './model-settings'

type Protocol = NonNullable<Entry['protocol']>
export type Region = 'beijing' | 'singapore'

const textPaths: Partial<Record<Protocol, string>> = {
	'openai-chat': 'chat/completions',
	'openai-responses': 'responses',
	anthropic: 'messages',
}
const speechPaths: Partial<Record<Protocol, string>> = {
	'openai-transcription': 'audio/transcriptions',
	'openai-audio': 'chat/completions',
	'mimo-asr': 'chat/completions',
	sensevoice: 'api/v1/asr',
	'elevenlabs-transcription': 'speech-to-text',
	'dashscope-file-asr': 'api/v1/services/aigc/multimodal-generation/generation',
	'dashscope-asr': 'api-ws/v1/inference',
	'qwen-asr-realtime': 'api-ws/v1/realtime',
	'openai-realtime': 'realtime',
	'elevenlabs-realtime': 'speech-to-text/realtime',
	'soniox-realtime': 'transcribe-websocket',
	'volcengine-asr': 'api/v3/sauc/bigmodel',
}
const realtime = new Set<Protocol>([
	'dashscope-asr',
	'qwen-asr-realtime',
	'openai-realtime',
	'elevenlabs-realtime',
	'soniox-realtime',
	'volcengine-asr',
])

export function workspaceEndpoint(standard: string, region: Region) {
	const code = region === 'beijing' ? 'cn-beijing' : 'ap-southeast-1'
	const url = new URL(standard)
	return url.protocol + '//{workspace_id}.' + code + '.maas.aliyuncs.com' + url.pathname
}

function safeBase(value: string) {
	if (/[?#]/.test(value)) return
	try {
		const url = new URL(value)
		if (url.hostname && !url.username && !url.password) return url
	} catch {
		return
	}
}

// Match the request paths in agent-runtime. This preview does not fetch or
// validate a connection and receives no authentication or recognition content.
export function connectionEndpoint(
	{
		kind,
		protocol,
		model,
		base_url,
		non_streaming,
	}: Pick<Entry, 'kind' | 'protocol' | 'model' | 'base_url' | 'non_streaming'>,
	workspace?: string,
) {
	if (!protocol || !base_url) return
	const voice = kind === 'transcription'
	let base = base_url.trim()
	if (base.includes('{workspace_id}')) {
		if (!voice || !workspace || !/^[a-zA-Z0-9_-]{1,100}$/.test(workspace)) return
		base = base.replaceAll('{workspace_id}', workspace)
	}
	const url = safeBase(base)
	if (!url) return
	const socket = voice && realtime.has(protocol)
	if (socket && url.protocol === 'https:') url.protocol = 'wss:'
	if (url.protocol !== (socket ? 'wss:' : 'https:')) return
	let suffix = (voice ? speechPaths : textPaths)[protocol]
	const stream = !voice && !non_streaming
	const name = model?.trim() ?? ''
	if (protocol === 'gemini') {
		const id = name.replace(/^models\//, '')
		if (!/^[a-zA-Z0-9_.-]+$/.test(id)) return
		suffix = 'models/' + id + ':' + (stream ? 'streamGenerateContent' : 'generateContent')
	}
	if (!suffix) return
	const path = url.pathname.replace(/\/+$/, '')
	const nativeVolcengine =
		protocol === 'volcengine-asr' && /\/api\/v3\/sauc\/bigmodel_(?:async|nostream)$/.test(path)
	if (!voice || protocol === 'gemini' || (!path.endsWith('/' + suffix) && !nativeVolcengine))
		url.pathname = path + '/' + suffix
	if (protocol === 'gemini' && stream) url.searchParams.set('alt', 'sse')
	if (protocol === 'openai-realtime') url.searchParams.set('intent', 'transcription')
	if (protocol === 'qwen-asr-realtime' && name) url.searchParams.set('model', name)
	return url.href
}

export function searchEndpoint(
	form: Pick<
		Entry,
		| 'base_url'
		| 'model'
		| 'non_streaming'
		| 'web_search_base_url'
		| 'web_search_model'
		| 'web_search_protocol'
	>,
) {
	const protocol = form.web_search_protocol
	const primary = safeBase(form.base_url?.trim() ?? '')
	if (primary?.protocol !== 'https:' || !protocol) return
	const target = form.web_search_base_url?.trim()
	const base = target ? safeBase(target) : primary
	if (!base || base.origin !== primary.origin) return
	if (protocol === 'deepseek') {
		if (!target && primary.origin === 'https://api.deepseek.com') base.pathname = '/v1'
		base.pathname = base.pathname.replace(/\/+$/, '') + '/tools/search'
		return base.href
	}
	return connectionEndpoint({
		kind: 'chat',
		protocol,
		base_url: base.href,
		model: form.web_search_model?.trim() || form.model,
		non_streaming: form.non_streaming,
	})
}
