import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

class Canvas extends EventTarget {
	style = { cssText: '' }
	className = ''
	lost = false
	setAttribute = vi.fn()
	remove = vi.fn()
	getContext = () => ({ isContextLost: () => this.lost })
}

vi.mock('three', () => ({
	WebGLRenderer: class {
		domElement: Canvas
		renderLists = { dispose: vi.fn() }
		debug = { onShaderError: null }
		resetState = vi.fn()
		setDrawingBufferSize = vi.fn()
		dispose = vi.fn()
		constructor({ canvas }: { canvas: Canvas }) {
			this.domElement = canvas
		}
		getContext() {
			return this.domElement.getContext()
		}
		forceContextLoss() {
			this.domElement.lost = true
		}
	},
}))

let page: EventTarget & { hidden: boolean }
const standard = { antialias: true, preserveDrawingBuffer: false }
beforeEach(() => {
	vi.useFakeTimers()
	vi.resetModules()
	page = Object.assign(new EventTarget(), { hidden: false, createElement: () => new Canvas() })
	vi.stubGlobal('document', page)
})
afterEach(() => {
	vi.runOnlyPendingTimers()
	vi.unstubAllGlobals()
	vi.useRealTimers()
})

describe('shared WebGL surface', () => {
	it('ends the first lease before handing over the same renderer and inert canvas', async () => {
		const { borrowWebGL } = await import('./webgl')
		const abandoned = vi.fn()
		const terrain = borrowWebGL(standard, abandoned)
		const worker = vi.fn()
		terrain.signal.addEventListener('abort', worker)
		terrain.renderer.domElement.className = 'old'
		const atlas = borrowWebGL(standard, vi.fn())
		expect(worker).toHaveBeenCalledOnce()
		expect(abandoned).toHaveBeenCalledOnce()
		expect(atlas.renderer).toBe(terrain.renderer)
		expect(atlas.renderer.domElement.className).toBe('')
		expect(atlas.renderer.renderLists.dispose).toHaveBeenCalledOnce()
		expect(atlas.renderer.resetState).toHaveBeenCalledOnce()
		expect(atlas.renderer.setDrawingBufferSize).toHaveBeenCalledWith(1, 1, 1)
		terrain.release(true)
		expect(atlas.signal.aborted).toBe(false)
		expect(atlas.renderer.getContext().isContextLost()).toBe(false)
		atlas.release()
		vi.advanceTimersByTime(4999)
		expect(atlas.renderer.getContext().isContextLost()).toBe(false)
		vi.advanceTimersByTime(1)
		expect(atlas.renderer.getContext().isContextLost()).toBe(true)
	})

	it('releases scene ownership on context loss and accepts a fresh context', async () => {
		const { borrowWebGL } = await import('./webgl')
		const failed = vi.fn()
		const atlas = borrowWebGL(standard, failed)
		const scene = vi.fn()
		atlas.signal.addEventListener('abort', scene)
		const lost = new Event('webglcontextlost', { cancelable: true })
		atlas.renderer.domElement.dispatchEvent(lost)
		expect(lost.defaultPrevented).toBe(true)
		expect(scene).toHaveBeenCalledOnce()
		expect(failed).toHaveBeenCalledOnce()
		expect(atlas.renderer.dispose).toHaveBeenCalledOnce()
		const reopened = borrowWebGL(standard, vi.fn())
		expect(reopened.renderer).not.toBe(atlas.renderer)
		reopened.release()
	})

	it('discards an incompatible idle profile and ends the active lease when hidden', async () => {
		const { borrowWebGL } = await import('./webgl')
		const terrain = borrowWebGL(standard, vi.fn())
		terrain.release()
		const failed = vi.fn()
		const atlas = borrowWebGL({ antialias: false, preserveDrawingBuffer: true }, failed)
		expect(terrain.renderer.getContext().isContextLost()).toBe(true)
		expect(atlas.renderer).not.toBe(terrain.renderer)
		page.hidden = true
		page.dispatchEvent(new Event('visibilitychange'))
		expect(atlas.signal.aborted).toBe(true)
		expect(failed).not.toHaveBeenCalled()
		expect(atlas.renderer.getContext().isContextLost()).toBe(true)
		expect(vi.getTimerCount()).toBe(0)
	})
})
