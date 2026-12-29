<script lang="ts">
	import { localize } from '../../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import type { Project } from '@sdk/types.gen'
	import { ArrowRightLeft, SlidersHorizontal, Search } from '@lucide/svelte'
	import { adminFailure, ownerFilter, projects, type Projects } from './service'
	import type { PanelProps } from '../access'
	import { stamp } from '../model'
	import Pager from '../Pager.svelte'
	import Transfer from './Transfer.svelte'
	import OwnerPicker from './OwnerPicker.svelte'
	let { session, lang, nav }: PanelProps = $props(),
		zh = $derived(lang === 'zh-CN')
	let q = $state(''),
		owner = $state(''),
		chosen = $state.raw<{ id: number; username: string }>(),
		skip = $state(false),
		sort = $state<NonNullable<Projects['sort_by']>[number]>('id'),
		direction = $state<'asc' | 'desc'>('desc')
	let filters = $state.raw<Projects>({ page: 1, per_page: 20 }),
		selected = $state.raw<Project>(),
		done = $state(''),
		invalid = $state(false),
		expanded = $state(false)
	const linkedOwner = $derived(nav.url.searchParams.get('owner_id') ?? '')
	$effect(() => {
		// Only a change to the deep link should reinitialise this form.
		const id = ownerFilter(linkedOwner)
		owner = linkedOwner
		chosen = undefined
		invalid = id === null
		expanded = id === null
		q = ''
		skip = false
		sort = 'id'
		direction = 'desc'
		filters = { page: 1, per_page: 20, owner_id: id ?? undefined }
	})
	const list = createQuery(() => projects(session, filters, !selected && !invalid))
	function apply(e?: SubmitEvent) {
		e?.preventDefault()
		const id = ownerFilter(owner)
		if (id === null) {
			invalid = true
			expanded = true
			return
		}
		invalid = false
		expanded = false
		if (!id || id !== chosen?.id) chosen = undefined
		done = ''
		filters = {
			page: 1,
			per_page: 20,
			q: q.trim(),
			owner_id: id,
			exclude_default_projects: skip,
			order_by: [direction],
			sort_by: [sort],
		}
	}
</script>

<div class="mg-stack">
	<form class="mg-stack project-form" onsubmit={apply}>
		<div class="mg-search-row">
			<input
				type="search"
				bind:value={q}
				maxlength="250"
				aria-label={zh ? '项目名称、标识或编号' : 'Title, identifier or ID'}
				placeholder={zh ? '项目名称、标识或编号' : 'Title, identifier or ID'}
			/>
			<button
				type="button"
				class="action advanced"
				aria-label={zh ? '更多筛选' : 'More filters'}
				aria-expanded={expanded}
				aria-controls="owner-filters"
				onclick={() => (expanded = !expanded)}
			>
				<SlidersHorizontal size={17} />
			</button>
			<button type="submit" class="action primary" aria-label={zh ? '应用筛选' : 'Apply filters'}>
				<Search size={16} /><span>{zh ? '应用筛选' : 'Apply filters'}</span>
			</button>
		</div>
		<div id="owner-filters" class={['owner-filters', { expanded }]}>
			<OwnerPicker
				{session}
				{zh}
				bind:value={owner}
				select={(id, username) => {
					owner = String(id)
					chosen = { id, username }
					apply()
				}}
			/>
			<label>
				{zh ? '排序依据' : 'Sort by'}
				<select bind:value={sort}>
					<option value="id">ID</option><option value="title">{zh ? '项目名称' : 'Title'}</option>
					<option value="owner">{zh ? '所有者' : 'Owner'}</option>
					<option value="created">{zh ? '创建时间' : 'Created'}</option>
					<option value="updated">{zh ? '更新时间' : 'Updated'}</option>
				</select>
			</label>
			<label>
				{zh ? '排序方向' : 'Order'}
				<select bind:value={direction}>
					<option value="desc">{zh ? '降序' : 'Descending'}</option><option value="asc">
						{zh ? '升序' : 'Ascending'}
					</option>
				</select>
			</label>
			<label class="mg-check">
				<input type="checkbox" bind:checked={skip} />{zh ? '排除默认项目' : 'Exclude default projects'}
			</label>
			<button type="submit" class="action solid compact-submit">{zh ? '查看结果' : 'Show results'}</button>
		</div>
		{#if filters.owner_id || filters.exclude_default_projects || filters.order_by?.[0] === 'asc' || (filters.sort_by?.[0] && filters.sort_by[0] !== 'id')}
			<div class="mg-actions">
				{#if filters.owner_id}<span class="mg-tag">
						{chosen?.id === filters.owner_id ? '@' + chosen.username : zh ? '所有者' : 'Owner'} #{filters.owner_id}
					</span>{/if}
				{#if filters.exclude_default_projects}<span class="mg-tag">
						{zh ? '已排除默认项目' : 'Default projects excluded'}
					</span>{/if}
				<button
					class="action"
					type="button"
					onclick={() => {
						if (nav.url.searchParams.has('owner_id')) nav.go('/admin/projects')
						invalid = false
						owner = ''
						chosen = undefined
						sort = 'id'
						direction = 'desc'
						skip = false
						filters = { page: 1, per_page: 20, q: q.trim() }
					}}
				>
					{zh ? '重置筛选' : 'Reset filters'}
				</button>
			</div>
		{/if}
	</form>
	{#if done}<p class="mg-safe" role="status">{done}</p>{/if}
	{#if invalid}<p class="mg-error" role="alert">
			{zh
				? '请选择匹配的用户、输入有效的所有者编号，或留空。'
				: 'Select a matching user, enter a positive owner ID or leave blank.'}
		</p>
	{:else if list.isError}<p class="mg-error" role="alert">{adminFailure(list.error, zh)}</p>
		<button class="action" onclick={() => list.refetch()}>{localize('sharing.retry', zh ? '重试' : 'Retry')}</button>
	{:else if list.data}
		<Pager
			{zh}
			page={filters.page ?? 1}
			total={list.data.total}
			pages={list.data.total_pages}
			go={(page) => (filters = { ...filters, page })}
		/>
		<div class="mg-items">
			{#each list.data.items ?? [] as row (row.id)}
				<article class="mg-line">
					<div>
						<strong>{row.title}</strong> · <span class="mg-count">#{row.id}</span>
						{#if row.is_archived}<span class="mg-tag">{zh ? '归档' : 'Archived'}</span>{/if}
						{#if row.is_completed}<span class="mg-tag">{zh ? '已完成' : 'Completed'}</span>{/if}
						<p>
							{row.owner
								? '@' + row.owner.username + ' · #' + row.owner.id
								: zh
									? '原所有者已不存在'
									: 'Missing owner'}
						</p>
						<small>
							{row.identifier ?? ''}
							{zh ? '创建于' : 'Created'}
							{stamp(row.created, zh)} · {zh ? '更新于' : 'Updated'}
							{stamp(row.updated, zh)}
						</small>
					</div>
					{#if 'owner_protected' in row && row.owner_protected}
						<span class="mg-tag">{zh ? '维护账号的项目 · 受保护' : 'Protected operator project'}</span>
					{:else if 'owner_default' in row && row.owner_default}
						<span class="mg-tag">
							{zh ? '请先让所有者更改默认项目' : 'Ask the owner to change their default project first'}
						</span>
					{:else if !row.owner?.id}
						<span class="mg-tag">{zh ? '需要核实原所有者' : 'Owner verification required'}</span>
					{:else}
						<button
							class="action solid"
							onclick={() => {
								done = ''
								selected = row
							}}
							disabled={!row.id || list.isFetching}
						>
							<ArrowRightLeft size={16} />
							{zh ? '转交项目' : 'Transfer project'}
						</button>{/if}
				</article>
			{:else}<article>{zh ? '未找到匹配的项目。' : 'No matching projects.'}</article>{/each}
		</div>
	{:else}<p role="status">{zh ? '正在读取项目归属…' : 'Reading project owners…'}</p>{/if}
</div>
{#if selected}
	<Transfer
		{session}
		{lang}
		project={selected}
		close={(next) => {
			selected = undefined
			done = next ?? ''
		}}
	/>
{/if}

<style>
	.owner-filters {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 12px;
		align-items: start;
	}
	.owner-filters .mg-check {
		padding-block: 0.75rem;
	}
	.advanced,
	.compact-submit {
		display: none;
	}
	@container (max-width:46rem) {
		.owner-filters {
			display: none;
		}
		.owner-filters.expanded {
			display: grid;
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.advanced,
		.compact-submit {
			display: flex;
		}
		.advanced[aria-expanded='true'] {
			background: var(--ink);
			color: var(--paper);
		}
	}
	@container (max-width:30rem) {
		.mg-search-row button span {
			display: none;
		}
	}
</style>
