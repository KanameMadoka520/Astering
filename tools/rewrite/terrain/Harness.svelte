<script>
	import Terrain from './Terrain.svelte'
	let quality = $state(window.seed.quality)
	let scene = $state(window.seed.scene)
	let visible = $state(true)
	let selectedId = $state()
	const projects = [
		{ id: 1, title: '海岸测绘计划', is_favorite: true },
		{ id: 2, title: '轨道观测与资料整理' },
		{ id: 3, title: '极地站联合研究项目' },
		{ id: 4, title: '地貌样本库' },
	]
	window.choose = (q, s) => {
		quality = q
		scene = s
	}
	window.toggle = (v) => (visible = v)
	window.current = () => selectedId
</script>

{#if visible}<Terrain
		{quality}
		{scene}
		{projects}
		{selectedId}
		lang="zh-CN"
		onselect={(p) => (selectedId = p.id)}
		onopen={(p) => (window.opened = p.id)}
		onmore={() => (window.more = true)}
	/>{/if}
