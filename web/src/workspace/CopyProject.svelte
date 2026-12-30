<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount, untrack } from 'svelte'
	import { Copy, Files, UsersRound, LockKeyhole } from '@lucide/svelte'
	import { projectsDuplicate } from '@sdk/sdk.gen'
	import { createQuery } from '@tanstack/svelte-query'
	import type { Project, Lang } from '../board/types'
	import { Failure, type Session } from '../core/session'
	import { projectIndex } from '../core/projects'
	import { projectURL, type Navigation } from '../core/navigation.svelte'
	import Modal from '../drive/Modal.svelte'
	import { copyAudience } from './copyAudience'
	let {
		session,
		lang,
		nav,
		project,
		close,
	}: { session: Session; lang: Lang; nav: Navigation; project: Project; close: () => void } = $props()
	const original = untrack(() => project)
	const projects = createQuery(() => projectIndex(session))
	let parents = $derived(
		(projects.data ?? []).filter((p) => (p.id ?? 0) > 0 && !p.is_archived && (p.max_permission ?? 0) >= 1),
	)
	let zh = $derived(lang === 'zh-CN')
	let parent = $state(0),
		shares = $state(false),
		busy = $state(false),
		warning = $state(''),
		unknown = $state(false)
	let destination = $derived(parents.find((p) => p.id === parent))
	const audience = createQuery(() => ({
		...copyAudience(session, original.id!, project.max_permission === 2),
		enabled: shares && project.id === original.id && !session.guest,
	}))
	let checking = $derived(shares && (audience.isPending || audience.isFetching))
	let canCopy = $derived(
		!busy &&
			!unknown &&
			!session.guest &&
			project.id === original.id &&
			(!parent || !!destination) &&
			!checking,
	)
	function formatCount(count: number) {
		return count.toLocaleString(lang)
	}
	onMount(() => nav.guard(() => !busy))
	async function copy() {
		if (!canCopy) return
		busy = true
		warning = ''
		try {
			const { data } = await projectsDuplicate({
				client: session.client,
				path: { projectid: original.id! },
				body: { parent_project_id: parent, duplicate_shares: shares },
				headers: original.updated ? { 'X-Astering-Project-Updated': original.updated } : undefined,
			})
			session.check()
			const created = data.duplicated_project
			if (!created?.id) throw Error()
			await session.cache.invalidateQueries({ queryKey: ['projects'] })
			for (const name of ['drive', 'history', 'upcoming', 'calendar-tasks', 'storage'])
				void session.cache.invalidateQueries({ queryKey: [name] })
			session.check()
			busy = false
			close()
			nav.go(projectURL(created, session.user.settings))
		} catch (e) {
			busy = false
			const status = e instanceof Failure ? e.status : 0
			unknown = !status || status >= 500
			if (unknown) {
				void session.cache.invalidateQueries({ queryKey: ['projects'] })
				warning = zh
					? '未能确认复制结果。请先返回项目目录检查是否已有副本，避免重复创建。'
					: 'Could not confirm the result. Check the directory for a copy before trying again.'
			} else if (status === 409) {
				warning = zh
					? '项目或附件刚刚发生了变化。请重新打开并核对，再复制。'
					: 'The project or its files changed. Reopen and review before copying.'
				void session.cache.invalidateQueries({ queryKey: ['projects'] })
			} else
				warning = zh
					? '未能完成复制，请检查项目权限及目标位置。'
					: 'Could not create the copy. Check project access and destination.'
		}
	}
</script>

<Modal
	title={localize('project.duplicate.title', zh ? '复制项目' : 'Duplicate project')}
	kicker="AST / COPY"
	{lang}
	{close}
	locked={busy}
>
	<div class="copy-panel">
		<strong>{original.title}</strong>
		<p>
			<Files size={16} />{zh
				? '复制当前项目的视图、任务、附件、背景和评论。子项目、历史版本和打卡记录留在原处。'
				: 'Copy this project’s views, tasks, files, background and comments. Subprojects, version history and check-in records stay with the original.'}
		</p>
		<label>
			{zh ? '副本位置' : 'Destination'}
			<select bind:value={parent} disabled={busy || unknown}>
				<option value={0}>{zh ? '顶层项目' : 'Top level'}</option>
				{#each parents as p (p.id)}<option value={p.id}>{p.title} · #{p.id}</option>{/each}
			</select>
		</label>
		<label class="line">
			<input type="checkbox" bind:checked={shares} disabled={busy || unknown} />{zh
				? '同时复制直接共享的成员、团队和链接'
				: 'Copy direct user, team and link shares'}
		</label>
		<div class="audience">
			{#if parent || shares}<UsersRound size={18} />{:else}<LockKeyhole size={18} />{/if}
			<div>
				{#if parent}<p>
						{zh
							? '上级项目的成员将按继承权限访问副本。'
							: 'Members will inherit access from the parent project.'}
					</p>{/if}
				{#if shares}
					<p>
						{zh
							? '副本会沿用提交时的直接授权。已有共享链接会生成新地址。'
							: 'The copy uses the direct shares in place when you submit. Existing share links get new addresses.'}
					</p>
					{#if checking}
						<p role="status">{zh ? '正在核对直接共享授权…' : 'Checking direct shares…'}</p>
					{:else if audience.isError}
						<p role="alert">
							{zh
								? '暂时无法核对共享数量。继续会复制原项目的直接授权。'
								: 'Could not verify the share counts. Continuing copies the original project’s direct shares.'}
						</p>
						<button class="action audience-retry" disabled={busy} onclick={() => void audience.refetch()}>
							{zh ? '重新核对' : 'Retry share check'}
						</button>
					{:else if audience.data}
						<dl
							class="share-counts"
							aria-label={zh ? '原项目的直接共享' : 'Direct shares of the original project'}
						>
							<div>
								<dt>{localize('admin.labels.users', zh ? '用户' : 'Users')}</dt>
								<dd>{formatCount(audience.data.users)}</dd>
							</div>
							<div>
								<dt>{localize('team.title', zh ? '团队' : 'Teams')}</dt>
								<dd>{formatCount(audience.data.teams)}</dd>
							</div>
							{#if audience.data.links !== undefined}
								<div>
									<dt>{zh ? '公开链接' : 'Public links'}</dt>
									<dd>{formatCount(audience.data.links)}</dd>
								</div>
							{/if}
						</dl>
						{#if audience.data.linksEnabled && audience.data.links === undefined}
							<p>
								{zh
									? '公开链接数量仅项目管理员可查看。'
									: 'Only project admins can see the public link count.'}
							</p>
						{:else if !audience.data.linksEnabled}
							<p>{zh ? '当前站点已停用公开链接。' : 'Public links are disabled on this site.'}</p>
						{/if}
					{/if}
				{:else if !parent}<p>
						{zh ? '生成仅你可见的独立副本。' : 'Only you will have access to the copy.'}
					</p>{/if}
				<p>
					{zh
						? '只保留能访问副本的任务负责人。文件副本会占用额外空间。'
						: 'Only assignees with access are retained. Copied files use additional storage.'}
				</p>
			</div>
		</div>
		{#if busy}<div role="status">
				{zh ? '正在复制任务和文件，请稍候…' : 'Copying tasks and files…'}<progress></progress>
			</div>{/if}
		{#if warning}<p role="alert">{warning}</p>{/if}
	</div>
	{#snippet footer()}
		<button class="action" disabled={busy} onclick={close}>
			{localize('misc.close', zh ? '关闭' : 'Close')}
		</button>
		{#if unknown}<button
				class="action solid"
				onclick={() => {
					close()
					nav.go('/projects')
				}}
			>
				{zh ? '核对项目' : 'Check projects'}
			</button>
		{:else}<button class="action solid" onclick={copy} disabled={!canCopy}>
				<Copy size={16} />{shares
					? zh
						? '创建共享副本'
						: 'Create shared copy'
					: zh
						? '创建副本'
						: 'Create copy'}
			</button>{/if}
	{/snippet}
</Modal>

<style>
	.copy-panel {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 14px;
		overflow-wrap: anywhere;
		line-height: 1.55;
	}
	strong {
		font-size: 1.1rem;
	}
	p {
		margin: 0;
		font-size: 0.9rem;
	}
	label {
		display: grid;
		gap: 6px;
		min-width: 0;
		font-weight: 550;
		font-size: 0.9rem;
	}
	select {
		width: 100%;
		min-width: 0;
		color: inherit;
		background: var(--surface);
		font-size: 1rem;
		padding: 8px;
		border: 1px solid var(--line);
	}
	.line,
	.audience {
		display: flex;
		gap: 8px;
		align-items: flex-start;
	}
	.line input {
		margin-top: 5px;
	}
	.audience {
		padding: 10px;
		background: var(--paper);
		border-inline-start: 3px solid var(--accent);
	}
	.audience div {
		display: grid;
		gap: 5px;
	}
	.share-counts {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(76px, 100%), 1fr));
		gap: 6px;
		margin: 4px 0;
	}
	.share-counts div {
		background: var(--surface);
		padding: 6px 8px;
		gap: 2px;
	}
	.share-counts dt {
		font-size: 0.8rem;
		color: var(--muted);
	}
	.share-counts dd {
		margin: 0;
		font-family: var(--mono);
		font-weight: 600;
	}
	.audience-retry {
		justify-self: start;
	}
	.copy-panel :global(svg) {
		display: inline-block;
		vertical-align: middle;
		margin-inline-end: 4px;
		flex-shrink: 0;
	}
	[role='alert'] {
		color: var(--error);
	}
	progress {
		width: 100%;
	}
	@media (min-width: 37rem) and (max-height: 460px) {
		/* Keep the audience and file cost beside the controls on short screens. */
		.copy-panel {
			grid-template-columns: repeat(2, minmax(0, 1fr));
			gap: 8px 14px;
			line-height: 1.4;
		}
		.copy-panel > :is(strong, p, [role='status']) {
			grid-column: 1 / -1;
		}
		.copy-panel > label {
			align-self: start;
		}
		.audience {
			grid-area: 3 / 2 / 5 / 3;
			padding: 8px;
			align-items: start;
		}
		.line {
			min-height: 44px;
		}
	}
</style>
