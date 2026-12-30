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
	type Picture = { blob: Blob; tag: string | null; epoch: number }
	const key = $derived(['backdrop', project.id, project.background_blur_hash || project.updated])
	const source = createQuery(() => {
		const id = project.id
		const queryKey = key
		return {
			queryKey,
			enabled: hasImage(project) && !session.guest,
			gcTime: 0,
			retry: false,
			refetchOnWindowFocus: false,
			refetchOnReconnect: false,
			queryFn: async ({ signal }) => {
				const epoch = session.site.epoch
				const { data, response } = await projectsBackgroundGet({
					client: session.client,
					path: { project: id! },
					parseAs: 'blob',
					cache: 'no-cache',
					signal,
				})
				session.check()
				signal.throwIfAborted()
				if (!raster(data)) throw new TypeError('Expected an image')
				const tag = response.headers.get('ETag')
				const previous = session.cache.getQueryData<Picture>(queryKey)
				// Fetch hands us a new Blob even for HTTP 304. Keep the decoded
				// layer if the authorised response identifies the same bytes.
				const blob =
					!bad &&
					tag &&
					/^"[^"]+"$/.test(tag) &&
					previous?.tag === tag &&
					previous.blob.type === data.type &&
					previous.blob.size === data.size
						? previous.blob
						: data
				return { blob, tag, epoch }
			},
		}
	})
	// A focus check is not a navigation. A lost connection, denied read or
	// removed background does end the lifetime of the displayed picture.
	const file = $derived(
		!source.isError &&
			hasImage(project) &&
			!session.guest &&
			session.site.online &&
			source.data?.epoch === session.site.epoch
			? source.data.blob
			: undefined,
	)
	let url = $state(''),
		bad = $state(false)
	let denied = $derived(source.error instanceof Failure && [401, 403].includes(source.error.status))
	function retry() {
		if (!source.isFetching) void source.refetch()
	}
	onMount(() => {
		const active = new AbortController()
		const resume = () => {
			if (
				document.hidden ||
				!hasImage(project) ||
				session.guest ||
				session.signal.aborted ||
				!session.site.online
			)
				return
			void source.refetch({ cancelRefetch: false })
		}
		const options = { signal: active.signal }
		document.addEventListener('visibilitychange', resume, options)
		window.addEventListener('focus', resume, options)
		session.site.listen((online) => {
			if (online) resume()
			// Don't let the next check join a request from the lost connection.
			else void session.cache.cancelQueries({ queryKey: key, exact: true })
		}, active.signal)
		window.addEventListener('online', resume, options)
		return () => active.abort()
	})
	$effect(() => {
		const owner = session.signal
		const src = file && !owner.aborted ? URL.createObjectURL(file) : ''
		url = src
		bad = false
		if (!src) {
			untrack(() => onready?.(false))
			return
		}
		function release() {
			URL.revokeObjectURL(src)
			url = ''
			onready?.(false)
		}
		owner.addEventListener('abort', release, { once: true })
		return () => {
			owner.removeEventListener('abort', release)
			if (!owner.aborted) release()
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
