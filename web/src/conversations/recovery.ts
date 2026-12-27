import type { ChatTurn } from '@sdk/types.gen'

// These failures happened between requests, after the previous configuration
// became unusable. The old run stays visible. Never imply retry can move it to
// a different provider or grant a different remote server access.
export function scopeFailure(code: string | undefined, zh: boolean) {
	switch (code) {
		case 'CONNECTION_UNAVAILABLE':
			return zh
				? '模型已不可用，可能已停止共享。已完成的操作保留，请选择可用模型再发起新请求。'
				: 'The model is unavailable or no longer shared. Completed actions are preserved. Choose an available model for a new request.'
		case 'CONNECTION_CHANGED':
			return zh
				? '运行中模型连接发生变化，已停止后续调用。请核对操作记录和模型后发起新请求。'
				: 'The model connection changed during this turn. Further calls stopped. Check prior actions and the selected model before making a new request.'
		case 'MCP_CONNECTION_CHANGED':
			return zh
				? '选中的 MCP 连接已更改或停用。请核对操作记录并重新选择外接工具。'
				: 'A selected MCP server changed or was disabled. Review prior actions and select your external tools again.'
		default:
			return ''
	}
}

// A stop or a lost transport acknowledgement does not prove a write failed.
// Older records may only carry the operation state and no top-level reason.
function uncertain(turn: ChatTurn | undefined) {
	const run = turn?.result
	return (
		run?.error_code === 'WRITE_UNCERTAIN' ||
		run?.error_code === 'SAVE_FAILED' ||
		run?.operations?.some((op) => op.status === 'unknown' || op.error_code === 'WRITE_UNCERTAIN')
	)
}

export function executionIssue(turn: ChatTurn, zh: boolean) {
	const run = turn.result
	if (uncertain(turn)) {
		return zh
			? '未收到执行确认，部分更改可能已经生效。'
			: 'No confirmation arrived. Some changes may already have taken effect.'
	}
	return scopeFailure(run?.error_code, zh) || run?.error || run?.error_code
}

// v3-only extension. Never infer approval or a fresh execution from an old
// pending operation. Outstanding writes must return through the server planner.
export function continuation(last: ChatTurn | undefined, zh: boolean) {
	const code = uncertain(last)
		? 'uncertain'
		: (last as (ChatTurn & { resume_policy?: string }) | undefined)?.resume_policy
	const recheck = code === 'recheck'
	const locked = !!code && !recheck
	const status = last?.status || ''
	const stop = locked && ['awaiting_approval', 'awaiting_input', 'paused'].includes(status)
	const retry =
		!locked &&
		!scopeFailure(last?.result?.error_code, zh) &&
		last?.retryable === true &&
		['failed', 'interrupted', 'stopped'].includes(status)
	const message = !code
		? ''
		: code === 'uncertain'
			? zh
				? '无法确认执行结果，已禁止重试。请先核对操作记录和目标内容。'
				: 'The outcome of this turn is uncertain. Retry is disabled. Check the log and affected items first.'
			: code === 'external'
				? zh
					? '旧回合的外部工具授权无法沿用。请先核对执行记录，再按需重新授权。'
					: 'External tool access has changed. Check past actions before granting access for a new turn.'
				: locked
					? zh
						? '旧回合信息不完整，无法安全继续。记录已保留，请核对后再发起新请求。'
						: 'This turn cannot be safely resumed. Check the saved record before starting a new request.'
					: status === 'awaiting_approval'
						? zh
							? '旧版待审核操作需重新检查权限。生成新预览后，请再次确认才会写入。'
							: 'This legacy proposal needs a fresh permission check and preview. Review it again before any change.'
						: zh
							? '继续旧回合会保留已完成的操作，后续写入需逐项确认。'
							: 'Completed actions will be kept. You will review each new change.'
	return { stop, retry, recheck, locked, message }
}
