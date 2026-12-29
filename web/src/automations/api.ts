import * as sdk from '@sdk/sdk.gen'
import type { Automation, AutomationSpecWritable } from '@sdk/types.gen'
import { receiptRoute } from '../core/creation'
import { Failure, type Session } from '../core/session'
const root = ['automations']
export function list(session: Session, page: number, q: string) {
	return {
		queryKey: [...root, 'list', page, q],
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const { data } = await sdk.automationList({
				client: session.client,
				signal,
				query: { page, per_page: 20, q },
			})
			session.check()
			return data
		},
		staleTime: 5000,
		gcTime: 30000,
	}
}
export function read(session: Session, id: string) {
	return {
		queryKey: [...root, id],
		enabled: !!id,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const { data } = await sdk.automationRead({ client: session.client, signal, path: { id } })
			session.check()
			if (data.id !== id) throw new Failure(404)
			return data
		},
		gcTime: 0,
	}
}
export function history(session: Session, id: string, page: number) {
	return {
		queryKey: [...root, id, 'runs', page],
		enabled: !!id,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const { data } = await sdk.automationRuns({
				client: session.client,
				signal,
				path: { id },
				query: { page, per_page: 10 },
			})
			session.check()
			return data
		},
		gcTime: 0,
	}
}
export function receipt(session: Session, id: string, run: string) {
	return {
		queryKey: [...root, id, 'receipt', run],
		enabled: !!id && !!run,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const { data } = await sdk.automationRunRead({ client: session.client, signal, path: { id, run } })
			session.check()
			if (data.id !== run) throw new Failure(404)
			return data
		},
		gcTime: 0,
	}
}
const account = (s: Session) => ({ client: s.client, signal: s.signal })
const capabilities = ['settings', 'capabilities']
export async function creationReceipts(s: Session, fresh: boolean) {
	const load = async (signal: AbortSignal) => (await sdk.info({ client: s.client, signal, cache: 'no-store' })).data
	// An in-flight instance query may have started before the first submission.
	const info = fresh
		? await load(s.signal)
		: await s.cache.fetchQuery({
				queryKey: capabilities,
				queryFn: ({ signal }) => load(signal),
				staleTime: 60000,
				retry: false,
			})
	s.check()
	return (
		'creation_receipt_paths' in info &&
		info.creation_receipt_paths === true &&
		'automation_creation_receipts' in info &&
		info.automation_creation_receipts === true
	)
}
export function refreshCreationCapabilities(s: Session) {
	return s.cache.invalidateQueries({ queryKey: capabilities })
}
export async function createWithReceipt(s: Session, body: AutomationSpecWritable, key: string) {
	// An older server must reject this path if it receives the POST after the
	// capabilities check reached a newer server.
	const { data } = await sdk.automationCreate({
		...account(s),
		...receiptRoute('/ai/automations', key),
		body,
	})
	s.check()
	if (!data?.id) throw new Error('Missing schedule receipt')
	return data
}
export async function save(s: Session, body: AutomationSpecWritable, row?: Automation) {
	const { data } = row?.id
		? await sdk.automationUpdate({
				...account(s),
				path: { id: row.id },
				body: { ...body, expected_revision: row.revision },
			})
		: await sdk.automationCreate({ ...account(s), body })
	s.check()
	if (!row?.id && !data?.id) throw new Error('Missing schedule receipt')
	return data
}
export async function erase(s: Session, row: Automation) {
	await sdk.automationDelete({
		...account(s),
		path: { id: row.id! },
		body: { expected_revision: row.revision },
	})
	s.check()
}
export async function run(s: Session, row: Automation, request_id: string, plan_revision?: number) {
	// Keep the request_id-only .81 SDK interface usable. The candidate API
	// also checks the original plan version when there is no prior receipt.
	const body = { request_id, plan_revision }
	const { data } = await sdk.automationRun({ ...account(s), path: { id: row.id! }, body })
	s.check()
	return data
}
export function refresh(s: Session) {
	s.check()
	return s.cache.invalidateQueries({ queryKey: root })
}
export function error(e: unknown, zh: boolean) {
	if (e instanceof Failure) {
		if (e.status === 409 && e.detail === 'automation_run_receipt_expired')
			return zh
				? '原执行记录已过期。请先核对会话和已完成的改动，避免重复执行。'
				: 'The original receipt expired. Check chats and completed changes before starting another run.'
		if (e.status === 409 && e.detail === 'automation_limit')
			return zh ? '已达到计划或手动执行记录的上限。' : 'Schedule or manual run limit reached.'
		if (e.status === 409 && e.detail === 'automation_running_or_scheduler_busy')
			return zh
				? '计划正在执行或调度器暂忙，请稍后再试。'
				: 'This schedule is running or the scheduler is busy. Try again later.'
		if (e.status === 409 && e.detail === 'automation_changed')
			return zh
				? '计划已在别处更新。请核对最新版本再操作。'
				: 'Schedule changed elsewhere. Check the latest version first.'
		if (e.status === 409)
			return zh
				? '版本已更新或计划在执行中。请查看最新记录后再操作。'
				: 'The schedule changed or is running. Check recent activity first.'
		if (e.status === 404)
			return zh ? '找不到此计划，或你已无权查看。' : 'Schedule missing or no longer accessible.'
		if (e.status === 400 || e.status === 422)
			return zh ? '请检查时间、时区和执行选项。' : 'Check the time, time zone and execution settings.'
		if (e.status === 403) return zh ? '请使用本人账号登录。' : 'Sign in with your own account.'
	}
	return unconfirmed(zh)
}
export function unconfirmed(zh: boolean) {
	return zh ? '没有收到服务器确认。请查看记录再重试。' : 'No confirmation. Check the history before retrying.'
}
