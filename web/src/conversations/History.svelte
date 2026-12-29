<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { anticipateFormatting } from './Message.svelte'
	import {
		Search,
		ChevronLeft,
		ChevronRight,
		Pin,
		Plus,
		GitBranch,
		Ellipsis,
		Archive,
		History,
		Menu,
		X,
	} from '@lucide/svelte'
	import type { ConversationSummary, PaginatedConversationSummary } from '@sdk/types.gen'
	import type { Scope } from './api'
	import { number, stamp } from './format'
	import Issue from '../shell/Issue.svelte'
	let {
		current,
		zh,
		data,
		scope = $bindable(),
		filter = $bindable(),
		page = $bindable(),
		open,
		link,
		manage,
		create,
		compact = false,
		close,
		siteMenu,
		loading,
		error,
		refreshFailed = false,
		retry,
	}: {
		current: string
		zh: boolean
		data?: PaginatedConversationSummary
		scope: Scope
		filter: string
		page: number
		open: (id: string) => void
		link: (id: string) => string
		manage: (entry: ConversationSummary) => void
		create: () => void
		compact?: boolean
		close?: () => void
		siteMenu?: () => void
		loading: boolean
		error?: unknown
		refreshFailed?: boolean
		retry: () => void
	} = $props()
	let search = $state<HTMLInputElement>()
	let list = $state<HTMLElement>()
	// Keep the pager mounted across a page transition, without retaining its old rows.
	let previous = $state.raw<{ scope: Scope; term: string; pages: number }>()
	$effect(() => {
		if (data) previous = { scope, term: filter.trim(), pages: data.total_pages ?? 0 }
		else if (error) previous = undefined
	})
	let pages = $derived(
		data?.total_pages ??
			(loading && previous?.scope === scope && previous.term === filter.trim() ? previous.pages : 0),
	)
	let index = $state(1)
	let composing = $state(false)
	let value = $state('')
	$effect(() => {
		if (!composing) value = filter
	})
	$effect(() => {
		void scope
		void filter
		index = page
		list?.scrollTo(0, 0)
	})
	function change(kind: Scope) {
		scope = kind
		page = 1
	}
	function query() {
		if (!composing) filter = value
	}
	function follow(e: MouseEvent, id: string) {
		if (e.altKey || e.ctrlKey || e.shiftKey || e.metaKey || e.button !== 0) return
		e.preventDefault()
		open(id)
	}
</script>

<aside class="ar-directory" aria-label={zh ? '对话目录' : 'Conversations'}>
	<header>
		<div>
			<h2>{zh ? '阿罗娜' : 'Arona'}</h2>
			<span class="digits">{data?.total ?? '—'}</span>
		</div>
		{#if compact && close}<button
				class="icon-key"
				onclick={close}
				aria-label={zh ? '关闭目录' : 'Close history'}
			>
				<X size={20} />
			</button>{/if}
		<button
			class="ar-create icon-key"
			onclick={create}
			aria-label={zh ? '新建对话' : 'New conversation'}
			title={zh ? '新建对话' : 'New conversation'}
		>
			<Plus size={19} />
		</button>
	</header>
	<div class="ar-search">
		<Search size={16} />
		<input
			bind:this={search}
			bind:value
			oninput={(e) => {
				if (!composing) filter = e.currentTarget.value
			}}
			oncompositionstart={() => (composing = true)}
			oncompositionend={() => {
				composing = false
				query()
			}}
			placeholder={zh ? '搜索标题或对话内容' : 'Search conversations'}
			aria-label={zh ? '搜索对话' : 'Search conversations'}
		/>
		{#if value}<button
				class="icon-key"
				onclick={() => {
					value = filter = ''
					search?.focus()
				}}
				aria-label={zh ? '清除' : 'Clear'}
			>
				<X size={15} />
			</button>{/if}
	</div>
	<div class="ar-scopes">
		<button
			class={{ chosen: scope === 'active' }}
			aria-pressed={scope === 'active'}
			onclick={() => change('active')}
		>
			<History size={15} />{zh ? '近期' : 'Recent'}
		</button>
		<button
			class={{ chosen: scope === 'archived' }}
			aria-pressed={scope === 'archived'}
			onclick={() => change('archived')}
		>
			<Archive size={15} />{localize('project.archived', zh ? '已归档' : 'Archived')}
		</button>
		<button class={{ chosen: scope === 'all' }} aria-pressed={scope === 'all'} onclick={() => change('all')}>
			{zh ? '全部' : 'All'}
		</button>
	</div>
	{#if refreshFailed}
		<div class="ar-row ar-warning">
			<span role="status">{zh ? '暂时无法刷新当前页。' : 'Could not refresh this page of conversations.'}</span>
			<button class="action" onclick={retry}>{localize('sharing.retry', zh ? '重试' : 'Retry')}</button>
		</div>
	{/if}
	<div class="ar-records" bind:this={list} aria-busy={loading}>
		{#if error}
			<Issue
				lang={zh ? 'zh-CN' : 'en'}
				{error}
				retry={() => {
					search?.focus()
					retry()
				}}
			/>
		{:else if loading && !data}<div class="ar-placeholder" role="status">
				{zh ? '正在读取对话目录…' : 'Loading conversations…'}
			</div>
		{:else if !data?.items?.length}<div class="ar-placeholder">
				{filter ? (zh ? '没有匹配的对话' : 'No matches') : zh ? '此处尚无对话' : 'No conversations here yet'}
			</div>
		{:else}
			{#each data.items as row, i (row.id)}
				{const title = $derived(row.title || (zh ? '未命名对话' : 'Untitled chat'))}
				<div class={['ar-entry', { here: row.id === current }]}>
					<a
						href={link(row.id!)}
						onpointerenter={anticipateFormatting}
						onfocus={anticipateFormatting}
						aria-current={row.id === current ? 'page' : undefined}
						{title}
						onclick={(e) => follow(e, row.id!)}
					>
						<span class="ar-no digits">
							{row.pinned ? '' : number(((data?.page ?? 1) - 1) * (data?.per_page ?? 0) + i + 1)}
							{#if row.pinned}<Pin size={14} aria-label={zh ? '已置顶' : 'Pinned'} />{/if}
						</span>
						<div>
							<b>
								{#if row.parent_id}<GitBranch size={13} />{/if}{title}
							</b>
							<span class="ar-meta">
								<time>{stamp(row.updated, true)}</time><span>
									{row.turn_count ?? 0}
									{zh ? '轮' : row.turn_count === 1 ? 'turn' : 'turns'}
								</span>
								{#if row.running}<strong>{zh ? '工作中' : 'Working'}</strong>{/if}
								{#if row.unread}<strong class="ar-unread">{localize('notification.unread', zh ? '未读' : 'Unread')}</strong>{/if}
								{#if scope === 'all' && row.archived}<Archive size={12} />{/if}
							</span>
						</div>
					</a>
					<button
						class="icon-key"
						aria-label={(zh ? '管理 ' : 'Manage ') + title}
						onclick={() => manage(row)}
					>
						<Ellipsis size={18} />
					</button>
				</div>
			{/each}
		{/if}
	</div>
	{#if pages > 1}
		<div class="ar-pages">
			<button
				class="icon-key"
				aria-disabled={page <= 1 || loading}
				onclick={() => {
					if (!loading && page > 1) page--
				}}
				aria-label={localize('misc.previous', zh ? '上一页' : 'Previous page')}
			>
				<ChevronLeft size={17} />
			</button>
			<form
				onsubmit={(e) => {
					e.preventDefault()
					if (Number.isInteger(index) && index >= 1 && index <= pages) page = index
				}}
			>
				<input
					type="number"
					min={1}
					max={pages}
					aria-label={zh ? '页码' : 'Page number'}
					bind:value={index}
					required
				/>
				<span class="digits">/ {pages}</span>
			</form>
			<button
				class="icon-key"
				aria-disabled={page >= pages || loading}
				onclick={() => {
					if (!loading && page < pages) page++
				}}
				aria-label={localize('misc.next', zh ? '下一页' : 'Next page')}
			>
				<ChevronRight size={17} />
			</button>
		</div>
	{/if}
	{#if compact && siteMenu}<button class="action ar-site" onclick={siteMenu}>
			<Menu size={17} />{zh ? '打开 Astering 导航' : 'Open Astering menu'}
		</button>{/if}
</aside>
