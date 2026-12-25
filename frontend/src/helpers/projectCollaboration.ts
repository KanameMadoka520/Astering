import type {Action, Operation} from '@/client/generated'

export const grantLevels = ['read', 'write', 'admin'] as const
export type GrantLevel = typeof grantLevels[number] | 'none'
const grants = ['share_project', 'update_project_share', 'remove_project_share']
const images = ['set_project_background', 'save_chat_image_to_drive']
const clear = 'clear_project_background'
const save = 'save_chat_image_to_drive'

export function collaborationTool(tool = '') {
	return grants.includes(tool) || images.includes(tool) || tool === clear
}

export function acceptsImage(tool = '') {
	return images.includes(tool)
}

function record(json?: string): Record<string, unknown> | undefined {
	if (!json) return
	try {
		const data: unknown = JSON.parse(json)
		if (data && typeof data === 'object' && !Array.isArray(data)) return data as Record<string, unknown>
	} catch { /* Do not show or approve a malformed operation. */ }
}

function id(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function digest(value: unknown): value is string {
	return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

function level(value: unknown): value is GrantLevel {
	return value === 'none' || grantLevels.some(item => item === value)
}

function grant(tool: string, args: Record<string, unknown>, after: Record<string, unknown>) {
	const permission = tool === 'remove_project_share' ? 'none'
		: tool === 'share_project' && !('permission' in args) ? 'read' : args.permission
	if (!level(permission) || after.permission !== permission || !id(args.project_id) || !id(args.user_id)
		|| typeof args.username !== 'string' || !args.username || permission === 'none' && tool !== 'remove_project_share') return
	return {
		projectId: args.project_id,
		userId: args.user_id,
		username: args.username,
		permission,
	}
}

function imageIdentity(args: Record<string, unknown>, value: Record<string, unknown>) {
	if (!digest(args.source_id) || args.source_id !== value.source_id || !digest(value.content_id)
		|| typeof value.file_name !== 'string' || !value.file_name || typeof value.reused !== 'boolean') return
	return {name: value.file_name, reused: value.reused}
}

export function collaborationPreview(op?: Operation) {
	const tool = op?.tool
	if (!op?.id || !tool || op.external || !collaborationTool(tool) || op.status !== 'prepared') return
	const args = record(op.arguments)
	const before = record(op.before)
	const after = record(op.after)
	if (!args || !before || !after) return
	const project = id(args.project_id) && args.project_id === before.project_id && typeof before.project_title === 'string'
		? {id: args.project_id, title: before.project_title} : undefined
	if (grants.includes(tool)) {
		const change = grant(tool, args, after)
		if (!project || !change || before.username !== change.username || before.user_id !== change.userId
			|| !level(before.permission) || !level(before.effective_permission) || typeof before.descendant_count !== 'number'
			|| before.descendant_count < 0 || !Number.isSafeInteger(before.descendant_count)) return
		return {
			kind: 'share' as const,
			project,
			change,
			name: typeof before.name === 'string' ? before.name : '',
			from: before.permission,
			effective: before.effective_permission,
			children: before.descendant_count,
			notify: after.may_notify === true,
			edited: (permission: string) => grantLevels.some(item => item === permission)
				? JSON.stringify({...args, permission}) : undefined,
		}
	}
	if (tool === clear) {
		if (!project || after.has_background !== false) return
		return {kind: 'clear' as const, project}
	}
	if (tool === save ? args.project_id !== undefined : !project || after.has_background !== true) return
	const original = imageIdentity(args, after)
	const jpeg = after.preview_jpeg
	if (!original || !id(after.width) || !id(after.height) || !id(after.size)
		|| typeof jpeg !== 'string' || jpeg.length > 200000 || jpeg.length % 4 !== 0
		|| !/^\/9j\/[a-zA-Z0-9+/]+={0,2}$/.test(jpeg)) return
	return {
		kind: 'image' as const,
		...original,
		project,
		replacing: before.has_background === true,
		preview: 'data:image/jpeg;base64,' + jpeg,
		host: after.source === 'web' && typeof after.host === 'string' ? after.host : '',
		width: after.width,
		height: after.height,
		bytes: after.size,
	}
}

export type CollaborationPreview = NonNullable<ReturnType<typeof collaborationPreview>>

// Only a committed native operation can invalidate private data or supply a link.
// The assistant's own text, a matching MCP name or a preview alone is insufficient.
export function collaborationReceipt(action?: Action, op?: Operation) {
	const tool = action?.tool
	if (!tool || !collaborationTool(tool) || !action?.success || !op?.id || op.id !== action.result_ref || op.external
		|| op.tool !== tool || op.status !== 'succeeded' || !op.verified || op.arguments !== action.arguments) return
	const args = record(action.arguments)
	const result = record(action.result)
	if (!args || !result || result.verified !== true || result.error || result.uncertain || result.success === false
		|| result.executed === false || result.isError || result.code || result.project_id !== args.project_id) return
	if (grants.includes(tool)) {
		const change = grant(tool, args, result)
		if (!change || change.userId !== result.user_id || change.username !== result.username || !level(result.effective_permission)) return
		return {kind: 'share' as const, ...change, effective: result.effective_permission}
	}
	if (tool === clear) {
		if (!id(result.project_id) || result.has_background !== false) return
		return {kind: 'clear' as const, projectId: result.project_id}
	}
	const original = imageIdentity(args, result)
	if (!original || !id(result.drive_file_id)) return
	const file = {id: result.drive_file_id, ...original}
	if (tool === save) {
		if (result.project_id !== undefined || result.has_background !== undefined) return
		return {kind: 'save' as const, file}
	}
	if (!id(result.project_id) || result.has_background !== true) return
	return {kind: 'image' as const, file, projectId: result.project_id}
}

export type CollaborationReceipt = NonNullable<ReturnType<typeof collaborationReceipt>>
