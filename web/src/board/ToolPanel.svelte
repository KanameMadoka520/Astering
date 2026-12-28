<script lang="ts">
	import { tick } from 'svelte'
	import { openView } from '../core/viewLoader'
	import Drawer from './Drawer.svelte'
	import type { BoardModel } from './model.svelte'

	let { board, tool }: { board: BoardModel; tool: NonNullable<BoardModel['tool']> } = $props()
	let t = $derived(board.t)
	let title = $derived(
		t(tool.kind === 'lane' ? (tool.lane === undefined ? 'newLane' : 'editLane') : tool.kind),
	)
	let attempt = $state(0)
	const opener = document.activeElement
	function dismiss() {
		if (board.tool !== tool) return
		board.tool = null
		void tick().then(() => {
			if (board.closed || board.tool || board.mask || board.props.paused || board.props.selection !== null)
				return
			if (opener instanceof HTMLElement && opener.isConnected && document.activeElement === document.body)
				opener.focus({ preventScroll: true })
		})
	}
	function retry(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
		event.currentTarget.closest('dialog')?.querySelector<HTMLButtonElement>('header button')?.focus()
		attempt += 1
	}
</script>

<Drawer {title} closeLabel={t('close')} {dismiss}>
	{#await openView('board/Tool', () => import('./Tool.svelte'), attempt > 0)}
		<p role="status">{t('loading')}</p>
	{:then { default: Tool }}
		{#if board.tool === tool && !board.closed && !board.props.paused}<Tool {board} />{/if}
	{:catch}
		<p class="ba-issue" role="alert">{t('loadFailed')}</p>
		<button class="ba-control" onclick={retry}>{t('retry')}</button>
	{/await}
</Drawer>
