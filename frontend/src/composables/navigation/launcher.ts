import {onScopeDispose, ref, shallowRef, watch} from 'vue'
import {useEventListener} from '@vueuse/core'
import {useRoute} from 'vue-router'

import {captureClientRequestContext, isClientRequestContextCurrent} from '@/client/requestContext'
import {useAuthStore} from '@/stores/auth'
import {useBaseStore} from '@/stores/base'
import {useIsMobile} from '@/composables/useIsMobile'
import {readingOwner, stopReading} from '@/composables/voice/readAloud'
import {provideNavigationPage} from './page'
import {provideVoiceTraces} from './useVoiceTraces'

export const panelOpen = ref(false)
export const openOnSettings = ref(false)
export const navigated = ref(0)
export const narration = Symbol('control')
export const condensed = ref(false)
export const expandRequested = ref(0)
export const arrival = shallowRef<{message: string, raw?: string, canReturn: boolean, muted?: boolean}>()
// Set only by the active command's beforeResolve guard. An unrelated push,
// browser back or change of identity always invalidates the session.
export const voiceDestination = shallowRef<{path: string}>()
export function openNavigation() {
	if (panelOpen.value && condensed.value) expandRequested.value++
	condensed.value = false
	panelOpen.value = true
}

// Inspecting preferences must never ask for microphone permission, even for
// people who normally start listening as soon as the command bar opens.
export function openVoiceSettings() {
	openOnSettings.value = true
	openNavigation()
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
	const clearTraces = provideVoiceTraces()
	const auth = useAuthStore()
	const route = useRoute()
	const base = useBaseStore()
	const mobile = useIsMobile()
	const previous = shallowRef<string>()
	let owner = captureClientRequestContext()

	function reset() {
		clearTraces()
		stopReading(narration)
		openOnSettings.value = false
		voiceDestination.value = undefined
		condensed.value = false
		panelOpen.value = false
		arrival.value = undefined
		previous.value = undefined
		owner = captureClientRequestContext()
	}

	watch([() => auth.authUser, () => auth.info?.id], reset, {flush: 'sync'})
	watch([() => route.name, () => route.fullPath], ([, destination], [name, path]) => {
		if (!voiceDestination.value || destination !== voiceDestination.value.path) {
			panelOpen.value = false
			if (readingOwner.value === narration) stopReading(narration)
		}
		arrival.value = undefined
		if (!isClientRequestContextCurrent(owner)) return reset()
		if (name === 'tcy-ai' && route.name === name && /[?&]panel=preferences(?:&|$)/u.test(path)) return
		previous.value = typeof name === 'string' && returnable.has(name) && /^\/(?:[^/]|$)/u.test(path)
			? path : undefined
	}, {flush: 'sync'})
	watch(panelOpen, open => {
		if (!open) {
			openOnSettings.value = false
			condensed.value = false
			return
		}
		stopReading(narration)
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
