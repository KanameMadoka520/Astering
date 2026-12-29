<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { units } from './model'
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
	<span class="mg-muted">{zh ? '共 ' + (total ?? 0) + ' 条' : units(total ?? 0, 'result')}</span>
	{#if page > 1 || count > 1}
		<div class="mg-actions">
			<button
				type="button"
				class="action"
				aria-disabled={busy || page < 2}
				onclick={() => !busy && page > 1 && go(page - 1)}
				aria-label={localize('misc.previous', zh ? '上一页' : 'Previous page')}
			>
				<ChevronLeft class="flow-icon" size={17} />
			</button>
			<form
				onsubmit={(e) => {
					e.preventDefault()
					const n = Number(new FormData(e.currentTarget).get('p'))
					if (!busy && Number.isInteger(n) && n >= 1 && n <= count) go(n)
				}}
			>
				<input
					aria-label={zh ? '页码，回车跳页' : 'Page, press Enter to go'}
					name="p"
					min="1"
					max={count}
					type="number"
					value={page}
					readonly={busy}
					style="width:5em"
				/>
				/ {count}
			</form>
			<button
				type="button"
				class="action"
				aria-disabled={busy || page >= count}
				onclick={() => !busy && page < count && go(page + 1)}
				aria-label={localize('misc.next', zh ? '下一页' : 'Next page')}
			>
				<ChevronRight class="flow-icon" size={17} />
			</button>
		</div>
	{/if}
</nav>
