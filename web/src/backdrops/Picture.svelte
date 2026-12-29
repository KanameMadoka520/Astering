<script lang="ts">
	import { onMount, untrack, type Snippet } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { projectsBackgroundGet } from '@sdk/sdk.gen'
	import { Failure, type Session } from '../core/session'
	import type { Project } from '@sdk/types.gen'
	import { hasImage, raster } from './model'
	import BackdropIssue from './BackdropIssue.svelte'
	let {
		session,
		project,
		alt = '',
		brightness = 100,
		placed = false,
		onready,
		problem,
	}: {
		session: Session
		project: Project
		alt?: string
		brightness?: number
		placed?: boolean
		onready?: (ready: boolean) => void
		problem?: Snippet<[retry: (() => void) | undefined, busy: boolean]>
	} = $props()
	const source = createQuery(() => {
		const id = project.id
		return {
			queryKey: ['backdrop', id, project.background_blur_hash || project.updated],
			enabled: hasImage(project) && !session.guest,
			gcTime: 0,
			retry: false,
			refetchOnWindowFocus: false,
			refetchOnReconnect: false,
			queryFn: async ({ signal }) => {
				const { data } = await projectsBackgroundGet({
					client: session.client,
					path: { project: id! },
					parseAs: 'blob',
					cache: 'no-cache',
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
	let checking = $state(false)
	const file = $derived(!checking && !source.isError && hasImage(project) && !session.guest ? source.data : undefined)
	let url = $state(''),
		bad = $state(false)
	let denied = $derived(source.error instanceof Failure && [401, 403].includes(source.error.status))
	function retry() {
		if (!source.isFetching) void source.refetch()
	}
	onMount(() => {
		const active = new AbortController()
		const resume = async () => {
			if (document.hidden || checking || !hasImage(project) || session.guest || session.signal.aborted) return
			// Check current permissions before returning an already decoded private picture.
			checking = true
			try {
				await source.refetch({ cancelRefetch: false })
			} finally {
				if (!active.signal.aborted) checking = false
			}
		}
		const options = { signal: active.signal }
		document.addEventListener('visibilitychange', resume, options)
		window.addEventListener('focus', resume, options)
		window.addEventListener('online', resume, options)
		return () => active.abort()
	})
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
			class={placed ? 'project-backdrop' : undefined}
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
{:else if source.isError || bad}
	{#if problem}
		{@render problem(denied ? undefined : retry, source.isFetching)}
	{:else if alt}
		<BackdropIssue retry={denied ? undefined : retry} busy={source.isFetching} />
	{/if}
{:else if alt && source.isPending}
	<progress aria-label={alt}></progress>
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
