import {
	BoxGeometry,
	type BufferGeometry,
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
} from 'three'
import { borrowWebGL } from '../graphics/webgl'
import { contextAttributes, pixels, wake, sleep, slowFrames } from '../terrain/schedule'
import type { Detail } from '../terrain/types'
import { skyChart } from './skyChart'

export type Orrery = {
	select: (kind: number) => void
	rotate: (dx: number, dy: number) => void
	zoom: (scale: number) => void
	reset: () => void
	spread: (open: boolean) => void
	pick: (x: number, y: number) => void
	dispose: () => void
}
type Instrument = {
	host: HTMLElement
	level: Detail
	tint: string
	activate: (layer: number) => void
	fail: () => void
	shown: (visible: boolean) => void
	leaders: SVGSVGElement
	to: { ax: number; ay: number; z: number; open: number }
}

export function instrument(options: Instrument): Orrery {
	const { host, level, fail } = options
	const lease = borrowWebGL(contextAttributes(level, host.clientWidth, host.clientHeight), fail)
	try {
		return show(lease, options)
	} catch (error) {
		lease.release(true)
		throw error
	}
}

function show(lease: ReturnType<typeof borrowWebGL>, options: Instrument): Orrery {
	const { host, level, tint, activate, fail, shown, leaders, to } = options
	const { renderer, signal } = lease
	let failed = false
	renderer.debug.onShaderError = () => {
		failed = true
	}
	const reduced = matchMedia('(prefers-reduced-motion: reduce)')
	const world = new Scene()
	const camera = new OrthographicCamera(-4, 4, 4, -4, 0.1, 80)
	camera.position.z = 20
	const body = new Group()
	world.add(body, new HemisphereLight('#d5e8ff', '#647182', 1.24))
	const sun = new DirectionalLight('#fff0cb', 3.1),
		edge = new DirectionalLight('#99dfff', 3.4)
	sun.position.set(-4, 7, 4)
	edge.position.set(6, 2, -3)
	world.add(sun, edge)
	const alloy = (value: string, roughness = 0.38, metalness = 0.28) =>
		new MeshStandardMaterial({ color: value, roughness, metalness })
	const ceramic = alloy('#f2efd9'),
		graphite = alloy('#283848', 0.35),
		brass = alloy('#f0b660', 0.3, 0.27),
		accent = alloy(tint, 0.28, 0.05)
	accent.emissive = new Color(tint).multiplyScalar(0.52)
	const eco = level === 'eco'
	const segments = eco ? 64 : level === 'standard' ? 100 : 148
	const stock = new CylinderGeometry(1, 1, 1, segments)
	const cube = new BoxGeometry(1, 1, 1)
	const bead = new SphereGeometry(1, eco ? 16 : 24, eco ? 10 : 16)
	function cylinder(parent: Group, r: number, h: number, y: number, material: MeshStandardMaterial) {
		const piece = new Mesh(stock, material)
		piece.scale.set(r, h, r)
		piece.position.y = y
		parent.add(piece)
		return piece
	}
	function ring(parent: Group, r: number, t: number, material: MeshStandardMaterial) {
		const piece = new Mesh(new TorusGeometry(r, t, eco ? 6 : 10, segments), material)
		piece.rotation.x = Math.PI / 2
		parent.add(piece)
		return piece
	}
	// Reuse a single draw for the major and minor divisions of each scale.
	function scale(
		parent: Group,
		r: number,
		y: number,
		n: number,
		material: MeshStandardMaterial,
		gear = false,
	) {
		const ticks = new InstancedMesh(cube, material, n)
		const matrix = new Matrix4(),
			delta = new Matrix4()
		for (let i = 0; i < n; i++) {
			const angle = (i * Math.PI * 2) / n
			const length = gear ? 0.12 : i % 6 === 0 ? 0.145 : 0.062
			matrix
				.makeRotationY(angle)
				.multiply(delta.makeTranslation(0, y, r - length / 2))
				.multiply(delta.makeScale(gear ? 0.08 : i % 6 === 0 ? 0.035 : 0.017, gear ? 0.085 : 0.018, length))
			ticks.setMatrixAt(i, matrix)
		}
		parent.add(ticks)
	}
	const foot = new Group(),
		core = new Group()
	body.add(foot, core)
	cylinder(foot, 1.4, 0.14, -1.78, graphite)
	cylinder(foot, 1.45, 0.06, -1.68, brass)
	cylinder(foot, 1.46, 0.1, -1.605, graphite)
	cylinder(foot, 1.1, 0.08, -1.52, brass)
	cylinder(foot, 0.99, 0.11, -1.495, graphite)
	cylinder(foot, 0.56, 0.14, -1.39, brass)
	cylinder(foot, 0.39, 0.18, -1.25, graphite)
	scale(foot, 1.44, -1.548, 120, ceramic)
	scale(foot, 1.195, -1.525, 60, brass, true)
	const bolts = new InstancedMesh(stock, ceramic, 6)
	const pin = new Matrix4()
	for (let i = 0; i < 6; i++) {
		const angle = (i * Math.PI) / 3
		bolts.setMatrixAt(
			i,
			pin.makeScale(0.055, 0.078, 0.055).setPosition(0.84 * Math.cos(angle), -1.42, 0.84 * Math.sin(angle)),
		)
	}
	foot.add(bolts)
	const arm = cylinder(body, 0.052, 3.58, 0, brass)
	cylinder(body, 0.137, 0.45, -1.06, brass)
	const finial = cylinder(body, 0.124, 0.2, 1.73, graphite)
	const top = new Mesh(bead, brass)
	top.scale.setScalar(0.105)
	top.position.y = 1.88
	body.add(top)
	// The programmatic globe material never requests a file or a personal photo.
	const map = skyChart(eco)
	const enamel = alloy(map ? '#ffffff' : '#184a60', 0.25, 0.04)
	if (map) enamel.map = map
	const globe = new Mesh(new SphereGeometry(0.86, eco ? 40 : 72, eco ? 20 : 36), enamel)
	core.add(globe)
	const zero = ring(core, 0.998, 0.054, brass)
	zero.rotation.set(0, -0.75, 0)
	const meridian = ring(core, 1.023, 0.019, ceramic)
	meridian.rotation.set(0, -0.75, 0)
	ring(core, 0.89, 0.026, brass)
	const dial = ring(core, 1.148, 0.032, ceramic)
	dial.rotation.set(0.63, 0.76, 0.12)
	const settings = [
		[0.21, 0.18, 27, '#f2dfbe'],
		[-0.08, 0.4, 176, '#ed9566'],
		[0.24, -0.14, 238, '#93cbe1'],
		[-0.05, -0.25, 50, '#f2c882'],
		[0.26, 0.04, 330, '#dcdbe6'],
	] as const
	const layers = settings.map(([pitch, roll, azimuth, base], i) => {
		const g = new Group(),
			r = 1.38 + i * 0.36
		g.rotation.set(pitch, 0, roll)
		const color = alloy(base, 0.33, 0.15)
		const track = ring(g, r, i === 4 ? 0.048 : 0.022, color)
		if (i === 4) {
			ring(g, r - 0.09, 0.017, brass)
			scale(g, r, 0.044, 180, brass)
		}
		const angle = (azimuth * Math.PI) / 180
		const x = r * Math.cos(angle),
			z = r * Math.sin(angle)
		const marker = new Mesh(bead, color)
		marker.position.set(x, 0.13, z)
		g.add(marker)
		const collar = cylinder(g, 0.196, 0.06, 0, graphite)
		collar.position.set(x, 0, z)
		const setting = cylinder(g, 0.176, 0.045, 0.047, brass)
		setting.position.set(x, 0.047, z)
		const rail = cylinder(g, 0.021, r, 0, brass)
		rail.position.set(x / 2, 0, z / 2)
		rail.rotation.order = 'YXZ'
		rail.rotation.y = Math.PI / 2 - angle
		rail.rotation.x = Math.PI / 2
		body.add(g)
		return { g, color, marker, track, base }
	})
	// The panel owns the target pose so leaving the viewport can free the GL
	// context without discarding the user's rotation, zoom or exploded view.
	const at = { ...to }
	let selected = -1,
		ready = false,
		w = 0,
		h = 0
	// Project the real anchors only as part of the render pass. At narrow widths
	// the equivalent indexed buttons remain available below the mechanism.
	const marks = Array.from(leaders.querySelectorAll('g'), (group) => ({
		group,
		line: group.querySelector('path'),
		x: 0,
		y: 0,
		label: { x: 0, y: 0 },
		active: false,
		visible: false,
	}))
	const position = new Vector3(),
		center = new Vector3()
	function annotate() {
		const wide = w >= 560 && h >= 270
		globe.getWorldPosition(center).project(camera)
		const radius = (0.86 * body.scale.x * h) / (camera.top - camera.bottom)
		leaders.style.display = wide ? 'block' : 'none'
		layers.forEach(({ marker }, i) => {
			marker.getWorldPosition(position).project(camera)
			const m = marks[i]
			m.x = w * (position.x + 1) * 0.5
			m.y = h * (1 - position.y) * 0.5
			// Do not label or capture a satellite behind the globe.
			const distance = Math.hypot(((position.x - center.x) * w) / 2, ((position.y - center.y) * h) / 2)
			m.visible = position.z <= center.z || distance >= radius
			m.active = wide && m.visible && m.x >= 78 && m.x <= w - 78 && m.y >= 14 && m.y <= h - 14
			if (wide && !m.active) m.group.setAttribute('opacity', '0')
		})
		if (!wide) return
		for (const left of [true, false]) {
			const side = marks.filter((m) => m.active && m.x < w / 2 === left).sort((a, b) => a.y - b.y)
			side.forEach((m, rank) => {
				const px = left ? 50 : w - 50,
					py = 56 + ((rank + 0.5) * (h - 120)) / side.length
				m.label.x = px
				m.label.y = py
				m.group.setAttribute('transform', 'translate(' + px + ' ' + py + ')')
				m.group.setAttribute('opacity', m === marks[selected] ? '1' : '.84')
				const dx = m.x - px
				m.line?.setAttribute('d', 'M' + (left ? 16 : -16) + ' 0H' + dx * 0.52 + 'L' + dx + ' ' + (m.y - py))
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
		if (signal.aborted || document.hidden || w <= 0 || h <= 0) return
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
		body.rotation.set(at.ax, at.ay, -0.22)
		body.scale.setScalar(at.z * (1 - 0.275 * at.open))
		body.position.y = -0.12 * at.open
		arm.scale.y = 3.58 + at.open * 1.05
		arm.position.y = -at.open * 0.24
		finial.position.y = 1.73 + at.open * 0.3
		top.position.y = 1.88 + at.open * 0.3
		foot.position.y = -at.open * 0.95
		layers.forEach(({ g }, i) => {
			g.position.y = (i - 2) * 0.85 * at.open
		})
		try {
			renderer.render(world, camera)
			if (failed) throw new Error('Shader compilation failed')
			annotate()
		} catch {
			lease.release(true)
			fail()
			return
		}
		if (!ready) {
			renderer.domElement.classList.add('ready')
			shown(true)
			ready = true
		}
		if (again) wake(animate)
		else last = 0
	}
	function invalidate() {
		if (!signal.aborted && !document.hidden) wake(animate)
	}
	function fit(redraw = true) {
		w = host.clientWidth
		h = host.clientHeight
		if (!w || !h) return
		const span = Math.max(2.61, (3.19 * h) / (w >= 560 && h >= 270 ? w - 104 : w))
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
		if (w !== host.clientWidth || h !== host.clientHeight) fit()
	})
	signal.addEventListener(
		'abort',
		() => {
			sleep(animate)
			size.disconnect()
			const geometries = new Set<BufferGeometry>()
			const materials = new Set([
				ceramic,
				graphite,
				accent,
				brass,
				enamel,
				...layers.map(({ color }) => color),
			])
			world.traverse((node) => {
				if (node instanceof Mesh) geometries.add(node.geometry)
				if (node instanceof InstancedMesh) node.dispose()
			})
			geometries.forEach((g) => g.dispose())
			map?.dispose()
			materials.forEach((m) => m.dispose())
		},
		{ once: true },
	)
	function select(kind: number) {
		selected = kind
		layers.forEach(({ color, marker, track, base }, i) => {
			const hot = selected === i
			color.color.set(hot ? tint : selected < 0 ? base : '#899daa')
			color.emissive.set(hot ? tint : '#000').multiplyScalar(0.5)
			marker.scale.setScalar(hot ? 0.216 : 0.146)
			track.material = hot ? accent : color
		})
		invalidate()
	}
	select(-1)
	host.append(renderer.domElement)
	size.observe(host)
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
			// The SVG is a visual overlay. Test the projected labels before the
			// thin tracks and give the nearest small satellite a usable radius.
			const label = marks.findIndex(
				(m) => m.active && Math.abs(m.label.x - x) < 22 && Math.abs(m.label.y - y) < 20,
			)
			if (label >= 0) return activate(label)
			let nearest = -1
			let range = w < 560 ? 16 : 13
			marks.forEach((m, i) => {
				const d = Math.hypot(m.x - x, m.y - y)
				if (m.visible && d < range) {
					nearest = i
					range = d
				}
			})
			if (nearest >= 0) return activate(nearest)
			const ray = new Raycaster()
			ray.setFromCamera(new Vector2((2 * x) / w - 1, 1 - (2 * y) / h), camera)
			const hit = ray.intersectObjects(
				[globe, ...layers.flatMap(({ marker, track }) => [marker, track])],
				false,
			)[0]
			if (hit && hit.object !== globe)
				activate(layers.findIndex(({ marker, track }) => hit.object === marker || hit.object === track))
		},
		dispose() {
			lease.release()
		},
	}
}
