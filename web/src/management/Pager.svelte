<script lang="ts">
	import { ChevronLeft, ChevronRight } from '@lucide/svelte'
	let {
		page,
		total,
		pages,
		zh,
		go,
		busy = false,
	}: {
		page: number
		total?: number
		pages?: number
		zh: boolean
		go: (page: number) => void
		busy?: boolean
	} = $props()
	let count = $derived(Math.max(1, pages ?? 1))
</script>

<nav class="mg-line" aria-label={zh ? '分页' : 'Pagination'}>
	<span class="mg-muted">{zh ? '共 ' + (total ?? 0) + ' 条' : (total ?? 0) + ' results'}</span>
	{#if page > 1 || count > 1}
		<div class="mg-actions">
			<button
				type="button"
				class="action"
				disabled={busy || page < 2}
				onclick={() => go(page - 1)}
				aria-label={zh ? '上一页' : 'Previous page'}
			>
				<ChevronLeft size={17} />
			</button>
			<form
				onsubmit={(e) => {
					e.preventDefault()
					const n = Number(new FormData(e.currentTarget).get('p'))
					if (Number.isInteger(n) && n >= 1 && n <= count) go(n)
				}}
			>
				<input
					aria-label={zh ? '页码，回车跳页' : 'Page, press Enter to go'}
					name="p"
					min="1"
					max={count}
					type="number"
					value={page}
					disabled={busy}
					style="width:5em"
				/>
				/ {count}
			</form>
			<button
				type="button"
				class="action"
				disabled={busy || page >= count}
				onclick={() => go(page + 1)}
				aria-label={zh ? '下一页' : 'Next page'}
			>
				<ChevronRight size={17} />
			</button>
		</div>
	{/if}
</nav>
