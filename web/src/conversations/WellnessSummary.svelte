<script lang="ts">
	import { label } from '../wellness/model'
	import type { WellnessLog } from './wellnessChanges'
	let { log, zh }: { log: WellnessLog; zh: boolean } = $props()
	const sleep = {
		night: ['夜间睡眠', 'Night sleep'],
		nap: ['小睡', 'Nap'],
		other: ['其他睡眠', 'Other sleep'],
	}
</script>

<div class="log">
	{#if 'start' in log}
		<b>{sleep[log.kind][zh ? 0 : 1]}</b>
		{log.start.replace('T', ' ')} → {log.end.replace('T', ' ')}
		{#if log.minutes}
			· {log.minutes} {zh ? '分钟' : 'min'}{/if}
		{#if log.quality}
			· {zh ? '睡眠质量' : 'Quality'} {log.quality}/5{/if}
	{:else}
		<b>{label(log.kind, zh)}</b>
		{log.time ? log.time.replace('T', ' ') : log.day + (zh ? ' 执行时的当前时间' : ' at the time of saving')}
		{#if log.time && !log.time.startsWith(log.day)}
			· {zh ? '归档日期' : 'Logged on'} {log.day}
		{/if}
		{#if log.kcal}
			· {log.kcal} kcal{/if}
		{#if log.ml}
			· {log.kind !== 'water' ? (zh ? '另记饮水' : 'Also log water') : ''} {log.ml} mL{/if}
		{#if log.photo}
			· {log.attached
				? zh
					? '附上对话照片'
					: 'Attach chat photos'
				: zh
					? '含照片'
					: 'With photos'}{#if log.photos > 1}
				· {zh ? `${log.photos} 张照片` : `${log.photos} photos`}
			{/if}
		{:else if log.kind !== 'water'}
			· {zh ? '无照片' : 'No photo'}{/if}
	{/if}
	{#if log.description}<bdi>{log.description}</bdi>{/if}
</div>

<style>
	.log {
		line-height: 1.6;
		overflow-wrap: anywhere;
		margin-block: 0.3rem;
	}
	b {
		margin-inline-end: 0.38rem;
	}
	bdi {
		display: block;
		white-space: pre-wrap;
	}
</style>
