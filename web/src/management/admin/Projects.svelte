<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import type { Project } from '@sdk/types.gen'
	import { ArrowRightLeft } from '@lucide/svelte'
	import { adminFailure, ownerFilter, projects, type Projects } from './service'
	import type { PanelProps } from '../access'
	import { stamp } from '../model'
	import Pager from '../Pager.svelte'
	import Transfer from './Transfer.svelte'
	let { session, lang, nav }: PanelProps = $props(),
		zh = $derived(lang === 'zh-CN')
	let q = $state(''),
		owner = $state(''),
		skip = $state(false),
		sort = $state<NonNullable<Projects['sort_by']>[number]>('id'),
		direction = $state<'asc' | 'desc'>('desc')
	let filters = $state.raw<Projects>({ page: 1, per_page: 20 }),
		selected = $state.raw<Project>(),
		done = $state(''),
		invalid = $state(false)
	$effect(() => {
		const id = nav.url.searchParams.get('owner_id') ?? ''
		owner = id
		invalid = ownerFilter(id) === null
		filters = { page: 1, per_page: 20, owner_id: ownerFilter(id) ?? undefined }
	})
	const list = createQuery(() => projects(session, filters, !selected && !invalid))
	function apply(e: SubmitEvent) {
		e.preventDefault()
		const id = ownerFilter(owner)
		if (id === null) {
			invalid = true
			return
		}
		invalid = false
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
	<form class="mg-stack mg-block" onsubmit={apply}>
		<div class="mg-fields">
			<label>
				{zh ? '项目名称、标识或编号' : 'Title, identifier or ID'}<input
					type="search"
					bind:value={q}
					maxlength="250"
				/>
			</label>
			<label>
				{zh ? '所有者 ID' : 'Owner ID'}<input
					inputmode="numeric"
					bind:value={owner}
					maxlength="16"
					placeholder={zh ? '所有用户' : 'Any user'}
				/>
			</label>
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
		</div>
		<div class="mg-line">
			<label class="mg-check">
				<input type="checkbox" bind:checked={skip} />{zh ? '排除默认项目' : 'Exclude default projects'}
			</label>
			<button class="action primary">{zh ? '应用筛选' : 'Apply filters'}</button>
		</div>
	</form>
	{#if done}<p class="mg-safe" role="status">{done}</p>{/if}
	{#if invalid}<p class="mg-error" role="alert">
			{zh ? '请填写有效的所有者 ID，或留空。' : 'Enter a positive owner ID or leave blank.'}
		</p>
	{:else if list.isError}<p class="mg-error" role="alert">{adminFailure(list.error, zh)}</p>
		<button class="action" onclick={() => list.refetch()}>{zh ? '重试' : 'Retry'}</button>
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
