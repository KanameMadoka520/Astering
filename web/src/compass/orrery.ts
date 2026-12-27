import {
	BoxGeometry,
	Color,
	CylinderGeometry,
	DirectionalLight,
	Group,
	HemisphereLight,
	InstancedMesh,
	Matrix4,
	Mesh,
	MeshStandardMaterial,
	OrthographicCamera,
	Raycaster,
	Scene,
	SphereGeometry,
	TorusGeometry,
	Vector2,
	Vector3,
	WebGLRenderer,
} from 'three'
import { pixels, wake, sleep, slowFrames } from '../terrain/schedule'
import type { Detail } from '../terrain/types'

export type Orrery = {
	select: (kind: number) => void
	rotate: (dx: number, dy: number) => void
	zoom: (scale: number) => void
	reset: () => void
	spread: (open: boolean) => void
	pick: (x: number, y: number) => void
	dispose: () => void
}
export function instrument(
	canvas: HTMLCanvasElement,
	level: Detail,
	tint: string,
	activate: (layer: number) => void,
	fail: () => void,
	shown: (visible: boolean) => void,
	leaders: SVGSVGElement,
	to: { ax: number; ay: number; z: number; open: number },
): Orrery | undefined {
	const context = canvas.getContext('webgl2', {
		alpha: true,
		antialias: level !== 'eco',
		powerPreference: 'low-power',
	})
	if (!context) return
	let renderer: WebGLRenderer
	try {
		renderer = new WebGLRenderer({ canvas, context, alpha: true, antialias: level !== 'eco' })
	} catch (error) {
		context.getExtension('WEBGL_lose_context')?.loseContext()
		throw error
	}
	renderer.debug.onShaderError = fail
	const reduced = matchMedia('(prefers-reduced-motion: reduce)')
	const world = new Scene()
	const camera = new OrthographicCamera(-4, 4, 4, -4, 0.1, 80)
	camera.position.z = 20
	const body = new Group()
	world.add(body, new HemisphereLight('#f0fbff', '#cad7ed', 1.85))
	const sun = new DirectionalLight('#fffef6', 3.3),
		edge = new DirectionalLight('#8ed5ff', 2.2)
	sun.position.set(1, 6, 6)
	edge.position.set(-5, -1, -5)
	world.add(sun, edge)
	const alloy = (value: string, roughness = 0.45, metalness = 0.32) =>
		new MeshStandardMaterial({ color: value, roughness, metalness })
	const ceramic = alloy('#f5f4ed'),
		graphite = alloy('#263540'),
		brass = alloy('#daae5b'),
		accent = alloy(tint, 0.28, 0.05)
	accent.emissive = new Color(tint).multiplyScalar(0.34)
	const segments = level === 'eco' ? 64 : level === 'standard' ? 100 : 160
	function cylinder(parent: Group, r: number, h: number, y: number, material: MeshStandardMaterial) {
		const piece = new Mesh(new CylinderGeometry(r, r, h, segments), material)
		piece.position.y = y
		parent.add(piece)
		return piece
	}
	function ring(parent: Group, r: number, t: number, material: MeshStandardMaterial) {
		const piece = new Mesh(new TorusGeometry(r, t, level === 'eco' ? 6 : 12, segments), material)
		piece.rotation.x = Math.PI / 2
		parent.add(piece)
		return piece
	}
	function scale(parent: Group, r: number, y: number, n: number, material: MeshStandardMaterial) {
		const ticks = new InstancedMesh(new BoxGeometry(1, 1, 1), material, n)
		const matrix = new Matrix4()
		for (let i = 0; i < n; i++) {
			const angle = (i * Math.PI * 2) / n
			const length = i % 6 === 0 ? 0.124 : 0.058
			matrix
				.makeRotationY(angle)
				.multiply(new Matrix4().makeTranslation(0, y, r - length / 2))
				.multiply(new Matrix4().makeScale(i % 6 === 0 ? 0.03 : 0.016, 0.018, length))
			ticks.setMatrixAt(i, matrix)
		}
		parent.add(ticks)
	}
	const foot = new Group(),
		core = new Group()
	body.add(foot, core)
	cylinder(foot, 1.43, 0.16, -1.62, graphite)
	cylinder(foot, 1.5, 0.09, -1.48, ceramic)
	cylinder(foot, 1.26, 0.12, -1.41, brass)
	cylinder(foot, 1.15, 0.12, -1.32, graphite)
	cylinder(foot, 0.65, 0.26, -1.16, ceramic)
	scale(foot, 1.48, -1.424, 120, graphite)
	cylinder(body, 0.066, 4.2, 0, brass)
	cylinder(body, 0.16, 0.55, -0.84, graphite)
	cylinder(body, 0.125, 0.23, 1.78, brass)
	const globe = new Mesh(new SphereGeometry(0.69, segments, segments / 2), ceramic)
	core.add(globe)
	for (let i = -3; i <= 3; i++) {
		const y = i * 0.175
		ring(
			core,
			Math.sqrt(0.69 * 0.69 - y * y),
			i === 0 ? 0.014 : 0.006,
			i === 0 ? graphite : brass,
		).position.y = y
	}
	for (let i = 0; i < 5; i++) {
		const line = ring(core, 0.695, 0.006, graphite)
		line.rotation.set(0, (i * Math.PI) / 5, 0)
	}
	const zero = ring(core, 0.94, 0.062, brass)
	zero.rotation.set(0, 0.1, 0)
	ring(core, 0.82, 0.024, graphite)
	const dial = ring(core, 1.09, 0.035, ceramic)
	dial.rotation.set(0.45, 0.5, 0.5)
	const layers = Array.from({ length: 5 }, (_, i) => {
		const g = new Group(),
			r = 1.36 + i * 0.343
		g.rotation.set((i - 2) * 0.21, i * 0.7, 0.21 * Math.cos(i))
		const color = alloy('#c5d5dc')
		const track = ring(g, r, i === 4 ? 0.047 : 0.024, color)
		ring(g, r - 0.083, 0.007, brass)
		if (i === 4) scale(g, r, 0.036, 240, ceramic)
		const angle = i * Math.PI * 0.8 + 0.6
		const x = r * Math.cos(angle),
			z = r * Math.sin(angle)
		const marker = new Mesh(new SphereGeometry(i * 0.012 + 0.115, 28, 18), color)
		marker.position.set(x, 0, z)
		g.add(marker)
		const collar = cylinder(g, 0.185, 0.054, 0, graphite)
		collar.position.set(x, 0, z)
		const rail = cylinder(g, 0.018, r, 0, brass)
		rail.position.set(x / 2, 0, z / 2)
		rail.rotation.order = 'YXZ'
		rail.rotation.y = Math.PI / 2 - angle
		rail.rotation.x = Math.PI / 2
		body.add(g)
		return { g, color, marker, track }
	})
	// The panel owns the target pose so leaving the viewport can free the GL
	// context without discarding the user's rotation, zoom or exploded view.
	const at = { ...to }
	let selected = -1,
		live = true,
		ready = false,
		w = 0,
		h = 0
	// Project the real anchors only as part of the render pass. At narrow widths
	// the equivalent indexed buttons remain available below the mechanism.
	const marks = Array.from(leaders.querySelectorAll('g'))
	const position = new Vector3()
	function annotate() {
		if (w < 560) {
			leaders.style.display = 'none'
			return
		}
		leaders.style.display = 'block'
		const anchors = layers.map(({ marker }, i) => {
			marker.getWorldPosition(position).project(camera)
			return { i, x: w * (position.x + 1) * 0.5, y: h * (1 - position.y) * 0.5 }
		})
		for (const left of [true, false]) {
			const group = anchors.filter(({ x }) => x < w / 2 === left).sort((a, b) => a.y - b.y)
			group.forEach(({ i, x, y }, rank) => {
				const g = marks[i]
				if (!g) return
				const px = left ? 50 : w - 50,
					py = 56 + ((rank + 0.5) * (h - 120)) / group.length
				g.setAttribute('transform', 'translate(' + px + ' ' + py + ')')
				g.setAttribute(
					'opacity',
					x < 22 || x > w - 22 || y < 8 || y > h - 8 ? '0' : i === selected ? '1' : '.76',
				)
				const dx = x - px
				g.querySelector('path')?.setAttribute(
					'd',
					'M' + (left ? 14 : -14) + ' 0H' + dx * 0.52 + 'L' + dx + ' ' + (y - py),
				)
			})
		}
	}
	let last = 0,
		economy = false
	const slow = slowFrames(55, 3)
	let settleAt = 0
	function move() {
		settleAt = performance.now() + 440
		invalidate()
	}
	function animate(now: number) {
		if (!live || document.hidden || w <= 0 || h <= 0) return
		// Match movement duration across refresh rates. A slow GPU can settle in two
		// or three frames instead of accumulating a backlog of interpolation steps.
		const dt = last ? Math.max(4, now - last) : 16.67
		last = now
		const damping = 1 - Math.exp(-Math.min(dt, 120) / 69)
		if (!economy && slow(dt)) {
			economy = true
			fit(false)
		}
		let again = false
		const immediate = reduced.matches || performance.now() >= settleAt
		for (const key of ['ax', 'ay', 'z', 'open'] as const) {
			const diff = to[key] - at[key]
			if (immediate || Math.abs(diff) < 0.001) at[key] = to[key]
			else {
				at[key] += diff * damping
				again = true
			}
		}
		body.rotation.order = 'XYZ'
		body.rotation.set(at.ax, at.ay, 0)
		body.scale.setScalar(at.z * (1 - 0.275 * at.open))
		body.position.y = -0.22 * at.open
		foot.position.y = -at.open * 0.88
		layers.forEach(({ g }, i) => {
			g.position.y = (i - 2) * 0.94 * at.open
		})
		try {
			renderer.render(world, camera)
			annotate()
		} catch {
			fail()
			return
		}
		if (!ready) {
			shown(true)
			ready = true
		}
		if (again) wake(animate)
		else last = 0
	}
	function invalidate() {
		if (live && !document.hidden) wake(animate)
	}
	function fit(redraw = true) {
		w = canvas.clientWidth
		h = canvas.clientHeight
		if (!w || !h) return
		const span = Math.max(2.78, (3.2 * h) / w)
		camera.top = span
		camera.bottom = -span
		camera.left = (-span * w) / h
		camera.right = (span * w) / h
		camera.updateProjectionMatrix()
		renderer.setDrawingBufferSize(
			w,
			h,
			pixels(economy ? 'eco' : level, w, h, devicePixelRatio) * (economy ? 0.8 : 1),
		)
		if (redraw) invalidate()
	}
	const size = new ResizeObserver(() => {
		if (w !== canvas.clientWidth || h !== canvas.clientHeight) fit()
	})
	size.observe(canvas)
	canvas.addEventListener('webglcontextlost', fail)
	function select(kind: number) {
		selected = kind
		layers.forEach(({ color, marker, track }, i) => {
			const hot = selected === i
			color.color.set(hot ? tint : selected < 0 ? '#eff4ee' : '#839899')
			color.emissive.set(hot ? tint : '#000').multiplyScalar(0.5)
			marker.scale.setScalar(hot ? 1.55 : 1)
			track.material = hot ? accent : color
		})
		invalidate()
	}
	select(-1)
	fit()
	return {
		select,
		rotate(dx, dy) {
			to.ax = Math.max(-1.5, Math.min(1.5, to.ax + dy * 0.01))
			to.ay += dx * 0.013
			move()
		},
		zoom(scale) {
			to.z = Math.max(0.63, Math.min(1.45, to.z * scale))
			move()
		},
		spread(open) {
			to.open = open ? 1 : 0
			move()
		},
		reset() {
			Object.assign(to, { ax: 0.46, ay: 0.54, z: 1, open: 0 })
			move()
		},
		pick(x, y) {
			const ray = new Raycaster()
			ray.setFromCamera(new Vector2((2 * x) / w - 1, 1 - (2 * y) / h), camera)
			const hit = ray.intersectObjects(
				layers.flatMap(({ marker, track }) => [marker, track]),
				false,
			)[0]
			if (hit)
				activate(layers.findIndex(({ marker, track }) => hit.object === marker || hit.object === track))
		},
		dispose() {
			if (!live) return
			live = false
			sleep(animate)
			size.disconnect()
			canvas.removeEventListener('webglcontextlost', fail)
			const materials = new Set([ceramic, graphite, accent, brass, ...layers.map(({ color }) => color)])
			world.traverse((node) => {
				if (node instanceof Mesh) node.geometry.dispose()
				if (node instanceof InstancedMesh) node.dispose()
			})
			materials.forEach((m) => m.dispose())
			renderer.debug.onShaderError = null
			renderer.dispose()
			if (!renderer.getContext().isContextLost()) renderer.forceContextLoss()
		},
	}
}
