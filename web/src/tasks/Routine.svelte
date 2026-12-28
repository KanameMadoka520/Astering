<script lang="ts">
	import { openView } from '../core/viewLoader'
	import { onNextPeriod, recordedAt, recordedBy, simpleDaily } from './periods'
	import { Repeat, Activity } from '@lucide/svelte'
	import type { Session } from '../core/session'
	import type { Card } from '../board/hierarchy'
	import type { BoardModel } from '../board/model.svelte'
	let {
		board,
		session,
		task,
		writable,
	}: { board: BoardModel; session: Session; task: Card; writable: boolean } = $props()
	let zh = $derived(board.props.lang === 'zh-CN')
	let open = $state(false)
	let r = $derived(task.routine)
	let available = $derived(!!r?.revision || writable)
	let daily = $derived(r && simpleDaily(r))
	let checked = $derived(r?.completed_period ?? r?.completed_today)
	let when = $derived(daily && checked && recordedAt(board.props.lang, r?.completed_at, r?.timezone))
	$effect(() =>
		onNextPeriod([[task]], () => {
			for (const queryKey of [
				['task', task.id],
				['routine', task.id],
				['routine-history', task.id],
			])
				void session.cache.invalidateQueries({ queryKey })
		}),
	)
</script>

{#if available}
	<div class="summary">
		<button class="ba-control" onclick={() => (open = true)}>
			{#if r?.enabled}<Activity size={16} />{r.paused
					? zh
						? '打卡已暂停'
						: 'Paused'
				: daily
					? checked
						? (zh ? '今天已打卡' : 'Checked in today')
						: (zh ? '今天尚未打卡' : 'Not checked in today')
					: zh
						? '本期打卡进度'
						: 'Period progress'}
				{#if !daily}<b>{r.current_amount ?? 0} / {r.target ?? 1} {r.unit ?? ''}</b>{/if}
			{:else}<Repeat size={16} />{zh ? '周期打卡' : 'Periodic check-ins'}{/if}
		</button>
		{#if r?.enabled}
			{#if !daily}<progress
				max={r.target || 1}
				value={r.current_amount || 0}
				aria-label={zh ? '本期打卡进度' : 'Period progress'}
			></progress>{/if}
			<button class="ba-control" onclick={() => (open = true)}>
				{zh ? '记录与设置' : 'History & settings'}
			</button>
			{#if when}
				<small class="recorded">
					<time datetime={r.completed_at}>{when}</time> · {r.timezone} · {recordedBy(zh, session.user.id, r.completed_by_id)}
				</small>
			{/if}
		{/if}
	</div>
	{#if open}
		{#await openView('tasks/RoutinePanel', () => import('./RoutinePanel.svelte'))}
			<span role="status">{zh ? '正在读取周期…' : 'Loading routine…'}</span>
		{:then part}
			<part.default {task} {session} {board} {writable} close={() => (open = false)} />
		{:catch}
			<button class="ba-control" onclick={() => (open = false)}>
				{zh ? '加载失败，关闭后重试' : 'Could not load. Close and retry.'}
			</button>
		{/await}
	{/if}
{/if}

<style>
	.summary {
		border-block: 1px solid var(--line);
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
		padding: 6px 0;
	}
	.summary button {
		max-width: 100%;
		white-space: normal;
		overflow-wrap: anywhere;
		flex-wrap: wrap;
	}
	progress {
		width: auto;
		flex: 1;
		min-width: 42px;
		height: 7px;
		accent-color: var(--blue);
	}
	.recorded {
		flex-basis: 100%;
	}
	@media (pointer: coarse) {
		.summary button {
			min-height: 44px;
		}
	}
</style>
