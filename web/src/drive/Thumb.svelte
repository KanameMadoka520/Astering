<script lang="ts">
	import { onMount } from 'svelte'
	import { ImageOff, FileText, FileArchive, AudioLines, Film, Paperclip, Image } from '@lucide/svelte'
	import type { Session } from '../core/session'
	import { kindOf, canPreview, type Entry } from './model'
	import { previews } from './previews'
	let {
		item,
		session,
		compact = false,
		full = false,
	}: { item: Entry; session: Session; compact?: boolean; full?: boolean } = $props()
	let slot = $state<HTMLElement>()
	let visible = $state(false)
	let src = $state<string>()
	let type = $derived(kindOf(item))
	let icon = $derived(
		type === 'IMG'
			? src === ''
				? ImageOff
				: Image
			: type === 'AUD'
				? AudioLines
				: type === 'VID'
					? Film
					: type === 'ZIP'
						? FileArchive
						: type === 'DOC'
							? Paperclip
							: FileText,
	)
	onMount(() => {
		if (!('IntersectionObserver' in window)) {
			visible = true
			return
		}
		const watcher = new IntersectionObserver(
			(entries) => (visible = entries[entries.length - 1].isIntersecting),
			{ rootMargin: '160px' },
		)
		watcher.observe(slot!)
		return () => watcher.disconnect()
	})
	$effect(() => {
		src = undefined
		if (!visible || !canPreview(item)) return
		return previews(session).subscribe(item.file_id, (url) => (src = url))
	})
</script>

<span class={['sample', { compact, full }]} bind:this={slot} data-kind={type} aria-hidden="true">
	{#if src}
		<img {src} alt="" decoding="async" onerror={() => (src = '')} />
	{:else}
		{const Icon = $derived(icon)}
		<span class="mesh"></span>
		<span class="stamp">
			<Icon size={compact ? 20 : 29} strokeWidth={1.6} />{#if !compact}<b>{type}</b>{/if}
		</span>
		{#if !compact}<span class="mark"></span><span class="chip"></span>{/if}
	{/if}
</span>

<style>
	.sample {
		--pigment: var(--blue);
		position: relative;
		display: grid;
		place-items: center;
		isolation: isolate;
		overflow: hidden;
		height: 100%;
		width: 100%;
		background: var(--dim);
		color: var(--pigment);
	}
	[data-kind='PDF'] {
		--pigment: var(--error);
	}
	[data-kind='TXT'] {
		--pigment: var(--ink);
	}
	[data-kind='ZIP'],
	[data-kind='VID'] {
		--pigment: var(--warn);
	}
	[data-kind='AUD'] {
		--pigment: var(--success);
	}
	.mesh {
		position: absolute;
		inset: 0;
		z-index: -1;
		background:
			repeating-linear-gradient(
				90deg,
				transparent 0 16px,
				color-mix(in srgb, var(--pigment) 10%, transparent) 16px 17px
			),
			repeating-linear-gradient(
				transparent 0 16px,
				color-mix(in srgb, var(--pigment) 10%, transparent) 16px 17px
			),
			color-mix(in srgb, var(--pigment) 5%, var(--paper));
	}
	.stamp {
		display: flex;
		align-items: center;
		gap: 8px;
		transform: rotate(-7deg);
		border: 1px solid currentColor;
		border-left: 4px solid currentColor;
		padding: 8px 11px;
		background: var(--paper);
		box-shadow: 3px 4px 0 color-mix(in srgb, var(--pigment) 16%, transparent);
	}
	.stamp b {
		font: 850 1.4rem var(--display);
		transform: translateY(0.07em);
	}
	.mark {
		position: absolute;
		top: 10%;
		left: 5%;
		height: 4px;
		width: 13%;
		background: repeating-linear-gradient(90deg, currentColor 0 2px, transparent 2px 4px);
	}
	.chip {
		position: absolute;
		bottom: 10%;
		right: 5%;
		height: 14px;
		width: 14px;
		border: 1px solid currentColor;
		border-top-width: 5px;
		border-right-width: 5px;
	}
	.compact .stamp {
		padding: 0;
		box-shadow: none;
		background: none;
		transform: none;
		border: none;
	}
	.full {
		background: var(--paper);
	}
	img {
		display: block;
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: contain;
	}
</style>
