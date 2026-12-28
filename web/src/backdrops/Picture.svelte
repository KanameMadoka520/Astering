<script lang="ts">
	import { untrack } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { projectsBackgroundGet } from '@sdk/sdk.gen'
	import type { Session } from '../core/session'
	import type { Project } from '@sdk/types.gen'
	import { hasImage, raster } from './model'
	let {
		session,
		project,
		alt = '',
		brightness = 100,
		onready,
	}: {
		session: Session
		project: Project
		alt?: string
		brightness?: number
		onready?: (ready: boolean) => void
	} = $props()
	const source = createQuery(() => {
		const id = project.id
		return {
			queryKey: ['backdrop', id, project.background_blur_hash || project.updated],
			enabled: hasImage(project) && !session.guest,
			gcTime: 0,
			retry: false,
			queryFn: async ({ signal }) => {
				const { data } = await projectsBackgroundGet({
					client: session.client,
					path: { project: id! },
					parseAs: 'blob',
					signal,
				})
				session.check()
				if (!raster(data)) throw new TypeError('Expected an image')
				return data
			},
		}
	})
	// Navigation may supply another snapshot of the same project. Keep the
	// decoded image while the authorised response is still the same Blob.
	const file = $derived(!source.isError && hasImage(project) && !session.guest ? source.data : undefined)
	let url = $state(''),
		bad = $state(false)
	$effect(() => {
		const src = file ? URL.createObjectURL(file) : ''
		url = src
		bad = false
		untrack(() => onready?.(false))
		return () => {
			if (src) URL.revokeObjectURL(src)
			onready?.(false)
		}
	})
</script>

{#if url && !bad}
	{#key url}
		<img
			{alt}
			src={url}
			decoding="async"
			fetchpriority="low"
			onload={() => onready?.(true)}
			onerror={() => {
				bad = true
				onready?.(false)
			}}
			style:filter={brightness === 100 ? undefined : 'brightness(' + brightness + '%)'}
		/>
	{/key}
{:else if alt && source.isPending}
	<progress aria-label={alt}></progress>
{:else if alt && (source.isError || bad)}
	<p role="status">{alt} · ×</p>
{/if}

<style>
	img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	progress {
		max-width: 60%;
		height: 6px;
		accent-color: var(--blue);
	}
</style>
