import type { CompassRevisionAction } from '@sdk/types.gen'
import { localize } from '../i18n/messages.svelte'

const captions: Record<CompassRevisionAction, [string, string]> = {
	created: ['创建', 'Created'],
	edited: ['编辑', 'Edited'],
	archived: ['归档', 'Archived'],
	trashed: ['移入回收站', 'Moved to trash'],
	restored_to_library: ['恢复到书库', 'Restored to library'],
	pinned: ['置顶', 'Pinned'],
	unpinned: ['取消置顶', 'Unpinned'],
	audience_changed: ['更改可见范围', 'Changed visibility'],
	restored_revision: ['恢复历史版本', 'Restored a version'],
}

export function changeLabel(
	event: { actions?: CompassRevisionAction[]; restored_from_revision?: number },
	zh: boolean,
) {
	const from = event.restored_from_revision
	const labels = (event.actions ?? []).map((action) => {
		if (action === 'restored_revision' && from) {
			const label = localize(
				'compass.history.action.restoredRevisionFrom',
				zh ? '恢复版本' : 'Restored version',
			)
			return `${label} ${from}`
		}
		const fallback = captions[action]?.[zh ? 0 : 1]
		return fallback && localize('compass.history.action.' + action, fallback)
	})
	return labels.filter(Boolean).join(zh ? '、' : ', ')
}
