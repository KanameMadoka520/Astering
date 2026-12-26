<script lang="ts">
	import { untrack } from 'svelte'
	import type { Session } from '../core/session'
	import type { Project, Lang } from '../board/types'
	import type { Clock } from '../views/schedule'
	import Modal from '../drive/Modal.svelte'
	import { defaults, range, link, parse, type Filters } from './model'
	import Find from './Find.svelte'
	let {
		session,
		lang,
		projects,
		clock,
		filters,
		labels,
		close,
	}: {
		session: Session
		lang: Lang
		projects: Project[]
		clock: Clock
		filters: Filters
		labels: Map<number, string>
		close: (next?: Filters) => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let value = $state(untrack(() => ({ ...filters, page: 1 })))
	let title = $state(untrack(() => labels.get(value.task) || ''))
	let valid = $derived(!!parse(new URL(link(value), location.origin).searchParams))
	function pick(days: number) {
		Object.assign(
			value,
			days === 1
				? { from: 'now/d', to: 'now/d+1d' }
				: range(days, clock.local(new Date().toISOString()).slice(0, 10)),
		)
	}
</script>

<Modal {lang} title={zh ? '筛选工时' : 'Filter time'} kicker={clock.zone} close={() => close()}>
	<div class="integration-form">
		<div class="period">
			{#each [1, 7, 30, 0] as days, i}<button class="action frame" onclick={() => pick(days)}>
					{zh
						? ['今天', '近 7 天', '近 30 天', '不限日期'][i]
						: ['Today', 'Last 7 days', 'Last 30 days', 'All dates'][i]}
				</button>{/each}
		</div>
		<div class="pair">
			<label class="field">
				{zh ? '开始于（含）' : 'From, inclusive'}<input
					type="text"
					bind:value={value.from}
					autocapitalize="off"
					placeholder="YYYY-MM-DD"
				/>
			</label>
			<label class="field">
				{zh ? '早于（不含）' : 'To, exclusive'}<input
					type="text"
					bind:value={value.to}
					autocapitalize="off"
					placeholder="YYYY-MM-DD"
				/>
			</label>
		</div>
		<p class="hint">
			{zh
				? '按工时开始时间筛选。可填日期或相对时间，例如 now/d 表示本地今日零点。'
				: 'Filters by start time. Enter a date or use now/d for local midnight.'}
		</p>
		<label class="field">
			{zh ? '所属项目（含项目内任务）' : 'Project (including its tasks)'}
			<select value={value.project} onchange={(e) => (value.project = Number(e.currentTarget.value))}>
				<option value="0">{zh ? '所有可见项目' : 'All visible projects'}</option>
				{#each projects as item (item.id)}<option value={item.id}>#{item.id} · {item.title}</option>{/each}
			</select>
		</label>
		<Find
			{session}
			{zh}
			label={zh ? '筛选任务' : 'Filter tasks'}
			value={value.task ? '#' + value.task + ' ' + title : ''}
			choose={(id, name) => {
				value.task = id
				title = name
			}}
		/>
		<Find
			{session}
			{zh}
			kind="user"
			label={zh ? '筛选成员' : 'Filter people'}
			value={value.user}
			choose={(_, name) => (value.user = name)}
		/>
		<button class="action frame" onclick={() => (value.user = session.user.username ?? '')}>
			{zh ? '只看自己的工时' : 'Only my entries'}
		</button>
		<label class="field">
			{zh ? '搜索备注' : 'Search comments'}<input type="search" bind:value={value.q} autocomplete="off" />
		</label>
		{#if !valid}<p class="issue">{zh ? '输入有效时间范围。' : 'Enter a valid date range.'}</p>{/if}
	</div>
	{#snippet footer()}
		<button class="action frame" onclick={() => close(defaults())}>
			{zh ? '重置为今天' : 'Reset to today'}
		</button>
		<button class="action solid" disabled={!valid} onclick={() => close(value)}>
			{zh ? '应用筛选' : 'Apply filters'}
		</button>
	{/snippet}
</Modal>

<style>
	.period {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
</style>
