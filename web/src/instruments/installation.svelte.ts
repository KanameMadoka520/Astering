import { isNativeAndroid } from '../native/bridge'
import { readPreference, writePreference } from '../shell/prefs'

type InstallPrompt = Event & {
	prompt: () => Promise<unknown>
	userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

function alreadyHidden() {
	try {
		if (localStorage.getItem('hideAddToHomeScreenMessage') === 'true') return true
	} catch {
		/* Optional preference. */
	}
	return readPreference('home-install', ['visible', 'hidden'], 'visible') === 'hidden'
}

// Listen before authentication. The browser prompt is one-shot and stays
// in this document's memory. It never contains an Astering account or token.
export const installation = $state({
	available: false,
	event: undefined as InstallPrompt | undefined,
	busy: false,
	hidden: false,
})
export function listenForInstallation() {
	if (window !== window.top || !window.isSecureContext || isNativeAndroid()) return
	const standalone = window.matchMedia('(display-mode: standalone)')
	const sync = () => {
		installation.available =
			!standalone.matches && !(navigator as Navigator & { standalone?: boolean }).standalone
	}
	sync()
	installation.hidden = alreadyHidden()
	standalone.addEventListener('change', sync)
	window.addEventListener('beforeinstallprompt', (e) => {
		const prompt = e as InstallPrompt
		if (!installation.available || typeof prompt.prompt !== 'function') return
		e.preventDefault()
		installation.event = prompt
	})
	window.addEventListener('appinstalled', () => {
		installation.available = false
		installation.event = undefined
	})
}
export function hideInstallation() {
	installation.hidden = true
	writePreference('home-install', 'hidden')
}

export async function requestInstallation() {
	const event = installation.event
	if (!event || !installation.available || installation.busy) return false
	installation.event = undefined
	installation.busy = true
	try {
		await event.prompt()
		const choice = await event.userChoice
		if (choice?.outcome === 'accepted') installation.available = false
		if (choice?.outcome === 'dismissed') hideInstallation()
		return !!choice
	} catch {
		return false
	} finally {
		installation.busy = false
	}
}
