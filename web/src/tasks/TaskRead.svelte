<script lang="ts">
	import { onMount } from 'svelte'
	import type { Session } from '../core/session'
	import { acknowledge } from './markRead'
	let { session, id, zh }: { session: Session; id: number; zh: boolean } = $props()
	let failed = $state(false)
	let started = false
	async function mark() {
		if (started || document.hidden || session.signal.aborted || session.guest) return
		failed = false
		started = true
		try {
			await acknowledge(session, id)
		} catch {
			failed = true
		}
	}
	onMount(() => {
		const paint = () => {
			cancelAnimationFrame(frame)
			frame = requestAnimationFrame(mark)
		}
		let frame = requestAnimationFrame(mark)
		document.addEventListener('visibilitychange', paint)
		return () => {
			document.removeEventListener('visibilitychange', paint)
			cancelAnimationFrame(frame)
		}
	})
</script>

{#if failed}
	<button
		class="ba-control"
		onclick={() => {
			started = false
			void mark()
		}}
	>
		{zh ? '未读标记尚未清除，点击重试' : 'Still marked unread. Retry'}
	</button>
{/if}
