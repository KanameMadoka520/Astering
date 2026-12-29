<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { Timer } from '@lucide/svelte'
	import type { Session } from '../core/session'
	import { timer } from './service'
	import { duration, display } from './model'
	let { session, zh }: { session: Session; zh: boolean } = $props()
	const current = createQuery(() => timer(session))
	let now = $state(Date.now())
	$effect(() => {
		if (!current.data || current.isError) return
		const tick = () => {
			if (!document.hidden) now = Date.now()
		}
		tick()
		const t = setInterval(tick, 1000)
		return () => clearInterval(t)
	})
</script>

{#if current.data && !current.isError}
	<Timer size={20} class="running" />
	<span title={display(duration(current.data, now))}>{display(duration(current.data, now))}</span>
{:else}
	<Timer size={20} />{localize('timeTracking.title', zh ? '工时追踪' : 'Time tracking')}
{/if}

<style>
	span {
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		max-width: 100%;
		text-overflow: ellipsis;
		overflow: hidden;
	}
	:global(nav:not(.expanded)) span {
		font-size: 0.69rem;
		letter-spacing: -0.05em;
	}
</style>
