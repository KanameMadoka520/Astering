<script lang="ts">
	import { Activity, ArrowUpRight } from '@lucide/svelte'
	import type { Monitor } from './monitor.svelte'
	import type { Lang } from '../board/types'
	import { duration, meters, percent } from './metric'
	let { meter, lang, mode }: { meter: Monitor; lang: Lang; mode: 'home' | 'short' | 'full' } = $props()
	let zh = $derived(lang === 'zh-CN')
	let data = $derived(meter.server.data)
	let title = $derived(zh ? '服务器负载' : 'Server load')
	let state = $derived(
		meter.server.isError
			? zh
				? '上次读数'
				: 'Last known'
			: data?.healthy === true
				? zh
					? '正常'
					: 'Healthy'
				: data?.healthy === false
					? zh
						? '异常'
						: 'Degraded'
					: '—',
	)
	let numbers = $derived(meters(data, lang))
</script>

<button
	type="button"
	class={mode}
	aria-haspopup="dialog"
	aria-label={title}
	title={title + ' · ' + state}
	onclick={meter.open}
	{@attach meter.attach}
>
	<span class="label">
		<Activity size={17} />{#if mode === 'full'}{title}<ArrowUpRight size={14} />{/if}
		<i
			class={{
				good: data?.healthy === true && !meter.server.isError,
				problem: data?.healthy === false || meter.server.isError,
			}}
		></i>
	</span>
	{#if mode === 'home'}
		<span class="value">{percent(numbers[0].value)}</span>
	{:else}
		{#each numbers as item}
			<span class="reading">
				{#if mode === 'full'}<span>{item.name}</span>{/if}
				<span class="line"><i style:width={Math.min(item.value ?? 0, 100) + '%'}></i></span>
				{#if mode === 'full'}<span>{percent(item.value)}</span>{/if}
			</span>
		{/each}
		{#if mode === 'full'}<span class="bottom">
				<b>Astering · {state}</b><span>{data?.version || '—'}</span><span>
					{duration(data?.uptime_seconds, lang)}
				</span>
			</span>
		{:else}<span class="shortname">{zh ? '负载' : 'Load'}</span>{/if}
	{/if}
</button>

<style>
	button {
		background: none;
		color: var(--ink);
		border: 0;
		cursor: pointer;
		flex: none;
		display: grid;
		align-content: center;
		gap: 4px;
		padding: 8px;
		min-height: 44px;
	}
	button:hover {
		background: var(--dim);
	}
	.label {
		display: flex;
		align-items: center;
		gap: 5px;
		font-weight: 650;
		font-size: 0.86rem;
	}
	.label i {
		display: block;
		height: 7px;
		width: 7px;
		border-radius: 50%;
		background: var(--muted);
	}
	.label i.good {
		background: #179161;
	}
	.label i.problem {
		background: var(--error);
	}
	.home {
		display: flex;
		align-items: center;
		margin-inline-start: auto;
		gap: 8px;
		min-width: 44px;
		justify-content: center;
	}
	.home .value {
		font: 600 0.75rem var(--mono);
		font-variant-numeric: tabular-nums;
	}
	.short {
		justify-items: center;
		align-content: center;
		gap: 3px;
		padding-inline: 0;
		margin-block-start: auto;
	}
	.shortname {
		font-size: 0.73rem;
		font-weight: 650;
	}
	.full {
		border-block-start: 1px solid var(--line);
		margin-block-start: auto;
		text-align: start;
		padding-block: 12px;
		gap: 8px;
	}
	.full .label i {
		margin-inline-start: auto;
	}
	@media (width > 840px) and (forced-colors: none) {
		:global(#rail) .label i {
			flex: none;
			outline: 1px solid var(--line);
			outline-offset: 2px;
		}
		:global(#rail) .label i.good {
			background: var(--success);
		}
	}
	.reading {
		display: grid;
		align-items: center;
		grid-template-columns: 2.7rem 1fr 3.5rem;
		font: 500 0.72rem var(--mono);
	}
	.reading span:last-child {
		text-align: end;
	}
	.short .reading {
		display: block;
		width: 28px;
	}
	.line {
		display: block;
		height: 3px;
		background: var(--line);
	}
	.line i {
		display: block;
		background: var(--blue);
		height: 100%;
	}
	.bottom {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 3px;
		flex-wrap: wrap;
		font-size: 0.73rem;
		color: var(--muted);
	}
	.bottom b {
		color: var(--ink);
	}
	@media (max-width: 540px) {
		.home .value {
			display: none;
		}
	}
</style>
