<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { shortcut } from '../board/shortcut'
	import { refreshTaskLists } from '../filters/access'
	import { possibleAssignees } from './reader'
	import OnDemand from './OnDemand.svelte'
	import MemberAvatar from './MemberAvatar.svelte'
	import { Check, UsersRound, UserPlus, X } from '@lucide/svelte'
	import { tick } from 'svelte'
	import type { Session } from '../core/session'
	import type { Lang } from '../board/types'
	import type { Card } from '../board/hierarchy'
	import * as api from '@sdk/sdk.gen'
	let { session, task, lang, writable }: { session: Session; task: Card; lang: Lang; writable: boolean } =
		$props()
	let zh = $derived(lang === 'zh-CN'),
		selected = $derived(new Set((task.assignees ?? []).map((u) => u.id)))
	let open = $state(false),
		busy = $state(false),
		error = $state(false),
		query = $state(''),
		term = $state('')
	let input = $state<HTMLInputElement>()
	$effect(() => {
		if (!open || !writable) return
		const value = query.trim()
		if (value === term) return
		const timer = setTimeout(() => (term = value), 150)
		return () => clearTimeout(timer)
	})
	async function toggle(id: number) {
		if (busy || !writable) return
		busy = true
		error = false
		const props = { client: session.client, signal: session.signal }
		try {
			if (selected.has(id)) {
				await api.taskAssigneesDelete({ ...props, path: { task: task.id, user: id } })
			} else {
				await api.taskAssigneesCreate({ ...props, path: { task: task.id }, body: { user_id: id } })
			}
		} catch {
			error = true
		} finally {
			if (!session.signal.aborted) {
				void refreshTaskLists(session.cache, task.project_id)
				await Promise.all(
					[['task', task.id], ['calendar-tasks'], ['upcoming']].map((queryKey) =>
						session.cache.invalidateQueries({ queryKey }),
					),
				)
			}
			busy = false
		}
	}
</script>

{#if writable || selected.size}
	<div class="assignment">
		<div class="ba-row">
			<UsersRound size={16} /><strong>{localize('task.attributes.assignees', zh ? '负责人' : 'Assignees')}</strong>
			{#each task.assignees ?? [] as person (person.id)}
				{const name = $derived(person.name || person.username)}
				<span class="assigned">
					{name}{#if writable}<button
							class="ba-control"
							aria-label={(zh ? '取消指派 ' : 'Unassign ') + name}
							disabled={busy}
							onclick={() => toggle(person.id!)}
						>
							<X size={14} />
						</button>{/if}
				</span>
			{/each}
			{#if writable}
				<button
					class="ba-control"
					{@attach shortcut('people')}
					aria-expanded={open}
					onclick={async () => {
						open = !open
						if (open) {
							await tick()
							input?.focus()
						}
					}}
				>
					{#if open}
						<X size={15} />{localize('misc.close', zh ? '收起' : 'Close')}
					{:else}
						<UserPlus size={15} />{localize('task.detail.actions.assign', zh ? '指派成员' : 'Assign people')}
					{/if}
				</button>
			{/if}
		</div>
		{#if writable && open}
			<div class="picker">
				<input
					type="search"
					bind:this={input}
					bind:value={query}
					placeholder={zh ? '按姓名或用户名搜索' : 'Search by name or username'}
					aria-label={zh ? '搜索项目成员' : 'Search project members'}
				/>
				<OnDemand options={() => possibleAssignees(session.client, task.project_id!, term, true)}>
					{#snippet children(people)}
						{#if people.isError}
							<button class="ba-control" onclick={() => people.refetch()}>
								{localize('loadingError.tryAgain', zh ? '重试加载成员' : 'Retry loading members')}
							</button>
						{:else if people.isPending || query.trim() !== term}
							<p role="status">{localize('misc.loading', zh ? '正在查找成员…' : 'Finding members…')}</p>
						{:else}
							{#each (people.data ?? []).slice(0, 40) as user (user.id)}
								<button
									class="ba-control person"
									aria-disabled={busy}
									aria-pressed={selected.has(user.id)}
									onclick={() => toggle(user.id!)}
								>
									<MemberAvatar {session} username={user.username || user.name || '?'} />
									<span>
										<bdi>{user.name || user.username}</bdi>
										{#if user.name}<small>@{user.username}</small>{/if}
									</span>
									{#if selected.has(user.id)}<Check size={16} />{:else}<UserPlus size={16} />{/if}
								</button>
							{:else}
								<p>{zh ? '没有找到有权访问项目的成员' : 'No matching project members'}</p>
							{/each}
							{#if (people.data?.length ?? 0) > 40}<p>
									{zh ? '输入更多字缩小范围' : 'Type more to narrow the results'}
								</p>{/if}
						{/if}
					{/snippet}
				</OnDemand>
			</div>
		{/if}
		{#if error}<p class="ba-issue" role="alert">
				{zh
					? '无法确认分派，请核对成员和权限。'
					: 'Could not confirm changes. Check membership and permissions.'}
			</p>{/if}
	</div>
{/if}

<style>
	.assignment {
		font-size: 0.875rem;
		overflow-wrap: anywhere;
		margin: 12px 0;
	}
	.ba-row,
	.assigned {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}
	.assigned {
		border: 1px solid var(--line);
		padding-left: 6px;
		max-width: 100%;
		min-height: 32px;
	}
	.picker {
		border: 1px solid var(--line);
		padding: 6px;
		max-height: 16rem;
		overflow: auto;
		overscroll-behavior: contain;
	}
	.person,
	input {
		width: 100%;
		justify-content: flex-start;
		min-height: 42px;
	}
	input {
		padding: 8px;
		font-size: 1rem;
		background: var(--surface);
		color: var(--ink);
		border: 1px solid var(--line);
	}
	.ba-control.person {
		display: grid;
		grid-template-columns: 28px minmax(0, 1fr) 16px;
		text-align: start;
		padding-block: 6px;
	}
	.person small {
		display: block;
		color: var(--muted);
	}
	.person[aria-pressed='true'] {
		color: var(--blue);
		background: var(--dim);
	}
	bdi,
	small {
		overflow-wrap: anywhere;
		white-space: normal;
		min-width: 0;
	}
	@media (pointer: coarse) {
		.ba-control {
			min-height: 44px;
			min-width: 44px;
		}
	}
</style>
