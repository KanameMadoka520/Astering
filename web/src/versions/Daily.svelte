<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { AlarmClock, ChevronDown, RefreshCw } from '@lucide/svelte'
	import { formatDate } from '../drive/model'
	import { zoneFor } from '../history/dates'
	import { scheduled, schedule, errorText } from './service'
	import type { Context } from './model'
	let { nav, session, lang, project }: Context = $props()
	let zh = $derived(lang === 'zh-CN')
	const current = createQuery(() => scheduled(session, project.id!))
	let value = $derived(current.data)
	let busy = $state(false),
		fault = $state('')
	let enabled = $derived(value?.enabled)
	let toggleAvailable = $derived(!project.is_archived || enabled === true)
	let zone = $derived(zoneFor(value?.time_zone))
	let status = $derived(
		current.isError
			? zh
				? '读取失败'
				: 'Unavailable'
			: !value
				? zh
					? '读取中…'
					: 'Loading…'
				: !enabled
					? zh
						? '已关闭'
						: 'Off'
					: project.is_archived
						? zh
							? '归档期间暂停'
							: 'Paused while archived'
						: zh
							? '已开启'
							: 'On',
	)
	$effect(() => nav.guard(() => !busy))
	async function toggle() {
		if (busy || !value || current.isFetching || current.isError || !toggleAvailable) return
		busy = true
		fault = ''
		try {
			await schedule(session, project.id!, !enabled)
		} catch (e) {
			fault = errorText(e, zh)
			void current.refetch()
		} finally {
			busy = false
		}
	}
</script>

<details class="daily">
	<summary>
		<AlarmClock size={17} />{zh ? '每日自动保存' : 'Daily snapshots'}<span>{status}</span><ChevronDown
			size={16}
		/>
	</summary>
	{#if value && !current.isError}
		<div class="row">
			<div>
				<p>
					{zh
						? '每天 03:00（' +
							zone +
							'）检查本项目，只有内容发生变化才创建自动版本，最多保留最近 30 个。手动版本和恢复保护版本单独保留。'
						: 'Checked daily at 03:00 in ' +
							zone +
							'. Only changes are saved. The latest 30 daily snapshots are retained separately from manual and restore snapshots.'}
				</p>
				{#if enabled && !project.is_archived && value.next_run_at}<p>
						{zh ? '下次计划检查' : 'Next scheduled check'} · {formatDate(value.next_run_at, lang, zone, true)}
						{zone}
					</p>{/if}
			</div>
			{#if toggleAvailable}
				<button class="action frame" disabled={busy || current.isFetching} onclick={toggle}>
					{busy
						? localize('misc.saving', zh
							? '保存中…'
							: 'Saving…')
						: enabled
							? zh
								? '关闭每日保存'
								: 'Disable daily snapshots'
							: zh
								? '开启每日保存'
								: 'Enable daily snapshots'}
				</button>
			{:else}
				<p class="hint">
					{zh ? '取消归档后可以开启每日保存。' : 'Unarchive this project to enable daily snapshots.'}
				</p>
			{/if}
		</div>
	{:else if current.isError}<button class="action frame" onclick={() => current.refetch()}>
			<RefreshCw size={14} />{zh ? '重新读取' : 'Retry'}
		</button>{/if}
	{#if fault}<p role="alert" class="critical">{fault}</p>{/if}
</details>

<style>
	.daily {
		border-block-end: 1px solid var(--line);
		margin-block-end: 13px;
		font-size: 0.86rem;
	}
	summary {
		display: flex;
		align-items: center;
		gap: 8px;
		cursor: pointer;
		min-height: 44px;
		font-weight: 600;
		flex-wrap: wrap;
	}
	summary span {
		color: var(--muted);
		font-weight: 500;
		margin-inline-start: auto;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 10px;
		justify-content: space-between;
		flex-wrap: wrap;
		padding: 6px 0 15px;
	}
	.row > div {
		flex: 1 1 270px;
		line-height: 1.55;
	}
	.row p {
		margin: 0;
	}
	.row p + p {
		margin-top: 5px;
		color: var(--blue);
	}
</style>
