<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { ChevronRight, ChevronLeft } from '@lucide/svelte'
	let {
		page,
		pages,
		zh,
		go,
		busy,
	}: { page: number; pages: number; zh: boolean; go: (n: number) => void; busy: boolean } = $props()
</script>

{#if page > 1 || pages > 1}
	<nav class="group spread" aria-label={zh ? '分页' : 'Pages'}>
		<button
			class="action frame"
			disabled={page <= 1 || busy}
			onclick={() => go(Math.max(1, Math.min(pages, page - 1)))}
		>
			<ChevronLeft class="flow-icon" size={16} />{localize('misc.previous', zh ? '上一页' : 'Previous')}
		</button>
		<span class="digits">{page} / {Math.max(1, pages)}</span>
		<button class="action frame" disabled={page >= pages || busy} onclick={() => go(page + 1)}>
			{localize('misc.next', zh ? '下一页' : 'Next')}<ChevronRight class="flow-icon" size={16} />
		</button>
	</nav>
{/if}
