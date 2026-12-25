import {
	computed,
	inject,
	onActivated,
	onBeforeUnmount,
	onDeactivated,
	onMounted,
	provide,
	shallowRef,
	type InjectionKey,
	type ShallowRef,
} from 'vue'
import {useRoute, type RouteLocationRaw} from 'vue-router'

import type {CalendarStep} from '@/helpers/navigation/pageCommands'
import type {NoteScope} from './noteLibrary'

type Page =
	| NoteScope
	| {
		kind: 'table'
		pan(direction: 'left' | 'right'): boolean
		scroller(): HTMLElement | undefined
	}
	| {
		kind: 'board'
		columns(): {id: number, title: string, project_view_id?: number}[]
		currentId(): number | undefined
		select(id: number): Promise<boolean>
		scroller(): HTMLElement | undefined
	}
	| {
		kind: 'calendar'
		step(command: CalendarStep): RouteLocationRaw | undefined
	}

const pageKey: InjectionKey<ShallowRef<Page | undefined>> = Symbol('navigationPage')

// Bind to the current authenticated layout. No global command bus, DOM
// clicking, or cached project data. Inactive keep-alive views unsubscribe.
export function provideNavigationPage() {
	provide(pageKey, shallowRef<Page>())
}

export function registerNavigationPage(page: Page) {
	const current = inject(pageKey, null)
	if (!current) return

	function mount() {
		if (current) current.value = page
	}
	function release() {
		if (current?.value === page) current.value = undefined
	}
	onMounted(mount)
	onActivated(mount)
	onDeactivated(release)
	onBeforeUnmount(release)
}

export function useNavigationPage() {
	const route = useRoute()
	const current = inject(pageKey, null)
	return computed(() => {
		const page = current?.value
		// A task dialog can cover a board or calendar without unmounting it.
		if ((page?.kind === 'board' || page?.kind === 'table') && route.name === 'project.view') return page
		if (page?.kind === 'calendar' && route.name === 'calendar') return page
		if (page?.kind === 'notes' && (route.name === 'notes' || route.name === 'notes.detail')) return page
		return undefined
	})
}
