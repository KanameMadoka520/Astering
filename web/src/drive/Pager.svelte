<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { ArrowRight, ChevronLeft, ChevronRight } from '@lucide/svelte'
	import { pageNumber } from './model'
	let {
		zh,
		page,
		pages,
		disabled = false,
		go,
	}: {
		zh: boolean
		page: number
		pages: number
		disabled?: boolean
		go: (n: number) => void
	} = $props()
	const help = $props.id()
	let raw = $derived(String(page))
	let target = $derived(pageNumber(raw, pages))
	let dirty = $derived(raw !== String(page))
	let invalid = $derived(dirty && !target)
	let hint = $derived(zh ? '输入页码，范围 1–' + pages : 'Enter a page from 1 to ' + pages)
	function jump() {
		if (disabled || !target) return
		raw = String(target)
		if (target !== page) go(target)
	}
</script>

<div class="pagination digits">
	<button
		class="icon-key"
		data-drive-page="previous"
		type="button"
		aria-label={localize('misc.previous', zh ? '上一页' : 'Previous page')}
		disabled={disabled || page <= 1}
		onclick={() => go(page - 1)}
	>
		<ChevronLeft class="flow-icon" size={17} />
	</button>
	<input
		data-drive-page="number"
		inputmode="numeric"
		enterkeyhint="go"
		autocomplete="off"
		type="text"
		aria-label={zh ? '页码' : 'Page number'}
		aria-invalid={invalid}
		aria-describedby={help}
		title={hint}
		maxlength="16"
		{disabled}
		bind:value={raw}
		onfocus={(e) => e.currentTarget.select()}
		onkeydown={(e) => {
			if (e.isComposing) return
			if (e.key === 'Enter' || (e.key === 'Escape' && dirty)) {
				e.preventDefault()
				e.stopPropagation()
				if (e.key === 'Escape') raw = String(page)
				else jump()
			}
		}}
	/>
	<span aria-hidden="true">/ {pages}</span>
	<span class="announcement" role="status">
		{zh ? '第 ' + page + ' 页，共 ' + pages + ' 页' : 'Page ' + page + ' of ' + pages}
	</span>
	{#if dirty}
		<button
			class="icon-key solid"
			data-drive-page="number"
			type="button"
			aria-label={zh ? '跳到指定页' : 'Go to page'}
			disabled={disabled || !target}
			onclick={jump}
		>
			<ArrowRight class="flow-icon" size={17} />
		</button>
	{:else}
		<button
			class="icon-key"
			data-drive-page="next"
			type="button"
			aria-label={localize('misc.next', zh ? '下一页' : 'Next page')}
			disabled={disabled || page >= pages}
			onclick={() => go(page + 1)}
		>
			<ChevronRight class="flow-icon" size={17} />
		</button>
	{/if}
	<span id={help} class="bad" hidden={!invalid} role="status">{hint}</span>
</div>

<style>
	.announcement {
		position: absolute;
		width: 1px;
		height: 1px;
		clip-path: inset(50%);
		overflow: hidden;
		white-space: nowrap;
	}
	.pagination {
		display: flex;
		align-items: center;
		gap: 6px;
		position: relative;
		font-size: 0.82rem;
		white-space: nowrap;
		color: var(--muted);
	}
	.pagination input {
		width: clamp(3.35rem, 8cqw, 5rem);
		min-width: 0;
		text-align: center;
		padding: 4px;
		color: var(--ink);
		font: inherit;
		font-size: 1rem;
	}
	.pagination input[aria-invalid='true'] {
		border-color: var(--error);
	}
	.bad {
		position: absolute;
		inset: auto 0 calc(100% + 5px) auto;
		background: var(--surface);
		border: 1px solid var(--error);
		padding: 6px 9px;
		color: var(--error);
		font: 500 0.8rem var(--font);
		z-index: 2;
	}
	@container (max-width:380px) {
		.pagination {
			gap: 3px;
		}
		.pagination .icon-key {
			padding: 2px;
		}
		.pagination input {
			width: 3rem;
		}
	}
</style>
