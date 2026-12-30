<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import { localize } from '../i18n/messages.svelte'
	import { ChevronLeft, ChevronRight, LockKeyhole, Plus, Search, UsersRound, X } from '@lucide/svelte'
	import { audienceOptions } from './api'
	import {
		audienceFields,
		audienceLimit,
		authorOnly,
		type AudienceChoice,
		type AudienceKind,
		type AudienceOption,
	} from './audience'
	import type { Context } from './model'

	let {
		lang,
		session,
		space,
		value,
		disabled,
		focusScope = false,
		onchange,
	}: Pick<Context, 'session' | 'lang'> & {
		space: number
		value: AudienceChoice
		disabled: boolean
		focusScope?: boolean
		onchange: (next: AudienceChoice) => void
	} = $props()
	const panelId = $props.id()
	let zh = $derived(lang === 'zh-CN')
	let selector = $state<HTMLSelectElement>()
	$effect(() => {
		if (!focusScope || !selector) return
		selector.focus({ preventScroll: true })
		selector.scrollIntoView({ block: 'center' })
	})
	let kind = $state<AudienceKind>('members')
	let page = $state(1)
	let search = $state('')
	let q = $state('')
	let selected = $derived(value?.[audienceFields[kind]] ?? [])
	const members = createQuery(() =>
		audienceOptions(
			session,
			space,
			'members',
			{ ids: value?.member_ids.join(','), page: 1, per_page: audienceLimit },
			!!value?.member_ids.length,
		),
	)
	const groups = createQuery(() =>
		audienceOptions(
			session,
			space,
			'groups',
			{ ids: value?.team_ids.join(','), page: 1, per_page: audienceLimit },
			!!value?.team_ids.length,
		),
	)
	const results = createQuery(() =>
		audienceOptions(session, space, kind, { q: q || undefined, page, per_page: 15 }, !!value),
	)
	let chosen = $derived([
		{ kind: 'members' as const, ids: value?.member_ids ?? [], options: members.data?.rows },
		{ kind: 'groups' as const, ids: value?.team_ids ?? [], options: groups.data?.rows },
	])
	function selectKind(next: AudienceKind) {
		kind = next
		page = 1
		search = q = ''
	}
	function update(kind: AudienceKind, person: number, add: boolean) {
		if (!value || disabled) return
		const field = audienceFields[kind]
		const current = value[field]
		if (add && (current.includes(person) || current.length >= audienceLimit)) return
		onchange({
			...value,
			[field]: add ? [...current, person].sort((a, b) => a - b) : current.filter((id) => id !== person),
		})
	}
	function label(item: AudienceOption | undefined, id: number, type: AudienceKind) {
		if (item)
			return item.username && item.name !== item.username ? item.name + ' · @' + item.username : item.name
		return type === 'members' ? (zh ? '成员 #' : 'Member #') + id : (zh ? '组 #' : 'Group #') + id
	}
</script>

<section class="cs-paper entry-audience" id="compass-visibility" aria-labelledby={panelId + '-heading'}>
	<h2 id={panelId + '-heading'}>
		{#if value}<LockKeyhole size={16} />{:else}<UsersRound size={16} />{/if}
		{localize('compass.visibility.label', zh ? '可见范围' : 'Visibility')}
	</h2>
	<fieldset {disabled}>
		<label class="cs-label">
			{zh ? '谁可以查看此条目' : 'Who can view this entry'}
			<select
				bind:this={selector}
				value={value ? 'restricted' : 'space'}
				onchange={(e) => onchange(e.currentTarget.value === 'restricted' ? authorOnly() : null)}
			>
				<option value="space">
					{localize('compass.visibility.wholeSpace', zh ? '整个空间' : 'Whole space')}
				</option>
				<option value="restricted">{zh ? '指定成员或组' : 'Selected members or groups'}</option>
			</select>
		</label>
		{#if value}
			<p>
				{zh
					? '只有此空间团队的当前成员可以查看。作者在团队内时自动保有访问权限。'
					: 'Access is limited to current members of the space’s team. The author keeps access while they belong to the team.'}
			</p>
			{#if !value.member_ids.length && !value.team_ids.length}
				<p>{zh ? '当前仅作者可见。' : 'Only the author can view this entry.'}</p>
			{/if}
			{#each chosen as row (row.kind)}
				{#if row.ids.length}
					<ul
						aria-label={row.kind === 'members'
							? zh
								? '已选成员'
								: 'Selected members'
							: zh
								? '已选组'
								: 'Selected groups'}
					>
						{#each row.ids as id (id)}
							{const name = $derived(
								label(
									row.options?.find((item) => item.id === id),
									id,
									row.kind,
								),
							)}
							<li class="line">
								<span>{name}</span>
								<button
									type="button"
									class="icon-key"
									aria-label={(zh ? '移除 ' : 'Remove ') + name}
									onclick={() => update(row.kind, id, false)}
								>
									<X size={15} />
								</button>
							</li>
						{/each}
					</ul>
				{/if}
			{/each}
			<div class="line">
				<button
					type="button"
					class={['action', kind === 'members' ? 'solid' : 'frame']}
					aria-pressed={kind === 'members'}
					onclick={() => selectKind('members')}
				>
					{zh ? '成员' : 'Members'}
				</button>
				<button
					type="button"
					class={['action', kind === 'groups' ? 'solid' : 'frame']}
					aria-pressed={kind === 'groups'}
					onclick={() => selectKind('groups')}
				>
					{zh ? '组' : 'Groups'}
				</button>
			</div>
			<form
				class="line"
				onsubmit={(e) => {
					e.preventDefault()
					page = 1
					q = search.trim()
				}}
			>
				<label class="cs-label" for={panelId + '-search'}>
					{kind === 'members'
						? zh
							? '查找空间成员'
							: 'Find space members'
						: zh
							? '查找可选组'
							: 'Find eligible groups'}
					<input type="search" id={panelId + '-search'} maxlength="100" bind:value={search} />
				</label>
				<button class="action frame" type="submit"><Search size={16} />{zh ? '搜索' : 'Search'}</button>
			</form>
			{#if results.isError}
				<p class="issue" role="alert">
					{zh ? '无法读取可选访问对象。' : 'Could not load eligible recipients.'}
				</p>
				<button type="button" class="action frame" onclick={() => void results.refetch()}>
					{zh ? '重试' : 'Retry'}
				</button>
			{:else if results.isPending}
				<p role="status">{zh ? '正在读取…' : 'Loading…'}</p>
			{:else if results.data?.rows.length}
				{#if selected.length >= audienceLimit}
					<p class="issue">
						{zh ? `每类最多选择 ${audienceLimit} 个。` : `Choose up to ${audienceLimit} of each type.`}
					</p>
				{/if}
				<ul aria-label={zh ? '搜索结果' : 'Search results'}>
					{#each results.data.rows as item (item.id)}
						<li class="line">
							<span>{label(item, item.id, kind)}</span>
							{#if selected.includes(item.id)}<small>{zh ? '已添加' : 'Added'}</small>
							{:else}<button
									type="button"
									class="action frame"
									aria-label={(zh ? '添加 ' : 'Add ') + label(item, item.id, kind)}
									disabled={selected.length >= audienceLimit}
									onclick={() => update(kind, item.id, true)}
								>
									<Plus size={16} />{zh ? '添加' : 'Add'}
								</button>
							{/if}
						</li>
					{/each}
				</ul>
			{:else}
				<p role="status">{zh ? '没有符合条件的对象。' : 'No eligible recipients found.'}</p>
			{/if}
			{#if page > 1 || (results.data?.pages ?? 1) > 1}
				<div class="line">
					<button
						type="button"
						class="icon-key"
						disabled={page <= 1}
						aria-label={zh ? '上一页' : 'Previous page'}
						onclick={() => page--}
					>
						<ChevronLeft size={17} />
					</button>
					<small class="digits">{page}</small>
					<button
						type="button"
						class="icon-key"
						disabled={page >= (results.data?.pages ?? 1)}
						aria-label={zh ? '下一页' : 'Next page'}
						onclick={() => page++}
					>
						<ChevronRight size={17} />
					</button>
				</div>
			{/if}
		{/if}
	</fieldset>
</section>

<style>
	.entry-audience {
		border-inline-start: 2px solid var(--cs-accent);
	}
	.entry-audience h2 {
		display: flex;
		align-items: center;
		gap: 8px;
		margin: 0;
		font-size: 0.94rem;
	}
	.entry-audience fieldset {
		display: grid;
		gap: 0.6rem;
		padding: 0.7rem 0 0;
		min-width: 0;
		border: 0;
	}
	.entry-audience :is(p, ul) {
		margin: 0;
	}
	.entry-audience ul {
		padding: 0;
		list-style: none;
	}
	.entry-audience li {
		justify-content: space-between;
		flex-wrap: wrap;
		padding-block: 0.25rem;
		overflow-wrap: anywhere;
	}
	.entry-audience form {
		flex-wrap: wrap;
		align-items: end;
	}
	.entry-audience form label {
		flex: 1 1 12rem;
		min-width: 0;
	}
</style>
