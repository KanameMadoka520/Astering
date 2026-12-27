import type { ProjectView } from '@sdk/types.gen'

// A manual board's layout remains valid when someone changes its name,
// default or done column. Rebuilding the whole board on these metadata
// updates would silently destroy local drafts and mask 409 responses.
export function viewIdentity(project: number, view: ProjectView) {
	const revision =
		view.view_kind === 'kanban' && view.bucket_configuration_mode === 'manual'
			? [view.bucket_configuration, view.filter]
			: view.updated
	return JSON.stringify([project, view.id, view.view_kind, view.bucket_configuration_mode, revision])
}
