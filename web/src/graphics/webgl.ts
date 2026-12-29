import { WebGLRenderer } from 'three'

const idleTime = 5000

type Surface = {
	renderer: WebGLRenderer
	attributes: WebGLContextAttributes
	listeners: AbortController
}

type Lease = {
	renderer: WebGLRenderer
	signal: AbortSignal
	release: (discard?: boolean) => void
}

let surface: Surface | undefined
type Interruption = 'handover' | 'context-lost' | 'hidden'
let interrupt: ((reason: Interruption) => void) | undefined
let idle: ReturnType<typeof setTimeout> | undefined

function destroy(current: Surface) {
	if (surface !== current) return
	clearTimeout(idle)
	surface = undefined
	current.listeners.abort()
	const { renderer } = current
	renderer.dispose()
	if (!renderer.getContext().isContextLost()) renderer.forceContextLoss()
}

function create(attributes: WebGLContextAttributes): Surface {
	const canvas = document.createElement('canvas')
	const context = canvas.getContext('webgl2', attributes)
	if (!context) throw new Error('WebGL unavailable')
	let renderer: WebGLRenderer
	try {
		renderer = new WebGLRenderer({ canvas, context, ...attributes })
	} catch (error) {
		context.getExtension('WEBGL_lose_context')?.loseContext()
		throw error
	}
	canvas.setAttribute('aria-hidden', 'true')
	canvas.style.cssText = 'display:block;width:100%;height:100%'
	const listeners = new AbortController()
	const current = { renderer, attributes, listeners }
	const options = { signal: listeners.signal }
	canvas.addEventListener(
		'webglcontextlost',
		(event) => {
			event.preventDefault()
			if (interrupt) interrupt('context-lost')
			else destroy(current)
		},
		options,
	)
	document.addEventListener(
		'visibilitychange',
		() => {
			if (!document.hidden) return
			if (interrupt) interrupt('hidden')
			else destroy(current)
		},
		options,
	)
	return current
}

/** Callers own scene resources and release them synchronously when the lease ends. */
export function borrowWebGL(attributes: WebGLContextAttributes, onInterrupted: () => void): Lease {
	interrupt?.('handover')
	clearTimeout(idle)
	if (
		surface &&
		(surface.renderer.getContext().isContextLost() ||
			surface.attributes.antialias !== attributes.antialias ||
			surface.attributes.preserveDrawingBuffer !== attributes.preserveDrawingBuffer)
	)
		destroy(surface)
	const current = (surface ??= create(attributes))
	const { renderer } = current
	const controller = new AbortController()
	function stop(reason: Interruption) {
		release(reason !== 'handover')
		if (reason !== 'hidden') onInterrupted()
	}
	function release(discard = false) {
		if (interrupt !== stop) return
		interrupt = undefined
		controller.abort()
		renderer.debug.onShaderError = null
		renderer.domElement.remove()
		renderer.domElement.className = ''
		if (discard || document.hidden || renderer.getContext().isContextLost()) {
			destroy(current)
		} else {
			renderer.renderLists.dispose()
			renderer.resetState()
			renderer.setDrawingBufferSize(1, 1, 1)
			idle = setTimeout(() => destroy(current), idleTime)
		}
	}
	interrupt = stop
	return { renderer, signal: controller.signal, release }
}
