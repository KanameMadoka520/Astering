<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import type { Session } from '../core/session'
	import { accountAvatar } from './accountAvatar'

	let { session, initial }: { session: Session; initial: string } = $props()
	const photo = createQuery(() => accountAvatar(session))
	let url = $state('')
	let failed = $state('')
	$effect(() => {
		const image = photo.isError ? null : photo.data
		if (!image) return
		const source = URL.createObjectURL(image)
		url = source
		return () => {
			URL.revokeObjectURL(source)
			url = ''
		}
	})
</script>

{#if url && failed !== url}
	<img src={url} alt="" width="25" height="25" onerror={() => (failed = url)} />
{:else}
	{initial}
{/if}

<style>
	img {
		width: 100%;
		height: 100%;
		border-radius: inherit;
		object-fit: cover;
	}
</style>
