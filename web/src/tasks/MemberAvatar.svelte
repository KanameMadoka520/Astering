<script lang="ts">
	import { avatarGet } from '@sdk/sdk.gen'
	import type { Session } from '../core/session'
	let { session, username }: { session: Session; username: string } = $props()
	let root: HTMLElement
	let photo = $state('')
	$effect(() => {
		const name = username
		const life = new AbortController()
		const signal = AbortSignal.any([life.signal, session.signal])
		let url = ''
		async function load() {
			try {
				const { data } = await avatarGet({
					client: session.client,
					path: { username: name },
					query: { size: 64 },
					signal,
					cache: 'no-cache',
					parseAs: 'blob',
				})
				if (signal.aborted || !(data instanceof Blob) || !data.type.startsWith('image/')) return
				url = URL.createObjectURL(data)
				photo = url
			} catch {
				/* Keep the initial when a photo is unavailable. */
			}
		}
		const observer = new IntersectionObserver(([entry]) => {
			if (entry.isIntersecting && !signal.aborted) {
				observer.disconnect()
				void load()
			}
		})
		observer.observe(root)
		return () => {
			observer.disconnect()
			life.abort()
			if (url) URL.revokeObjectURL(url)
			photo = ''
		}
	})
</script>

<span aria-hidden="true" bind:this={root}>
	{#if photo}<img src={photo} alt="" width="28" height="28" onerror={() => (photo = '')} />
	{:else}{Array.from(username)[0]?.toUpperCase()}{/if}
</span>

<style>
	span {
		display: grid;
		place-items: center;
		width: 28px;
		height: 28px;
		border-radius: 50%;
		overflow: hidden;
		background: var(--line);
		color: var(--ink);
	}
	img {
		object-fit: cover;
	}
</style>
