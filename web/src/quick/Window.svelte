<script lang="ts">
	import { onMount } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import type { Lang, Task } from '../board/types'
	import type { Navigation } from '../core/navigation.svelte'
	import { projectIndex } from '../core/projects'
	import type { Session } from '../core/session'
	import Palette from '../search/Palette.svelte'
	import { quickEntryHost } from './host'

	let {
		session,
		lang,
		nav,
		leave,
	}: { session: Session; lang: Lang; nav: Navigation; leave: (path?: string) => void } = $props()
	const host = quickEntryHost()
	const maxHeight = Math.max(100, Math.round((window.screen.availHeight || 900) * 0.7))
	const width = Math.min(680, window.screen.availWidth || 680)
	const projects = createQuery(() => projectIndex(session))
	let panel: HTMLElement
	let zh = $derived(lang === 'zh-CN')
	let online = $state(navigator.onLine)
	let problem = $derived(projects.isError || !online)
	const permitted = () => online && !!projects.data && !projects.isError && !session.signal.aborted
	const reload = () => void projects.refetch({ cancelRefetch: false })
	function close() {
		if (host) host.close()
		else leave()
	}
	function finish(tasks: Task[]) {
		if (host) return host.close()
		const first = tasks[0]
		leave(
			tasks.length === 1 && first.id
				? '/tasks/' + first.id
				: first?.project_id
					? '/projects/' + first.project_id
					: '/',
		)
	}
	onMount(() => {
		const sync = () => (online = navigator.onLine)
		window.addEventListener('online', sync)
		window.addEventListener('offline', sync)
		let resize: ResizeObserver | undefined
		let mounted: MutationObserver | undefined
		let frame = 0
		if (host) {
			let height = 0
			let active: Element | undefined
			const request = () => {
				if (frame) return
				frame = requestAnimationFrame(() => {
					frame = 0
					const dialog = [...panel.querySelectorAll('dialog[open]')].at(-1) ?? panel.firstElementChild
					if (!dialog) return
					if (active !== dialog) {
						resize?.disconnect()
						resize?.observe(dialog)
						active = dialog
					}
					const next = Math.min(maxHeight, Math.ceil(dialog.getBoundingClientRect().height + 12))
					if (next > 0 && next !== height) {
						height = next
						host.resize(width, height)
					}
				})
			}
			resize = new ResizeObserver(request)
			mounted = new MutationObserver(request)
			mounted.observe(panel, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] })
			request()
		}
		return () => {
			window.removeEventListener('online', sync)
			window.removeEventListener('offline', sync)
			resize?.disconnect()
			mounted?.disconnect()
			cancelAnimationFrame(frame)
		}
	})
</script>

<div
	bind:this={panel}
	class="window"
	data-quick-native={host ? '' : undefined}
	style:--quick-height={maxHeight + 'px'}
>
	{#if projects.data}
		<Palette
			{session}
			{lang}
			{nav}
			{close}
			help={close}
			projects={projects.data}
			projectProblem={problem ? { reload } : undefined}
			{permitted}
			oncreated={finish}
			start
			standalone
		/>
	{:else}
		<section>
			<h1>{zh ? '新建任务' : 'New task'}</h1>
			{#if problem}
				<p role="alert">{zh ? '暂时无法核对项目权限。' : 'Could not verify project permissions.'}</p>
				<button class="action" onclick={reload}>{zh ? '重试' : 'Retry'}</button>
			{:else}
				<p role="status">{zh ? '正在读取项目…' : 'Loading projects…'}</p>
			{/if}
			<button class="action" onclick={close}>{zh ? '关闭窗口' : 'Close window'}</button>
		</section>
	{/if}
</div>

<style>
	.window {
		width: min(42rem, 100% - 12px);
		margin: 6px auto;
	}
	section {
		padding: 12px;
		background: var(--surface);
		border: 1px solid var(--ink);
	}
	h1 {
		font-size: 1.15rem;
		margin: 0;
	}
	.window :global(dialog) {
		position: fixed;
		inset: 6px auto auto 50%;
		transform: translateX(-50%);
		margin: 0;
		width: min(42rem, 100% - 12px);
		max-width: 100%;
		max-height: calc(100dvh - 12px);
		animation: none;
		box-shadow: none;
	}
	.window[data-quick-native] :global(dialog) {
		max-height: calc(var(--quick-height) - 12px);
	}
	.window :global(dialog::backdrop) {
		background: transparent;
	}
	.window :global(button),
	.window :global(select) {
		min-block-size: 44px;
	}
</style>
