<script lang="ts">
	import type { Operation } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import type { Level } from './receipts'
	import type { BoardProposal } from './boardProposal'
	import type { renameReview } from './renameReview'
	import type { deletionPlan } from './evidence'
	import ImageReview from './ImageReview.svelte'
	import ChangeReview from './ChangeReview.svelte'
	import RenameReview from './RenameReview.svelte'
	import BoardReview from './BoardReview.svelte'
	import VersionReview from './VersionReview.svelte'

	let {
		session,
		operation,
		zh,
		lock,
		board,
		rename,
		deletion,
		grant,
		accessDraft,
		onaccess,
		decide,
		recheck,
		edited = $bindable(),
	}: {
		session: Session
		operation: Operation
		zh: boolean
		lock: boolean
		board?: BoardProposal
		rename?: ReturnType<typeof renameReview>
		deletion?: ReturnType<typeof deletionPlan>
		grant: boolean
		accessDraft?: Level
		onaccess?: (level: Level) => void
		decide: (decision: 'reject' | 'approve' | 'edit') => void
		recheck: boolean
		edited: string
	} = $props()
	function pretty(value?: string) {
		if (!value) return '—'
		try {
			return JSON.stringify(
				JSON.parse(value),
				(key, field) => {
					if (typeof field !== 'string') return field
					if (key === 'preview_jpeg') return '[JPEG]'
					if (key === 'preview_gif') return '[GIF]'
					return field
				},
				2,
			)
		} catch {
			return value
		}
	}
</script>

{#if !operation.external && (operation.tool === 'save_project_version' || operation.tool === 'restore_project_version')}
	{#key operation.id}
		<VersionReview {session} {operation} {zh} dirty={edited !== operation.arguments} />
	{/key}
{/if}
{#if deletion && edited !== operation.arguments}
	<p role="status">
		{zh ? '更新预览后核对任务将移往哪里。' : 'Update the preview to verify where tasks will move.'}
	</p>
{:else if deletion}
	<p class="ar-warning">
		{zh ? '将移除栏目' : 'Remove column'} <strong>{deletion.title}</strong> · {deletion.count}
		{zh ? '项任务将保留并移至' : 'tasks will be kept and moved to'} <strong>{deletion.to}</strong>{zh
			? '。'
			: '.'}
		{#if deletion.clear}{zh
				? '同时清除该栏目的默认或完成标记。'
				: 'This also clears its default or Done status.'}{/if}
	</p>
{/if}
{#if rename && edited === operation.arguments}
	<RenameReview plan={rename} {zh} />
{:else}
	<ChangeReview
		{operation}
		{zh}
		dirty={edited !== operation.arguments}
		{accessDraft}
		{onaccess}
		locked={lock}
	/>
{/if}
<ImageReview {operation} {zh} dirty={edited !== operation.arguments} />
{#if board}
	{#if edited !== operation.arguments}
		<p role="status">
			{zh
				? '参数已修改，请更新预览后核对影响范围。'
				: 'Update the preview to verify the changes to the board.'}
		</p>
	{:else}
		<BoardReview plan={board} {zh} />
	{/if}
{/if}
{#snippet snapshots()}
	<strong>{zh ? '修改前' : 'Before'}</strong>
	<pre>{pretty(operation.before)}</pre>
	<strong>{zh ? '修改后' : 'After'}</strong>
	<pre>{pretty(operation.after)}</pre>
	<label>
		{zh ? '工具参数' : 'Arguments'}<textarea rows="4" bind:value={edited} readonly={lock}></textarea>
	</label>
{/snippet}
{#if board || rename || grant || deletion}
	<details>
		<summary>{zh ? '查看原始内容或编辑参数' : 'Review raw changes or edit arguments'}</summary>
		<p><code>{operation.tool}</code></p>
		{@render snapshots()}
	</details>
{:else}
	<p><code>{operation.tool}</code></p>
	{@render snapshots()}
{/if}
<div class="ar-line ar-review-actions">
	<button class="action" disabled={lock} onclick={() => decide('reject')}>
		{zh ? '拒绝' : 'Reject'}
	</button>
	{#if edited !== operation.arguments}
		<button class="action" disabled={lock} onclick={() => decide('edit')}>
			{zh ? '更新预览' : 'Update preview'}
		</button>
	{:else}
		<button class="action solid" disabled={lock} onclick={() => decide('approve')}>
			{recheck ? (zh ? '重新生成预览' : 'Refresh preview') : zh ? '批准执行' : 'Approve'}
		</button>
	{/if}
</div>
