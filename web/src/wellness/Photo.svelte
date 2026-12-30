<script lang="ts">
	import { RefreshCcw, ImageOff, Expand } from '@lucide/svelte'
	import type { WellnessEntry } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import Modal from '../drive/Modal.svelte'
	import { picture } from './api'
	let {
		session,
		entry,
		zh,
		small = false,
	}: { session: Session; entry: WellnessEntry; zh: boolean; small?: boolean } = $props()
	let failed = $state(false),
		url = $state(''),
		generation = $state(0),
		expanded = $state(false)
	let loaded = $state(false)
	let node: HTMLDivElement
	let requested = $state(false)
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
		if (!requested) return
		void generation
		void entry.revision
		const life = new AbortController()
		let src = ''
		failed = false
		url = ''
		loaded = false
		void picture(session, entry.id, life.signal)
			.then((data) => {
				if (life.signal.aborted) return
				src = URL.createObjectURL(data)
				url = src
			})
			.catch(() => {
				if (!life.signal.aborted) failed = true
			})
		return () => {
			life.abort()
			if (src) URL.revokeObjectURL(src)
		}
	})
	const alt = $derived(zh ? '餐食照片' : 'Meal photo')
</script>

<div class={['wj-photo', { small: small }]} bind:this={node}>
	{#if failed}
		<button class="wj-link" onclick={() => generation++}>
			<ImageOff size={17} />{zh ? '重试加载' : 'Retry'}<RefreshCcw size={14} />
		</button>
	{:else if url}
		<button
			class={['wj-enlarge', { loaded: loaded }]}
			onclick={() => (expanded = true)}
			aria-label={zh ? '放大餐食照片' : 'Enlarge meal photo'}
		>
			<img src={url} {alt} decoding="async" onload={() => (loaded = true)} onerror={() => (failed = true)} />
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
