<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { ChevronLeft, ChevronRight } from '@lucide/svelte'
	let { zh, page, pages, change }: { zh: boolean; page: number; pages: number; change: (n: number) => void } =
		$props()
</script>

{#if pages > 1 || page > 1}
	<nav class="permission-pager" aria-label={zh ? '分页' : 'Pages'}>
		<button
			type="button"
			class="icon-key"
			disabled={page <= 1}
			aria-label={localize('misc.previous', zh ? '上一页' : 'Previous page')}
			onclick={() => change(Math.min(page - 1, Math.max(1, pages)))}
		>
			<ChevronLeft class="flow-icon" size={17} />
		</button>
		<span class="digits">{page} / {Math.max(1, pages)}</span>
		<button
			type="button"
			class="icon-key"
			disabled={page >= pages}
			aria-label={localize('misc.next', zh ? '下一页' : 'Next page')}
			onclick={() => change(page + 1)}
		>
			<ChevronRight class="flow-icon" size={17} />
		</button>
	</nav>
{/if}

<style>
	.permission-pager {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 8px;
		margin: 10px auto;
	}
</style>
