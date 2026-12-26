<script lang="ts">
	import { Check, X } from '@lucide/svelte'
	import type { Lang } from '../board/types'
	let { color = $bindable(), lang, name }: { color: string; lang: Lang; name: string } = $props()
	let zh = $derived(lang === 'zh-CN')
	const colors = [
		'',
		'0577c6',
		'05858c',
		'457648',
		'934cbc',
		'dc471a',
		'df8a11',
		'c53460',
		'546174',
		'282c34',
		'356be8',
		'86a529',
		'9c5435',
		'8445d8',
		'ce2553',
		'6983a9',
		'cc6800',
		'067150',
	]
</script>

<fieldset>
	<legend>{name}</legend>
	{#each colors as c}
		<button
			class="swatch"
			type="button"
			aria-label={c ? '#' + c : zh ? '无颜色' : 'No color'}
			aria-pressed={color === c}
			onclick={() => (color = c)}
		>
			<span style:background={c ? '#' + c : 'transparent'}>
				{#if !c}<X size={18} />{:else if c === color}<Check size={18} />{/if}
			</span>
		</button>
	{/each}
	<input
		type="color"
		aria-label={zh ? '自定颜色' : 'Custom color'}
		value={'#' + (color || '0577c6')}
		oninput={(e) => (color = e.currentTarget.value.slice(1))}
	/>
</fieldset>

<style>
	legend {
		font-size: 0.875rem;
		font-weight: 650;
		padding: 0;
	}
	fieldset {
		padding: 4px 0;
		margin: 16px 0 8px;
		min-width: 0;
		border: 0;
	}
	.swatch,
	input[type='color'] {
		vertical-align: middle;
		width: 35px;
		height: 40px;
		padding: 4px;
	}
	.swatch span {
		display: grid;
		place-items: center;
		width: 25px;
		height: 25px;
		border: 1px solid var(--line);
	}
	.swatch[aria-pressed='true'] span {
		outline: 2px solid var(--ink);
		outline-offset: 2px;
	}
	.swatch:not(:first-of-type) {
		color: white;
	}
	@media (pointer: coarse) {
		.swatch,
		input[type='color'] {
			width: 44px;
			height: 44px;
		}
	}
</style>
