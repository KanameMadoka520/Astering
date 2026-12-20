import {createSharedComposable, useStorage} from '@vueuse/core'

import {useProjects} from '@/composables/useProjects'
import {usePatchProjectFavoriteMutation} from '@/client/queries/projects'
import {usePatchSavedFilterFavoriteMutation} from '@/client/queries/savedFilters'

// Rows share one storage listener and two mutation observers. The mutation variables
// identify the project or filter, and no row relies on shared pending/success state.
export const useSidebarProjects = createSharedComposable(() => ({
	projectList: useProjects(),
	projectFavoriteMutation: usePatchProjectFavoriteMutation(),
	savedFilterFavoriteMutation: usePatchSavedFilterFavoriteMutation(),
	childProjectsOpenState: useStorage<Record<number, boolean>>('navigation-child-projects-open', {}),
}))
