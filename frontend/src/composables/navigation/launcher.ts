import {onScopeDispose, ref, shallowRef, watch} from 'vue'
import {useEventListener} from '@vueuse/core'
import {useRoute} from 'vue-router'

import {captureClientRequestContext, isClientRequestContextCurrent} from '@/client/requestContext'
import {useAuthStore} from '@/stores/auth'
import {useBaseStore} from '@/stores/base'
import {useIsMobile} from '@/composables/useIsMobile'
import {provideNavigationPage} from './page'

export const panelOpen = ref(false)
export const navigated = ref(0)
export const arrival = shallowRef<{message: string, canReturn: boolean}>()
export function openNavigation() {
	panelOpen.value = true
}

// Only remember a page the app actually displayed during this login. Never
// delegate "back" to the browser: it could leave the site or replay a login.
const returnable = new Set([
	'home', 'projects.index', 'project.view', 'project.versions', 'projects.history', 'task.detail', 'tasks.range',
	'calendar', 'notes', 'notes.detail', 'compass.index', 'compass.space', 'compass.entry', 'drive', 'tcy-ai',
	'automations', 'teams.index', 'labels.index', 'user.settings.general', 'user.settings.ai', 'user.settings.push',
	'user.settings.storage', 'user.settings.showcase', 'user.settings.avatar', 'user.settings.sessions',
])

export function useNavigationHost() {
	provideNavigationPage()
	const auth = useAuthStore()
	const route = useRoute()
	const base = useBaseStore()
	const mobile = useIsMobile()
	const previous = shallowRef<string>()
	let owner = captureClientRequestContext()

	function reset() {
		panelOpen.value = false
		arrival.value = undefined
		previous.value = undefined
		owner = captureClientRequestContext()
	}

	watch([() => auth.authUser, () => auth.info?.id], reset, {flush: 'sync'})
	watch([() => route.name, () => route.fullPath], (_, [name, path]) => {
		panelOpen.value = false
		arrival.value = undefined
		if (!isClientRequestContextCurrent(owner)) return reset()
		if (name === 'tcy-ai' && route.name === name && /[?&]panel=preferences(?:&|$)/u.test(path)) return
		previous.value = typeof name === 'string' && returnable.has(name) && /^\/(?:[^/]|$)/u.test(path)
			? path : undefined
	}, {flush: 'sync'})
	watch(panelOpen, open => {
		if (!open) return
		arrival.value = undefined
		if (!isClientRequestContextCurrent(owner)) {
			previous.value = undefined
			owner = captureClientRequestContext()
		}
		if (mobile.value && base.menuActive) base.setMenuActive(false)
	}, {flush: 'sync'})

	useEventListener(document, 'keydown', event => {
		if (event.defaultPrevented || event.isComposing || event.repeat || !auth.authUser ||
			event.code !== 'KeyJ' || !event.altKey || event.shiftKey || event.ctrlKey || event.metaKey ||
			document.querySelector('dialog[open]:not(.task-detail-view-modal)')) return
		event.preventDefault()
		openNavigation()
	})
	onScopeDispose(reset)
	return {panelOpen, previous}
}
