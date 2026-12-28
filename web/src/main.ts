import { installWorker } from './instruments/worker'
import { mount } from 'svelte'
import './shell/base.css'
import App from './App.svelte'

mount(App, { target: document.getElementById('app')! })
document.getElementById('opening-guide')?.remove()
installWorker()
