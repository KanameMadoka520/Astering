import type { Operation } from '@sdk/types.gen'

// These captions describe the proposal, never a successful write. Keep the
// original identifier for unknown tools and for servers using similar names.
const labels = new Map<string, readonly [string, string]>([
	['create_task', ['新建任务', 'Create task']],
	['update_task', ['修改任务', 'Edit task']],
	['bulk_update_tasks', ['批量修改任务', 'Edit multiple tasks']],
	['delete_task', ['删除任务', 'Delete task']],
	['assign_task', ['指派任务', 'Assign task']],
	['unassign_task', ['移除任务负责人', 'Remove assignee']],
	['relate_tasks', ['关联任务', 'Link tasks']],
	['unrelate_tasks', ['解除任务关联', 'Unlink tasks']],
	['add_comment', ['添加评论', 'Add comment']],
	['create_label', ['新建标签', 'Create label']],
	['add_task_label', ['给任务添加标签', 'Add label to task']],
	['remove_task_label', ['移除任务标签', 'Remove label from task']],
	['configure_task_routine', ['设置打卡规则', 'Configure routine']],
	['check_in_task_routine', ['任务打卡', 'Record check-in']],
	['set_task_routine_progress', ['修改打卡进度', 'Change routine progress']],
	['reorder_view_tasks', ['调整任务顺序', 'Reorder tasks']],
	['create_bucket', ['新建栏目', 'New column']],
	['update_bucket', ['修改栏目', 'Edit column']],
	['delete_bucket', ['删除栏目', 'Remove column']],
	['move_task_to_bucket', ['移动任务', 'Move task']],
	['set_task_repeat_bucket', ['设置重复任务返回位置', 'Set return column']],
	['set_view_buckets', ['设置看板栏目', 'Configure board columns']],
	['create_project', ['新建项目', 'Create project']],
	['update_project', ['修改项目', 'Edit project']],
	['set_project_completed', ['修改项目完成状态', 'Change project completion status']],
	['update_project_announcement', ['修改项目公告', 'Edit project announcement']],
	['share_project', ['共享项目', 'Share project']],
	['update_project_share', ['更改项目权限', 'Change project access']],
	['remove_project_share', ['撤销项目共享', 'Revoke project access']],
	['save_project_version', ['保存项目版本', 'Save project version']],
	['restore_project_version', ['恢复项目版本', 'Restore project version']],
	['set_project_background', ['更改项目背景', 'Set project background']],
	['clear_project_background', ['移除项目背景', 'Remove project background']],
	['save_chat_image_to_drive', ['保存对话图片到网盘', 'Save chat image to Drive']],
	['attach_chat_files_to_task', ['将对话文件附加到任务', 'Attach chat files to task']],
	['insert_chat_image', ['在任务中插入对话图片', 'Insert chat image in task']],
	['update_task_description_image', ['修改任务描述中的图片', 'Edit image in task description']],
	['remove_task_description_image', ['从任务描述移除图片', 'Remove image from task description']],
	['list_wellness_entries', ['查看饮食和饮水记录', 'View meals and water']],
	['get_wellness_summary', ['汇总休养生息记录', 'Summarize Wellness logs']],
	['log_wellness', ['记录饮食或饮水', 'Log a meal or water']],
	['update_wellness_entry', ['修改饮食或饮水记录', 'Edit a meal or water log']],
	['delete_wellness_entry', ['删除饮食或饮水记录', 'Delete a meal or water log']],
	['list_wellness_sleep', ['查看睡眠记录', 'View sleep logs']],
	['log_wellness_sleep', ['记录睡眠', 'Log sleep']],
	['update_wellness_sleep', ['修改睡眠记录', 'Edit sleep log']],
	['delete_wellness_sleep', ['删除睡眠记录', 'Delete sleep log']],
	['list_wellness_reviews', ['查看休养生息复盘列表', 'List Wellness reviews']],
	['get_wellness_report_data', ['比较休养生息数据', 'Compare Wellness periods']],
	['get_wellness_review', ['查看休养生息复盘', 'Read a Wellness review']],
	['create_note', ['新建笔记', 'Create note']],
	['update_note', ['修改笔记', 'Edit note']],
	['delete_note', ['删除笔记', 'Delete note']],
	['create_compass_space', ['新建星图空间', 'Create Compass space']],
	['update_compass_space', ['修改星图空间', 'Edit Compass space']],
	['create_compass_entry', ['新建星图条目', 'Create Compass entry']],
	['update_compass_entry', ['修改星图条目', 'Edit Compass entry']],
	['restore_compass_revision', ['恢复星图条目版本', 'Restore Compass entry revision']],
])

export function approvalTitle(operation: Pick<Operation, 'tool' | 'external'> | undefined, zh: boolean) {
	const id = operation?.tool
	return !id || operation.external ? id : (labels.get(id)?.[zh ? 0 : 1] ?? id)
}

export function toolCaption(tool: string | undefined, zh: boolean) {
	return tool?.includes('wellness') || tool === 'attach_chat_files_to_task'
		? (approvalTitle({ tool }, zh) ?? tool)
		: tool || '—'
}
