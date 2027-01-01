<script lang="ts">
	import { fileTypes, fileType, type FileType } from './model'
	let {
		zh, value, disabled = false, select,
	}: {
		zh: boolean
		value?: FileType
		disabled?: boolean
		select: (type?: FileType) => void
	} = $props()
</script>

<select
	class="type-filter"
	aria-label={zh ? '文件类型' : 'File type'}
	value={value ?? ''}
	{disabled}
	onchange={(e) => select(fileType(e.currentTarget.value))}
>
	<option value="">{zh ? '全部类型' : 'All types'}</option>
	{#each Object.entries(fileTypes) as [key, names]}
		<option value={key}>{names[zh ? 0 : 1]}</option>
	{/each}
</select>

<style>
	.type-filter {
		flex: 0 1 8rem;
		font: inherit;
		font-size: .86rem;
		min-width: 0;
		text-overflow: ellipsis;
	}
	@container (max-width:525px) {
		.type-filter { padding-inline: 4px; font-size: .81rem; }
	}
</style>
