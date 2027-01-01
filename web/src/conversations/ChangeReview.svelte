<script lang="ts">
	import type { Operation } from '@sdk/types.gen'
	import { grantPlan, taskPlan } from './evidence'
	import { filesPlan, type Level } from './receipts'
	import { size } from './format'
	import { localize } from '../i18n/messages.svelte'
	let {
		operation,
		zh,
		dirty,
		accessDraft,
		onaccess,
		locked,
	}: {
		operation: Operation
		zh: boolean
		dirty: boolean
		accessDraft?: Level
		onaccess?: (level: Level) => void
		locked: boolean
	} = $props()
	let grant = $derived(grantPlan(operation)),
		tasks = $derived(taskPlan(operation)),
		files = $derived(filesPlan(operation))
	const fields: Record<string, string> = {
		title: '标题',
		description: '描述',
		priority: '优先级',
		hex_color: '颜色',
		percent_done: '进度',
		done: '完成',
		start_date: '开始',
		end_date: '结束',
		due_date: '截止',
		all_day: '全天',
		all_day_start: '全天开始',
		all_day_end: '全天结束',
		repeat_after: '重复间隔',
		repeat_mode: '重复方式',
		reminders: '提醒',
		cover_image_attachment_id: '封面',
		is_favorite: '收藏',
	}
	function level(raw: string) {
		const words: Record<string, string> = zh
			? { none: '无', read: '可查看', write: '可编辑', admin: '可管理' }
			: { none: 'None', read: 'Read', write: 'Edit', admin: 'Admin' }
		return words[raw]
	}
</script>

{#if (grant || tasks || files) && dirty && !accessDraft}
	<p role="status">
		{zh ? '参数已修改，请更新预览后核对影响范围。' : 'Update the preview to check the impact of your edits.'}
	</p>
{:else if grant}
	<section>
		<strong>{zh ? '项目共享' : 'Project access'} · #{grant.projectId} <bdi>{grant.project}</bdi></strong>
		<p><bdi>{grant.name}</bdi> <bdi>@{grant.user}</bdi> · #{grant.userId}</p>
		<p>
			{zh ? '直接权限' : 'Direct grant'} <strong>{level(grant.prior)} → {level(grant.desired)}</strong> · {zh
				? '当前实际权限'
				: 'Current access'}
			{level(grant.effective)}
		</p>
		{#if onaccess}
			<label>
				{zh ? '拟授予直接权限' : 'Proposed direct grant'}
				<select
					disabled={locked}
					value={accessDraft ?? grant.desired}
					onchange={(event) => onaccess?.(event.currentTarget.value as Level)}
				>
					<option value="read">{level('read')}</option>
					<option value="write">{level('write')}</option>
					<option value="admin">{level('admin')}</option>
				</select>
			</label>
		{/if}
		{#if dirty}
			<p role="status">
				{zh ? '更新预览后核对新的授权。' : 'Update the preview to verify the new grant.'}
			</p>
		{/if}
		{#if grant.count}<p>{zh ? '同时影响下级项目' : 'Subprojects affected'} · {grant.count}</p>{/if}
		{#if grant.desired === 'none'}
			<p>
				{zh
					? '仅移除直接授权。团队和上级项目授予的权限仍有效。'
					: 'Removes this direct grant only. Team and parent access can still apply.'}
			</p>
		{:else if grant.desired === 'admin'}
			<p class="ar-warning">
				{zh
					? '管理员可更改项目权限，请核对账号。'
					: 'Admins can change who has access. Check this account carefully.'}
			</p>
		{/if}
		{#if grant.notify}<p>{zh ? '对方可能会收到共享通知。' : 'The recipient may be notified.'}</p>{/if}
	</section>
{:else if files}
	<section data-task-file-review>
		<strong>#{files.task} · <bdi>{files.title}</bdi></strong>
		<small>{localize('project.title', zh ? '项目' : 'Project')} #{files.project}</small>
		<p>
			{localize(
				'aronaFiles.taskReaders',
				zh
					? '能查看这项任务的人都可以下载附件。文件仍归原网盘账户所有。'
					: 'Anyone who can view this task can download its attachments. The originals stay in the owner’s Drive.',
			)}
		</p>
		<ul>
			{#each files.rows as row (row.id)}
				<li>
					<bdi>{row.name}</bdi> · {size(row.size)} · <bdi>{row.mime.split(';')[0]}</bdi>
					{#if row.existing}
						· {localize('aronaFiles.alreadyAttached', zh ? '已在任务中' : 'Already on task')}
					{/if}
				</li>
			{/each}
		</ul>
	</section>
{:else if tasks}
	<section>
		<strong>
			{tasks.remove ? (zh ? '删除任务' : 'Delete task') : zh ? '核对任务变更' : 'Review task changes'} · {tasks
				.rows.length}
		</strong>
		{#if tasks.move}<p class="ar-warning">
				{zh
					? '跨项目移动将重置看板位置，新项目成员可看到该任务及附件。'
					: 'A move resets board positions. Members of the destination project can see the task and attachments.'}
			</p>{/if}
		{#each tasks.rows as row (row.id)}
			<article>
				<strong>#{row.id} · <bdi>{row.title}</bdi></strong>
				<p>
					<bdi>{row.project}</bdi>{#if row.target}
						→ <bdi>{row.target}</bdi>{/if}
				</p>
				{#each row.changes as c (c.field)}
					<p>
						<b>{zh ? (fields[c.field] ?? c.field) : c.field.replaceAll('_', ' ')}</b> · <bdi>{c.before}</bdi>
						→ <bdi>{c.after}</bdi>
					</p>
				{/each}
			</article>
		{/each}
	</section>
{/if}

<style>
	section {
		border-inline-start: 3px solid var(--blue);
		background: var(--paper);
		padding: 10px 12px;
		overflow-wrap: anywhere;
	}
	article {
		border-top: 1px solid var(--line);
		margin-top: 8px;
		padding-top: 8px;
	}
	p {
		margin: 4px 0;
		line-height: 1.55;
	}
	label {
		display: grid;
		gap: 4px;
		margin-block: 8px;
	}
	select {
		min-height: 44px;
		padding: 6px 8px;
		font: inherit;
		color: var(--ink);
		background: var(--surface);
		border: 1px solid var(--line);
	}
</style>
