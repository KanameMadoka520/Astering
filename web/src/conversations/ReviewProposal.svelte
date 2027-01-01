<script lang="ts">
	import type { Conversation, Operation } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import { attachFilesTool, fields, filesPlan, type Level } from './receipts'
	import { localize } from '../i18n/messages.svelte'
	import { wellnessAttachmentIds } from './wellnessChanges'
	import { sourceImages } from './delegation'
	import Attachment from './Attachment.svelte'
	import type { BoardProposal } from './boardProposal'
	import type { renameReview } from './renameReview'
	import { assignmentPlan, wellnessPlan, type deletionPlan } from './evidence'
	import WellnessSummary from './WellnessSummary.svelte'
	import ImageReview from './ImageReview.svelte'
	import ChangeReview from './ChangeReview.svelte'
	import RenameReview from './RenameReview.svelte'
	import BoardReview from './BoardReview.svelte'
	import VersionReview from './VersionReview.svelte'

	let {
		session,
		chat,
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
		chat: Conversation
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
	let wellness = $derived(wellnessPlan(operation))
	const assignment = $derived(assignmentPlan(operation))
	let nativeFiles = $derived(!operation.external && operation.tool === attachFilesTool)
	let filePreview = $derived(filesPlan(operation))
	let rawOpen = $state(false)
	let photos = $derived.by(() => {
		if (!wellness?.after || !('attached' in wellness.after) || !wellness.after.attached) return []
		const ids = wellnessAttachmentIds(fields(operation.arguments)) ?? []
		const sources = sourceImages({ turns: chat.turns })
		return ids.map((id) => ({ id, file: sources.get(id)?.file }))
	})
	function pretty(value?: string) {
		if (!value) return '—'
		try {
			return JSON.stringify(
				JSON.parse(value),
				(key, field) => {
					if (wellness && key === 'attachment_ids' && Array.isArray(field))
						return field.map(() => (zh ? '对话照片' : 'Chat photo'))
					if (typeof field !== 'string') return field
					if (wellness && key === 'attachment_id') return zh ? '对话照片' : 'Chat photo'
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
{#if wellness}
	<section data-wellness-review>
		{#if edited !== operation.arguments}
			<p role="status">
				{zh ? '参数已修改，请更新预览后核对打卡。' : 'Update the preview to check the edited log.'}
			</p>
		{:else}
			{#if wellness.before}
				<strong>{wellness.deleting ? (zh ? '将删除' : 'To delete') : zh ? '修改前' : 'Before'}</strong>
				<WellnessSummary log={wellness.before} {zh} />
			{/if}
			{#if wellness.after}
				<strong>{wellness.before ? (zh ? '修改后' : 'After') : zh ? '将记录' : 'To log'}</strong>
				<WellnessSummary log={wellness.after} {zh} />
				{#if photos.some((photo) => photo.file)}
					<div class="ar-files">
						{#each photos as photo (photo.id)}
							{#if photo.file && chat.id}<Attachment {session} {zh} id={chat.id} file={photo.file} />{/if}
						{/each}
					</div>
				{/if}
				{#if photos.some((photo) => !photo.file)}
					<small>
						{zh
							? '有照片不在当前对话片段中，请先核对原图。'
							: 'Some photos are outside the visible history. Check the originals before approving.'}
					</small>
				{/if}
			{/if}
			{#if wellness.deleting}
				<p class="ar-warning">
					{wellness.sleep
						? zh
							? '删除后无法撤销。'
							: 'Deletion cannot be undone.'
						: zh
							? '这条打卡及其照片、评论会一并删除，无法撤销。'
							: 'This log, its photos and comments will be permanently deleted.'}
				</p>
			{:else}
				<small>
					{wellness.sleep
						? zh
							? '睡眠记录仅自己可见，按醒来日期归档。'
							: 'Sleep stays private and is logged on the wake date.'
						: zh
							? '餐饮记录和照片沿用你的分享设置，已授权的好友可以查看。'
							: 'Your sharing settings apply. People you share with can see food and water logs and photos.'}
				</small>
			{/if}
		{/if}
	</section>
{:else if assignment}
	{#if edited !== operation.arguments}
		<p role="status">{zh ? '请更新预览，再核对负责人。' : 'Update the preview to verify the assignee.'}</p>
	{:else}
		<section data-assignment-review>
			<strong>#{assignment.task} · <bdi>{assignment.title}</bdi></strong>
			<p>
				{assignment.remove ? (zh ? '移除负责人' : 'Remove assignee') : zh ? '指派给' : 'Assign to'}
				<bdi>@{assignment.username}</bdi> · #{assignment.user}
			</p>
			<small>
				{zh
					? '对方可能会收到通知。变更负责人会保留原有的项目和附件权限。'
					: 'The member may be notified. Project and attachment permissions stay the same.'}
			</small>
		</section>
	{/if}
{:else if rename && edited === operation.arguments}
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
{#if nativeFiles && !filePreview}
	<p class="ar-warning" role="alert">
		{localize(
			'aronaFiles.invalidPreview',
			zh ? '无法核对待共享的文件。' : 'Could not verify the files to be shared.',
		)}
	</p>
{/if}
{#if board || rename || grant || deletion || wellness || nativeFiles || assignment}
	<details bind:open={rawOpen}>
		<summary>{zh ? '查看原始内容或编辑参数' : 'Review raw changes or edit arguments'}</summary>
		<p><code>{operation.tool}</code></p>
		{#if rawOpen || !wellness}{@render snapshots()}{/if}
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
		<button
			class="action solid"
			disabled={lock || (nativeFiles && !filePreview && !recheck)}
			onclick={() => decide('approve')}
		>
			{recheck ? (zh ? '重新生成预览' : 'Refresh preview') : zh ? '批准执行' : 'Approve'}
		</button>
	{/if}
</div>
