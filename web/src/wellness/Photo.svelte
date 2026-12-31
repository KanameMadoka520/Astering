<script lang="ts">
	import { RefreshCcw, ImageOff, Expand } from '@lucide/svelte'
	import type { WellnessEntry } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import Modal from '../drive/Modal.svelte'
	import { picture } from './api'
	let {
		session,
		entry,
		photoId,
		zh,
		index,
		open,
		small = false,
	}: {
		session: Session
		entry: WellnessEntry
		photoId: string | null
		zh: boolean
		index?: number
		open?: () => void
		small?: boolean
	} = $props()
	let failed = $state(false),
		url = $state(''),
		generation = $state(0),
		expanded = $state(false)
	let loaded = $state(false)
	let node: HTMLDivElement
	let requested = $state(false)
	const entryId = $derived(entry.id)
	const revision = $derived(entry.revision)
	let tag: string | null = null

	// The larger gallery view shares this thumbnail's authenticated blob and
	// its lifetime. Only load an off-screen photo when it becomes selected.
	export function preview() {
		return { url, failed }
	}
	export function reveal() {
		requested = true
		node.scrollIntoView({ block: 'nearest', inline: 'nearest' })
	}
	export function retry() {
		generation++
	}

	function release() {
		if (url) URL.revokeObjectURL(url)
		url = ''
		loaded = false
		tag = null
		expanded = false
	}

	// Scope the displayed image separately from revision-triggered requests.
	$effect.pre(() => {
		const { signal } = session
		failed = false
		if (signal.aborted) return
		signal.addEventListener('abort', release, { once: true })
		return () => {
			signal.removeEventListener('abort', release)
			release()
		}
	})

	$effect(() => {
		const element = node
		if (!('IntersectionObserver' in window)) {
			requested = true
			return
		}
		const observer = new IntersectionObserver(
			(values) => {
				if (values.some((v) => v.isIntersecting)) {
					requested = true
					observer.disconnect()
				}
			},
			{ rootMargin: '180px' },
		)
		observer.observe(element)
		return () => observer.disconnect()
	})
	$effect(() => {
		const owner = session
		const id = entryId
		const photo = photoId
		const version = revision
		const attempt = generation
		if (!requested || owner.signal.aborted) return
		const life = new AbortController()
		const current = () =>
			!life.signal.aborted &&
			!owner.signal.aborted &&
			owner === session &&
			id === entryId &&
			photo === photoId &&
			version === revision &&
			attempt === generation
		failed = false
		void picture(owner, id, photo, life.signal)
			.then((photo) => {
				if (!current() || (url && photo.tag && tag === photo.tag)) return
				const next = URL.createObjectURL(photo.data)
				if (url) URL.revokeObjectURL(url)
				tag = photo.tag
				loaded = false
				url = next
			})
			.catch(() => {
				if (!current()) return
				release()
				failed = true
			})
		return () => life.abort()
	})
	const alt = $derived(
		index === undefined ? (zh ? '餐食照片' : 'Meal photo') : zh ? `餐食照片 ${index}` : `Meal photo ${index}`,
	)
</script>

<div class={['wj-photo', { small: small }]} bind:this={node}>
	{#if failed}
		<button type="button" class="wj-link" onclick={retry}>
			<ImageOff size={17} />{zh ? '重试加载' : 'Retry'}<RefreshCcw size={14} />
		</button>
	{:else if url}
		<button
			type="button"
			class={['wj-enlarge', { loaded: loaded }]}
			onclick={open ?? (() => (expanded = true))}
			aria-label={zh ? '放大' + alt : 'Enlarge ' + alt.toLowerCase()}
		>
			{#key url}
				{const src = $derived(url)}
				<img
					{src}
					{alt}
					decoding="async"
					onload={() => {
						if (url === src) loaded = true
					}}
					onerror={() => {
						if (url !== src) return
						release()
						failed = true
					}}
				/>
			{/key}
			<Expand size={14} />
		</button>
	{:else}
		<span role="status">{zh ? '加载照片…' : 'Loading photo…'}</span>
	{/if}
</div>
{#if expanded && url}
	<Modal
		title={alt}
		kicker={entry.local_day}
		lang={zh ? 'zh-CN' : 'en'}
		close={() => (expanded = false)}
		wide
	>
		<img class="wj-full-photo" src={url} {alt} />
	</Modal>
{/if}
