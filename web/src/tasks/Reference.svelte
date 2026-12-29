<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { tick, onDestroy, onMount } from 'svelte'
	import { X } from '@lucide/svelte'
	import { taskCommentsRead } from '@sdk/sdk.gen'
	import type { TaskComment } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import type { Card } from '../board/hierarchy'
	import type { Lang } from '../board/types'
	import TaskBody from './TaskBody.svelte'
	let {
		session,
		task,
		lang,
		container,
	}: { session: Session; task: Card; lang: Lang; container?: HTMLElement } = $props()
	const zh = $derived(lang === 'zh-CN')
	let id = $state(0),
		failed = $state(false),
		loading = $state(false)
	let row = $state.raw<TaskComment>()
	let original = $state<HTMLElement>()
	let request: AbortController | undefined
	let source: HTMLElement | undefined
	function jump(element: HTMLElement) {
		element.focus({ preventScroll: true })
		element.scrollIntoView({ block: 'center' })
	}
	export async function reveal(target: number) {
		if (!Number.isSafeInteger(target) || target < 1) return
		request?.abort()
		const item = container?.querySelector<HTMLElement>('article[data-comment="' + target + '"]')
		const from = document.activeElement
		source = from instanceof HTMLElement ? from : undefined
		if (item) {
			id = 0
			jump(item)
			return
		}
		id = target
		row = undefined
		loading = true
		failed = false
		const active = new AbortController()
		request = active
		await tick()
		if (original && !active.signal.aborted) jump(original)
		try {
			const { data } = await taskCommentsRead({
				client: session.client,
				signal: active.signal,
				path: { task: task.id, commentid: target },
			})
			if (active.signal.aborted || session.signal.aborted) return
			if (data.id !== target) throw Error('Missing comment')
			row = data
		} catch {
			if (!active.signal.aborted) failed = true
		} finally {
			if (!active.signal.aborted) loading = false
		}
	}
	function close() {
		request?.abort()
		id = 0
		if (source?.isConnected) source.focus()
	}
	onMount(() => {
		const follow = () => {
			const match = /^#comment-([1-9]\d*)$/.exec(location.hash)
			if (match && !session.guest) void reveal(Number(match[1]))
		}
		follow()
		window.addEventListener('hashchange', follow)
		return () => window.removeEventListener('hashchange', follow)
	})
	onDestroy(() => request?.abort())
</script>

{#if id}
	<aside bind:this={original} tabindex="-1" aria-label={zh ? '原评论' : 'Original comment'}>
		<header>
			<strong>{zh ? '原评论' : 'Original comment'} #{id}</strong>
			<button class="ba-control" aria-label={zh ? '关闭原评论' : 'Close quoted comment'} onclick={close}>
				<X size={15} />
			</button>
		</header>
		{#if loading}<p role="status">{localize('misc.loading', zh ? '正在读取…' : 'Loading…')}</p>
		{:else if failed}
			<p role="alert">
				{zh ? '无法访问原评论，它可能已经被删除。' : 'The comment is unavailable. It may have been deleted.'}
			</p>
			<button class="ba-control" onclick={() => reveal(id)}>{localize('sharing.retry', zh ? '重试' : 'Retry')}</button>
		{:else if row}
			<strong>{row.author?.name || row.author?.username || '—'}</strong>
			<TaskBody {lang} {session} {task} html={row.comment ?? ''} />
		{/if}
	</aside>
{/if}

<style>
	aside {
		background: var(--paper);
		border-inline-start: 3px solid var(--accent);
		margin-top: 0.65rem;
		padding: 1rem;
	}
	aside:focus-visible {
		outline: 2px solid var(--blue);
	}
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: 0.6rem;
	}
</style>
