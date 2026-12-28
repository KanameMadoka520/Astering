<script lang="ts">
	import { onMount } from 'svelte'
	import { RefreshCw } from '@lucide/svelte'
	import type { Session } from '../core/session'

	let {
		zh,
		session,
		kind,
		queryKey = ['projects'],
		retry,
	}: {
		zh: boolean
		session: Session
		kind: 'catalog' | 'task' | 'board'
		queryKey?: readonly unknown[]
		retry?: () => unknown
	} = $props()

	const message = {
		catalog: ['正在读取项目与访问权限…', 'Loading projects and access…', '重新获取项目', 'Reload projects'],
		task: ['正在定位任务…', 'Locating task…', '重新获取任务', 'Reload task'],
		board: ['正在加载栏目和任务…', 'Loading columns and tasks…', '重新加载看板', 'Reload board'],
	}
	let slow = $state(false)
	let left = false
	let timer: ReturnType<typeof setTimeout>
	function start() {
		timer = setTimeout(() => (slow = true), 5000)
	}
	onMount(() => {
		start()
		return () => {
			left = true
			clearTimeout(timer)
		}
	})

	async function reload() {
		if (!slow || left || session.signal.aborted) return
		slow = false
		// TanStack deduplicates refetch against the first in-flight request.
		// Cancel just this GET. Another tab or route may have finished it
		// already. Do not retry mutations or reload the document.
		const read = { queryKey, exact: true }
		await session.cache.cancelQueries(read)
		if (left || session.signal.aborted) return
		start()
		if (session.cache.getQueryData(read.queryKey) !== undefined) return
		if (retry) retry()
		else void session.cache.refetchQueries({ ...read, type: 'active' }, { cancelRefetch: false })
	}
</script>

<div class="stage" role="status">
	<p>{message[kind][zh ? 0 : 1]}</p>
	{#if slow}
		<p class="hint">
			{zh ? '响应较慢，可以继续等待或重试。' : 'This is taking longer. Keep waiting or try again.'}
		</p>
		<button class="action solid" onclick={reload}>
			<RefreshCw size={16} aria-hidden="true" />
			{message[kind][zh ? 2 : 3]}
		</button>
	{/if}
</div>

<style>
	.stage {
		justify-items: center;
	}
	.hint {
		color: var(--muted);
		font-size: 0.875rem;
	}
</style>
