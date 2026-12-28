import type { RunResult, ModelStep, CompactProgress, Usage, ChatTurn } from '@sdk/types.gen'

// Always build an allow-listed document. Never serialize the SDK payload and
// then try to scrub it. MCP strings, provider errors and even model IDs can
// include personal data or fragments of authenticated URLs.
const allowedCodes = new Set([
	'PROVIDER_CONTEXT_OVERFLOW',
	'INVALID_SETTINGS',
	'CONNECTION_UNAVAILABLE',
	'PROVIDER_DESTINATION_DENIED',
	'PROVIDER_UNREACHABLE',
	'PROVIDER_RESPONSE_INVALID',
	'PROVIDER_STREAM_INTERRUPTED',
	'OUTPUT_LIMIT',
	'MODEL_OUTPUT_LIMIT',
	'PROVIDER_RESPONSE_TOO_LARGE',
	'WEB_SEARCH_UNVERIFIED',
	'TOOL_NOT_LOADED',
	'TOOL_PERMISSION_DENIED',
	'INVALID_TOOL_ARGUMENTS',
	'RESOURCE_UNAVAILABLE',
	'RESOURCE_CONFLICT',
	'WRITE_UNCERTAIN',
	'TOOL_UNAVAILABLE',
	'BUDGET_EXHAUSTED',
	'COMPACTION_FAILED',
	'CONNECTION_CHANGED',
	'DEADLINE_EXCEEDED',
	'DELEGATION_INTERRUPTED',
	'EMPTY_CHECKPOINT',
	'INVALID_PROGRESS',
	'INVALID_TRANSITION',
	'MCP_CONNECTION_CHANGED',
	'NO_PROGRESS',
	'STOPPED',
	'UNEXPECTED_TOOL_CALL',
	'WEB_SEARCH_UNAVAILABLE',
	'SUPERSEDED_BY_USER',
	'EXECUTION_INTERRUPTED',
])
function code(raw?: string) {
	if (!raw || typeof raw !== 'string') return
	return allowedCodes.has(raw) || /^PROVIDER_HTTP_[1-5]\d\d$/.test(raw) ? raw : 'OTHER'
}
function select(raw: string | undefined, values: readonly string[]) {
	return typeof raw === 'string' && values.includes(raw) ? raw : undefined
}
function count(value?: number | null) {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}
function flag(value?: boolean) {
	return typeof value === 'boolean' ? value : undefined
}
export function diagnosticStop(value?: string) {
	return select(value, [
		'stop',
		'stop_sequence',
		'end_turn',
		'max_tokens',
		'max_output_tokens',
		'length',
		'tool_calls',
		'tool_use',
		'content_filter',
		'completed',
		'failed',
		'incomplete',
		'STOP',
		'MAX_TOKENS',
		'SAFETY',
		'BLOCKLIST',
	])
}
function protocol(value?: string) {
	return select(value, ['openai-chat', 'openai-responses', 'gemini', 'anthropic'])
}
function trace(value?: string) {
	return typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
		? value
		: undefined
}

export function cache(usage?: Usage) {
	const input = tokenCount(usage, 'input')
	const cached = count(usage?.cached)
	if (!usage?.reported || !usage.cache_reported || !input || cached === undefined || cached > input) return
	return { percentage: Math.round((cached / input) * 1000) / 10, uncached: input - cached }
}

// cache_created is an optional extension from 3.0. Legacy .81 records and
// providers that omit writes must stay "unreported", even when reads exist.
export function created(usage?: Usage) {
	return count((usage as (Usage & { cache_created?: number }) | undefined)?.cache_created)
}

export function measured(steps?: ModelStep[] | null) {
	let read = 0,
		input = 0,
		written = 0,
		reads = 0,
		writes = 0
	for (const { usage } of steps ?? []) {
		if (!usage?.reported) continue
		const write = created(usage)
		if (write !== undefined) {
			written += write
			writes++
		}
		if (!usage.cache_reported) continue
		const tokens = tokenCount(usage, 'input')
		const cached = count(usage.cached)
		if (tokens === undefined || cached === undefined || cached > tokens) continue
		input += tokens
		read += cached
		reads++
	}
	const total = steps?.length ?? 0
	if (!reads && !writes) return
	return {
		total,
		reads,
		writes,
		written: writes ? count(written) : undefined,
		read: reads ? count(read) : undefined,
		input: reads ? count(input) : undefined,
		rate: input && Number.isSafeInteger(input) ? Math.round((read / input) * 1000) / 10 : undefined,
		uncached: reads && Number.isSafeInteger(input) ? input - read : undefined,
	}
}

function usage(value?: Usage, individual = false) {
	if (value?.reported !== true) return
	return {
		input: tokenCount(value, 'input'),
		output: tokenCount(value, 'output'),
		partial: flag(value.partial),
		cached: value.cache_reported === true ? count(value.cached) : undefined,
		cache: individual ? cache(value) : undefined,
		cache_created: created(value),
		reasoning_tokens: value.reasoning_reported === true ? count(value.reasoning) : undefined,
	}
}
type ObservedUsage = Usage & { input_reported?: boolean; output_reported?: boolean }

export function tokenCount(value: ObservedUsage | undefined, field: 'input' | 'output') {
	if (!value?.reported || value[`${field}_reported`] === false) return
	return count(value[field])
}
function rounds(steps?: ModelStep[] | null) {
	return steps?.slice(-48).map((s) => ({
		round: count(s.round),
		http_status: s.http_status && s.http_status >= 100 && s.http_status <= 599 ? count(s.http_status) : undefined,
		streaming: flag(s.streaming),
		requested_streaming: flag(s.requested_streaming),
		duration_ms: count(s.duration_ms),
		first_token_ms: count(s.first_token_ms),
		first_text_ms: count(s.first_text_ms),
		usage: usage(s.usage, true),
		stop_reason: diagnosticStop(s.stop_reason),
		context_window: count(s.context_window),
		max_output_tokens: count(s.max_output_tokens),
		catalog_tool_count: count(s.catalog_tool_count),
		catalog_schema_bytes: count(s.catalog_schema_bytes),
		tool_schema_bytes: count(s.tool_schema_bytes),
		loaded_count: count(s.loaded_tools?.length),
		requested_calls: count(s.tool_calls?.length),
	}))
}
function compression(progress?: CompactProgress) {
	if (!progress) return
	return {
		protocol: protocol(progress.protocol),
		error_code: code(progress.error_code),
		batch: count(progress.batch),
		batches: count(progress.batches),
		attempt: count(progress.attempt),
		usage: usage(progress.usage),
		duration_ms: count(progress.duration_ms),
		rounds: count(progress.steps?.length),
	}
}

function turn(run: RunResult, status?: ChatTurn['status']) {
	const b = run.budget
	const ctx = run.context_status
	return {
		status: select(status, [
			'running',
			'completed',
			'failed',
			'stopped',
			'interrupted',
			'awaiting_approval',
			'awaiting_input',
			'paused',
		]),
		stage: select(run.stage, ['model', 'review', 'tools', 'compacting', 'completed']),
		trace_id: trace(run.trace_id),
		protocol: protocol(run.protocol),
		error_code: code(run.error_code),
		pause: select(run.pause, ['question', 'review', 'budget']),
		duration_ms: count(run.duration_ms),
		first_token_ms: count(run.first_token_ms),
		first_text_ms: count(run.first_text_ms),
		usage: usage(run.usage),
		model_cache: measured(run.steps),
		budget: b && {
			rounds: count(b.rounds),
			round_limit: count(b.round_limit),
			operations: count(b.operations),
			operation_limit: count(b.operation_limit),
			token_limit: count(b.token_limit),
			timeout_seconds: count(b.timeout_seconds),
		},
		context: ctx && {
			tokens: count(ctx.tokens),
			context_window: count(ctx.context_window),
			estimated: flag(ctx.estimated),
			threshold_tokens: count(ctx.threshold_tokens),
		},
		rounds: count(run.steps?.length),
		steps: rounds(run.steps),
		agents: count(run.subagents?.length),
		segments: count(run.segment_count),
		operation_count: count(run.operations?.length),
		operations: run.operations
			?.slice(-64)
			.map((op) => ({
				status: select(op.status, ['prepared', 'running', 'succeeded', 'failed', 'rejected', 'unknown']),
				error_code: code(op.error_code),
				approved: flag(op.approved),
				verified: flag(op.verified),
				external: !!op.external,
			})),
		action_count: count(run.actions?.length),
		actions: run.actions
			?.slice(-64)
			.map((a) => ({ round: count(a.round), success: flag(a.success), duration_ms: count(a.duration_ms) })),
		compaction_count: count(run.auto_compactions?.length),
		auto_compactions: run.auto_compactions?.slice(-8).map((c) => ({
			status: select(c.status, ['running', 'completed', 'failed']),
			duration_ms: count(c.duration_ms),
			before_tokens: count(c.before_tokens),
			after_tokens: count(c.after_tokens),
			usage: usage(c.usage),
			progress: compression(c.progress),
		})),
	}
}

export type Snapshot =
	{ run: RunResult; status?: ChatTurn['status'] } | { compact?: CompactProgress; failed: boolean }

export function report(snapshot: Snapshot) {
	const isRun = 'run' in snapshot
	return JSON.stringify(
		{
			format: 'astering-diagnostic-v1',
			exported_at: new Date().toISOString(),
			includes_private_details: false,
			entry: {
				kind: isRun ? 'agent' : 'compaction',
				metadata: isRun
					? turn(snapshot.run, snapshot.status)
					: {
							failed: snapshot.failed,
							...compression(snapshot.compact),
							steps: rounds(snapshot.compact?.steps),
						},
			},
		},
		null,
		2,
	)
}
