import {
	BufferAttribute,
	BufferGeometry,
	DataTexture,
	DoubleSide,
	InterleavedBuffer,
	InterleavedBufferAttribute,
	LinearFilter,
	Mesh,
	OrthographicCamera,
	RedFormat,
	Scene,
	ShaderMaterial,
	Vector2,
	Vector3,
	type WebGLRenderer,
} from 'three'
import { borrowWebGL } from '../graphics/webgl'
import { fragment, vertex } from './ink'
import { contextAttributes, pixels, sleep, slowFrames, wake } from './schedule'
import { stations3d } from './sites'
import type { Detail, Schedule, Site, TerrainGeometry } from './types'

const { min, max, cos, sin, abs, exp } = Math
const clip = (x: number, lo: number, hi: number) => min(hi, max(lo, x))
type Mount = {
	element: HTMLElement
	signal: AbortSignal
	scene: Site
	detail: Detail
	adapt: boolean
	active: number
	overhead: boolean
	onproject: (coords: [number, number][]) => void
	onready: () => void
	onerror: () => void
}

const cache = new WeakMap<WebGLRenderer, { key: string; model: TerrainGeometry }>()

function terrain(scene: Site, detail: Detail, signal: AbortSignal): Promise<TerrainGeometry> {
	signal.throwIfAborted()
	const worker = new Worker(new URL('./terrain.worker.ts', import.meta.url), { type: 'module' })
	return new Promise((resolve, reject) => {
		const finish = () => {
			worker.terminate()
			signal.removeEventListener('abort', cancel)
			clearTimeout(deadline)
		}
		const cancel = () => {
			finish()
			reject(signal.reason)
		}
		const fail = () => {
			finish()
			reject(new Error('Could not generate terrain'))
		}
		const deadline = setTimeout(fail, 12_000)
		signal.addEventListener('abort', cancel, { once: true })
		worker.onerror = (event) => {
			event.preventDefault()
			fail()
		}
		worker.onmessageerror = fail
		worker.onmessage = ({ data }: { data: TerrainGeometry }) => {
			finish()
			resolve(data)
		}
		worker.postMessage({ scene, detail })
	})
}

const tint = {
	coast: [0.98, 0.986, 0.989, 0.65, 0.79, 0.824],
	snow: [0.985, 0.993, 1, 0.741, 0.856, 0.926],
	red: [1, 0.878, 0.742, 0.613, 0.688, 0.646],
}
const initial = 0.804
const azimuth = -0.115

export async function mount(options: Mount): Promise<Schedule> {
	const { element, signal, scene, detail, onerror } = options
	signal.throwIfAborted()
	const attributes = contextAttributes(detail, element.clientWidth, element.clientHeight)
	const lease = borrowWebGL(attributes, onerror)
	signal.addEventListener('abort', () => lease.release(), { signal: lease.signal, once: true })
	try {
		const key = scene + '/' + detail
		const saved = cache.get(lease.renderer)
		const model = saved?.key === key ? saved.model : await terrain(scene, detail, lease.signal)
		lease.signal.throwIfAborted()
		if (lease.renderer.getContext().isContextLost()) throw new Error('Context lost during generation')
		cache.set(lease.renderer, { key, model })
		return show(options, lease, model)
	} catch (error) {
		lease.release(true)
		throw error
	}
}

function show(options: Mount, lease: ReturnType<typeof borrowWebGL>, data: TerrainGeometry): Schedule {
	const { element, scene, detail, onready, onproject, onerror } = options
	const { renderer, signal } = lease
	const reduced = matchMedia('(prefers-reduced-motion: reduce)')
	const { vertices, indices, normals, shadow, extent } = data

	const world = new Scene()
	const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 9)
	const geography = new BufferGeometry()
	const positions = new InterleavedBuffer(vertices, 4)
	geography.setAttribute('position', new InterleavedBufferAttribute(positions, 3, 0))
	geography.setAttribute('ink', new InterleavedBufferAttribute(positions, 1, 3))
	geography.setIndex(new BufferAttribute(indices, 1))
	geography.setAttribute('ridge', new BufferAttribute(normals, 3, true))
	const atlas = new DataTexture(shadow, extent, extent, RedFormat)
	atlas.magFilter = atlas.minFilter = LinearFilter
	atlas.needsUpdate = true
	const size = new Vector2()
	const palette = tint[scene]
	const anchors = stations3d.map(([x, y, z]) => new Vector3(x, y, z))
	const temp = new Vector3()
	const mark = new Vector3()
	const paint = new ShaderMaterial({
		uniforms: {
			hills: { value: atlas },
			anchor: { value: mark },
			size: { value: extent },
			resolution: { value: size },
			tone: { value: new Vector3().fromArray(palette) },
			water: { value: new Vector3().fromArray(palette, 3) },
		},
		vertexShader: vertex,
		fragmentShader: fragment,
		side: DoubleSide,
		transparent: true,
		forceSinglePass: true,
	})
	const model = new Mesh(geography, paint)
	model.frustumCulled = false
	world.add(model)

	let selected = options.active
	let yaw = options.overhead ? 0 : azimuth,
		pitch = options.overhead ? 1.52 : initial,
		offset = 0
	let targetYaw = yaw,
		targetPitch = pitch,
		targetOffset = 0
	let width = 0,
		height = 0,
		ratio = 0,
		scale = 1
	let last = 0,
		frames = 0
	const slow = slowFrames(26, 4)
	let tracking: { pointer: number; x: number; y: number; angle: number; tilt: number } | undefined
	let dropped = false
	const bind = { signal }
	const resize = new ResizeObserver(() => {
		if (width !== element.clientWidth || height !== element.clientHeight) wake(render)
	})
	// Slow frames and the clamp on their time steps must not extend a camera
	// movement indefinitely. Each fresh action replaces the previous target.
	let settleAt = 0
	function move() {
		settleAt = performance.now() + 360
		wake(render)
	}
	const control: Schedule = {
		focus(index) {
			if (selected === index) return
			selected = index
			targetOffset = index < 0 ? 0 : (index - 1) * 0.067
			move()
		},
		top(overhead) {
			targetPitch = overhead ? 1.52 : initial
			targetYaw = overhead ? 0 : azimuth
			move()
		},
		reset() {
			targetOffset = 0
			targetYaw = azimuth
			targetPitch = initial
			move()
		},
		dispose() {
			lease.release()
		},
	}
	signal.addEventListener(
		'abort',
		() => {
			resize.disconnect()
			sleep(render)
			world.remove(model)
			paint.dispose()
			geography.dispose()
			atlas.dispose()
		},
		{ once: true },
	)
	function failure() {
		if (signal.aborted) return
		lease.release(true)
		onerror()
	}
	function paintFrame(now: number) {
		const w = element.clientWidth,
			h = element.clientHeight
		if (!w || !h) return
		const gap = last ? now - last : 16.67
		if (options.adapt && scale > 0.65 && slow(gap)) scale *= 0.78
		const dpr = pixels(detail, w, h, devicePixelRatio) * scale
		if (w !== width || h !== height || dpr !== ratio) {
			width = w
			height = h
			ratio = dpr
			renderer.setDrawingBufferSize(w, h, dpr)
			renderer.getDrawingBufferSize(size)
		}
		const immediate = tracking || reduced.matches || performance.now() >= settleAt
		const amount = 1 - exp(-clip(gap, 8, 96) * 0.024)
		const mix = (from: number, to: number) =>
			immediate || abs(from - to) < 0.001 ? to : from + (to - from) * amount
		yaw = mix(yaw, targetYaw)
		pitch = mix(pitch, targetPitch)
		offset = mix(offset, targetOffset)
		// Fit the projected skyline below the two top labels even as the camera tilts.
		const pad = min(h * 0.31, w < 570 ? 61 : 70)
		let radius = max(0.506, (h / w) * 1.04)
		for (const point of anchors) {
			const rise =
				(point.y - 0.126) * cos(pitch) -
				((point.x - offset) * sin(yaw) + (point.z + 0.07) * cos(yaw)) * sin(pitch)
			radius = max(radius, rise / (1 - (2 * pad) / h))
		}
		camera.left = (-radius * w) / h
		camera.right = -camera.left
		camera.top = radius
		camera.bottom = -radius
		camera.position.set(
			offset + 3 * sin(yaw) * cos(pitch),
			0.126 + 3 * sin(pitch),
			-0.07 + 3 * cos(yaw) * cos(pitch),
		)
		camera.lookAt(offset, 0.126, -0.07)
		camera.updateProjectionMatrix()
		camera.updateMatrixWorld()
		mark.copy(anchors[selected] ?? anchors[0])
		if (selected < 0) mark.x = -5
		renderer.render(world, camera)
		if (dropped) throw new Error('Shader compilation failed')
		onproject(
			anchors.map((point) => {
				temp.copy(point).project(camera)
				return [w * (0.5 + 0.5 * temp.x), h * (0.5 - 0.5 * temp.y)]
			}),
		)
		if (!frames++) onready()
		const moving = yaw !== targetYaw || pitch !== targetPitch || offset !== targetOffset
		last = moving || tracking ? now : 0
		if (moving) wake(render)
	}
	function render(now: number) {
		if (signal.aborted || document.hidden) return
		try {
			paintFrame(now)
		} catch {
			failure()
		}
	}
	renderer.debug.onShaderError = () => {
		dropped = true
	}
	element.addEventListener(
		'pointerdown',
		(event) => {
			if (tracking || event.button !== 0 || !event.isPrimary) return
			tracking = { pointer: event.pointerId, x: event.clientX, y: event.clientY, angle: yaw, tilt: pitch }
			element.setPointerCapture(event.pointerId)
		},
		bind,
	)
	element.addEventListener(
		'pointermove',
		(event) => {
			if (!tracking || tracking.pointer !== event.pointerId) return
			targetYaw = clip(tracking.angle - ((event.clientX - tracking.x) / width) * 2.7, -0.81, 0.81)
			targetPitch = clip(tracking.tilt - (event.clientY - tracking.y) / height, 0.48, 1.52)
			settleAt = 0
			wake(render)
		},
		bind,
	)
	const lift = (event: PointerEvent) => {
		if (tracking?.pointer === event.pointerId) {
			tracking = undefined
			last = 0
		}
	}
	for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const)
		element.addEventListener(type, lift, bind)
	element.append(renderer.domElement)
	resize.observe(element)
	wake(render)
	return control
}
