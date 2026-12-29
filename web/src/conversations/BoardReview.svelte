<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import type { BoardProposal } from './boardProposal'
	import { filterID } from '../filters/model'
	let { plan, zh }: { plan: BoardProposal; zh: boolean } = $props()
	let item = $derived(plan.change)
	function limit(value: number) {
		return value || (zh ? '不限' : 'Unlimited')
	}
	const moveText = {
		unchanged: ['任务已在这一列，完成状态不变。', 'The task is already here. Its status stays the same.'],
		complete: [
			'移入后标记为完成，其他看板上的这项任务也会更新。',
			'Moving here marks the task done across its boards.',
		],
		reopen: ['移出完成列后，这项任务会重新打开。', 'Moving out of the Done column reopens this task.'],
		advance: [
			'重复任务将推进到下一期，清单重置，任务保持未完成。',
			'This recurring task advances to its next date. Its checklist resets and the task remains open.',
		],
		move: ['仅移动栏目，完成状态不变。', 'Only the column changes. Completion stays the same.'],
	}
</script>

<section class="ar-board-review" aria-label={zh ? '看板变更范围' : 'Board changes'}>
	<header>
		<span>
			{plan.project < 0 ? (zh ? '个人筛选' : 'Personal filter') : localize('task.attributes.project', zh ? '项目' : 'Project')} #{plan.project < 0
				? filterID(plan.project)
				: plan.project}
		</span>
		<span>{zh ? '视图' : 'View'} #{plan.view}</span>
		{#if item.kind === 'order' && item.bucket}<span>{zh ? '栏目' : 'Column'} #{item.bucket}</span>{/if}
	</header>
	{#if item.kind === 'order'}
		<strong>{zh ? '手动排序' : 'Manual order'} · {item.rows.length}</strong>
		<p>
			{zh
				? '按调整后的顺序列出选中任务。序号是所在视图或栏目中的位置。'
				: 'Selected tasks in their proposed order. Ranks refer to this view or column.'}
		</p>
		<div class="ar-sequence">
			<table>
				<thead>
					<tr><th>{zh ? '原位' : 'Old'}</th><th>{zh ? '新位' : 'New'}</th><th>{zh ? '任务' : 'Task'}</th></tr>
				</thead>
				<tbody>
					{#each item.rows as row (row.id)}
						<tr>
							<td>{row.was}</td><td><strong>{row.now}</strong></td><td>#{row.id} <bdi>{row.title}</bdi></td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		<p>
			{zh
				? '不会修改日期、完成状态或其他人的排序偏好。'
				: 'Dates, completion and other people’s sorting preferences stay the same.'}
		</p>
	{:else if item.kind === 'move'}
		<strong><bdi>{item.task}</bdi></strong>
		{#if plan.project < 0}<p>{zh ? '任务所属项目' : 'Source project'} #{item.source}</p>{/if}
		<p><bdi>{item.from || '—'}</bdi> → <bdi>{item.to}</bdi></p>
		<p class={['advance', 'complete', 'reopen'].includes(item.effect) ? 'ar-warning' : ''}>
			{moveText[item.effect][zh ? 0 : 1]}
		</p>
		{#if item.effect === 'advance'}<p>
				{zh ? '下期任务所在栏目' : 'Next occurrence in'} <strong><bdi>{item.target}</bdi></strong>
			</p>{/if}
		{#if item.otherBoards}
			<p class="ar-warning">
				{#if item.effect === 'advance'}
					{zh
						? `这个项目的另外 ${item.otherBoards} 个看板也会按各自的重复规则移动这张卡片。`
						: `This task will also move according to its recurrence rules on ${item.otherBoards} other ${item.otherBoards === 1 ? 'board' : 'boards'} in this project.`}
				{:else}
					{zh
						? `这张卡片也会移入这个项目另外 ${item.otherBoards} 个看板的完成列。`
						: `This task will also move to Done on ${item.otherBoards} other ${item.otherBoards === 1 ? 'board' : 'boards'} in this project.`}
				{/if}
			</p>
		{/if}
	{:else if item.kind === 'links'}
		<strong>{zh ? '调整看板规则' : 'Board rules'}</strong>
		<p>
			{zh ? '默认列' : 'Default'} · <bdi>{item.oldDefault || '—'}</bdi> → <bdi>{item.nextDefault || '—'}</bdi>
		</p>
		<p>{zh ? '完成列' : 'Done'} · <bdi>{item.oldDone || '—'}</bdi> → <bdi>{item.nextDone || '—'}</bdi></p>
	{:else if item.kind === 'repeat'}
		<strong><bdi>{item.task}</bdi></strong>
		<p>
			{zh ? '下次重复时' : 'On recurrence'} · {#if item.mode === 'keep'}{zh
					? '尽量留在当前列'
					: 'Keep in the current column if possible'}{:else if item.mode === 'default'}{zh
					? '按看板默认规则返回'
					: 'Follow the board’s return rule'}{:else}<bdi>{item.to}</bdi>{/if}
		</p>
	{:else}
		<strong>
			{item.kind === 'create' ? (zh ? '新建栏目' : 'New column') : zh ? '修改栏目' : 'Edit column'}
		</strong>
		<p>
			{#if item.kind === 'update'}<bdi>{item.oldTitle}</bdi> →
			{/if}<bdi>{item.title}</bdi>
		</p>
		<p>
			{zh ? '第几列' : 'Column position'} · {#if item.kind === 'update'}{item.oldOrder} →
			{/if}{item.order}
		</p>
		<p>
			{zh ? '任务上限' : 'Task limit'} · {#if item.kind === 'update'}{limit(item.oldLimit)} →
			{/if}{limit(item.limit)}
		</p>
		{#if item.kind === 'update' && item.limit > 0 && item.count > item.limit}
			<p class="ar-warning">
				{zh
					? '已有任务超出新上限，腾出空位前无法继续移入。'
					: 'Existing tasks exceed the proposed limit. Make space before moving more tasks here.'}
				{item.count} / {item.limit}
			</p>
		{/if}
	{/if}
</section>

<style>
	section {
		flex-shrink: 0;
		border-inline-start: 3px solid var(--blue);
		background: var(--paper);
		padding: 10px 12px;
		overflow-wrap: anywhere;
		line-height: 1.55;
	}
	header {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 12px;
		color: var(--blue);
		font: 0.85rem/1.45 var(--mono);
		margin-bottom: 6px;
	}
	p {
		margin: 5px 0;
	}
	.ar-sequence {
		overflow: auto;
		max-height: min(38dvh, 26rem);
		overscroll-behavior: contain;
		border-block: 1px solid var(--line);
	}
	table {
		width: 100%;
		border-spacing: 0;
	}
	th,
	td {
		padding: 4px 6px;
		text-align: left;
		vertical-align: top;
	}
	th {
		white-space: nowrap;
		position: sticky;
		top: 0;
		background: var(--paper);
		border-bottom: 1px solid var(--line);
	}
	th:first-child,
	td:first-child {
		padding-left: 0;
	}
	td:nth-child(2) {
		color: var(--blue);
	}
	td:nth-child(-n + 2) {
		font-variant-numeric: tabular-nums;
		width: 12%;
		white-space: nowrap;
	}
	td:last-child {
		overflow-wrap: anywhere;
	}
</style>
