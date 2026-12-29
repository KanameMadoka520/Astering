import { installWorker } from './instruments/worker'
import { installSignalAny } from './core/abortSignals'
import { listenForInstallation } from './instruments/installation.svelte'
import { mount } from 'svelte'
import './shell/base.css'
import App from './App.svelte'

// A rejected stylesheet can still have a non-null CSSStyleSheet in
// Chromium and WebKit. Check the applied shell after blocking CSS settles.
if (
	import.meta.env.DEV ||
	getComputedStyle(document.documentElement).getPropertyValue('--astering-shell').trim() === '1'
) {
	installSignalAny()
	listenForInstallation()
	mount(App, { target: document.getElementById('app')! })
	document.getElementById('opening-guide')?.remove()
	installWorker()
}
