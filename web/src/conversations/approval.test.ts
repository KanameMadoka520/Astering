import { describe, expect, it } from 'vitest'
import { approvalTitle } from './approval'

describe('approval titles', () => {
	it('shows the operation without implying that it has run', () => {
		expect(approvalTitle({ tool: 'create_task' }, true)).toBe('新建任务')
		expect(approvalTitle({ tool: 'bulk_update_tasks' }, false)).toBe('Edit multiple tasks')
		expect(approvalTitle({ tool: 'remove_task_description_image' }, true)).toBe('从任务描述移除图片')
	})
	it('does not present a remote or unknown tool as a native action', () => {
		expect(approvalTitle({ tool: 'create_task', external: { server_id: 's1' } }, true)).toBe('create_task')
		expect(approvalTitle({ tool: 'custom_action' }, false)).toBe('custom_action')
		expect(approvalTitle({ tool: 'constructor' }, true)).toBe('constructor')
		expect(approvalTitle(undefined, false)).toBeUndefined()
	})
})
