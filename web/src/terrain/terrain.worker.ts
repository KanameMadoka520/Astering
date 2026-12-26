import { buildModel } from './geometry'
import type { Detail, Site } from './types'

self.onmessage = ({ data }: { data: { scene: Site; detail: Detail } }) => {
	const geometry = buildModel(data.scene, data.detail)
	self.postMessage(geometry, {
		transfer: [
			geometry.vertices.buffer,
			geometry.indices.buffer,
			geometry.shadow.buffer,
			geometry.normals.buffer,
		],
	})
}
