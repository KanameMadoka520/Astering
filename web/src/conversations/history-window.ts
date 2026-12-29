import type { ChatTurn, Conversation } from '@sdk/types.gen'
import { instanceInfo } from '../core/instanceInfo'
import { Failure, type Session } from '../core/session'
import { isConversationId } from './identifier'

export const historyPageSize = 16

type Full = { mode: 'full'; conversation: Conversation; total_turns: number; start: 0; revision: '' }
export type HistoryWindow = {
	mode: 'window'
	conversation: Conversation & { turns: ChatTurn[] }
	total_turns: number
	start: number
	revision: string
}
type WindowResponse = Full | HistoryWindow
export type PageRequest = { start: number; limit: number; revision: string }

export async function supportsHistoryWindow(session: Session) {
	const capabilities = await instanceInfo(session)
	return 'conversation_history_window' in capabilities && capabilities.conversation_history_window === true
}

export function parseWindow(value: unknown, id: string, request?: PageRequest): WindowResponse {
	if (typeof value !== 'object' || value === null) throw new Error('invalid_history_window')
	const result = value as WindowResponse
	const { conversation, total_turns, start, revision, mode } = result
	if (
		conversation?.id !== id ||
		!Number.isSafeInteger(total_turns) ||
		total_turns < 0 ||
		!Number.isSafeInteger(start) ||
		start < 0 ||
		!Array.isArray(conversation.turns)
	) throw new Error('invalid_history_window')
	if (mode === 'full' && !request && start === 0 && revision === '' && conversation.turns.length === total_turns)
		return result
	if (
		mode !== 'window' ||
		!/^[a-f0-9]{64}$/.test(revision) ||
		conversation.turns.length < 1 ||
		conversation.turns.length !== Math.min(request?.limit ?? historyPageSize, total_turns - start) ||
		conversation.turns.some((turn) => typeof turn?.id !== 'string' || !turn.id) ||
		new Set(conversation.turns.map((turn) => turn.id)).size !== conversation.turns.length ||
		(request
			? start !== request.start || revision !== request.revision
			: start + conversation.turns.length !== total_turns || conversation.turns.at(-1)?.status !== 'completed')
	) throw new Error('invalid_history_window')
	return result
}

export async function readWindow(session: Session, id: string, signal: AbortSignal, request?: PageRequest) {
	if (!isConversationId(id)) throw new Failure(404)
	const { data } = await session.client.get<{ 200: unknown }, { default: unknown }, true>({
		url: '/ai/conversations/{id}/history-window',
		path: { id },
		query: request,
		signal,
		cache: 'no-store',
		throwOnError: true,
	})
	session.check()
	signal.throwIfAborted()
	return parseWindow(data, id, request)
}

export const historyDenied = (error: unknown) =>
	error instanceof Failure && [401, 403, 404].includes(error.status)

export const historyChanged = (error: unknown) =>
	error instanceof Failure && error.status === 409
