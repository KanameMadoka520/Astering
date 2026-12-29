import type { Project } from '@sdk/types.gen'
export type Site = 'coast' | 'snow' | 'red'
export type Detail = 'eco' | 'standard' | 'fine'
export type Quality = 'auto' | Detail | 'static'
export interface TerrainProps {
	projects: Project[]
	selectedId?: number | null
	lang: 'zh-CN' | 'en'
	scene: Site
	quality: Quality
	onselect?: (project: Project) => void
	onopen: (project: Project) => void
	onmore?: () => void
}
export interface Model {
	vertices: Float32Array
	indices: Uint32Array
}
export interface Schedule {
	focus: (index: number) => void
	top: (enabled: boolean) => void
	reset: () => void
	dispose: () => void
}

export interface TerrainGeometry extends Model {
	normals: Int8Array
	shadow: Uint8Array
	extent: number
}
