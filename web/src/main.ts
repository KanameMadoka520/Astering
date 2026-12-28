import { installWorker } from './instruments/worker'
import { listenForInstallation } from './instruments/installation.svelte'
import { mount } from 'svelte'
import './shell/base.css'
import App from './App.svelte'

listenForInstallation()
mount(App, { target: document.getElementById('app')! })
document.getElementById('opening-guide')?.remove()
installWorker()
