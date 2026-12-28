<script lang="ts">
	import { onMount } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { ArrowRight, Database, FileSpreadsheet, Archive, RefreshCw } from '@lucide/svelte'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Session } from '../core/session'
	import type { Lang } from '../board/types'
	import { capabilities } from '../settings/service'
	import {
		available,
		providers,
		extractOAuth,
		recognized,
		upload,
		files,
		type ReturnCode,
		type Provider,
	} from './model'
	import Run from './Run.svelte'
	import '../integrations/panel.css'
	import '../drive/controls.css'

	let { session, lang, nav }: { session: Session; lang: Lang; nav: Navigation } = $props()
	let zh = $derived(lang === 'zh-CN')
	let raw = $derived(nav.url.pathname.startsWith('/migrate/') ? nav.url.pathname.split('/')[2] : '')
	let callback = $state.raw<ReturnCode>()
	let ready = $state(false)
	let info = createQuery(() => ({
		...capabilities(session),
		enabled: ready && !session.guest,
		staleTime: 0,
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
		retry: false,
	}))
	let enabled = $derived(available(info.data?.available_migrators))
	let source = $derived(enabled.find((item) => item === raw))
	function openSource(e: MouseEvent, provider: Provider) {
		if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0 || e.defaultPrevented) return
		e.preventDefault()
		nav.go('/migrate/' + provider)
	}
	onMount(() => {
		if (raw && (nav.url.hash || nav.url.search)) {
			if (recognized(raw)) callback = extractOAuth(nav.url, raw)
			nav.go(nav.url.pathname, true)
		}
		ready = true
	})
</script>

<div class="integration drive-ui">
	<div class="integral">
		<header>
			<div>
				<span class="digits"><span class="tape"></span> ASTERING / IMPORT</span>
				<h1>{zh ? '导入数据' : 'Import data'}{source ? ' · ' + providers[source].name : ''}</h1>
				<p class="hint">@{session.user.username}</p>
			</div>
			{#if raw}
				<button class="action frame" onclick={() => nav.go('/user/settings/migrate')}>
					{zh ? '选择其他来源' : 'Other sources'}
				</button>
			{:else}
				<button class="action frame" onclick={() => nav.go('/user/settings/general')}>
					{zh ? '个人设置' : 'Account settings'}
				</button>
			{/if}
		</header>
		{#if info.isError}
			<section>
				<p role="alert" class="issue">
					{zh ? '未能读取服务器支持的导入方式。' : 'Could not load available sources.'}
				</p>
				<div>
					<button class="action frame" onclick={() => info.refetch()}>
						<RefreshCw size={16} />{zh ? '重试' : 'Retry'}
					</button>
				</div>
			</section>
		{:else if !ready || info.isPending || !info.isFetchedAfterMount}
			<section><p role="status">{zh ? '正在读取可用来源…' : 'Checking available sources…'}</p></section>
		{:else if source}
			<Run {session} {lang} {nav} {source} {callback} clearCode={() => (callback = undefined)} />
		{:else if raw}
			<section>
				<p role="alert">
					{zh
						? '本站未启用此来源，或当前版本不支持该来源。'
						: 'This source is unavailable on this site or in this version.'}
				</p>
			</section>
		{:else}
			<section>
				<div class="group spread">
					<h2>{zh ? '选择数据来源' : 'Choose a source'}</h2>
					<button
						class="action frame"
						aria-label={zh ? '刷新来源' : 'Refresh sources'}
						disabled={info.isFetching}
						onclick={() => info.refetch()}
					>
						<RefreshCw size={17} />
					</button>
				</div>
				<p class="hint">
					{zh
						? '建议先导出当前账户的数据。导入将添加项目和任务，重复导入可能产生副本。'
						: 'Export your current data first. Imports add projects and tasks and may produce duplicates.'}
				</p>
				<div class="origins">
					{#each enabled as item, i}
						<a class="source" href={'/migrate/' + item} onclick={(e) => openSource(e, item)}>
							<span class="digits">{String(i + 1).padStart(2, '0')}</span>
							{#if item === 'csv'}<FileSpreadsheet size={20} />
							{:else if upload(item)}<Archive size={20} />
							{:else}<Database size={20} />
							{/if}
							<strong>{providers[item].name}</strong>
							<ArrowRight size={17} />
							<span class="hint">
								{item === 'csv'
									? zh
										? '匹配列并预览任务'
										: 'Match columns and preview tasks'
									: upload(item)
										? files[item].label + (zh ? ' 文件' : ' file')
										: item === 'planka'
											? zh
												? '实例地址和凭据'
												: 'Instance credentials'
											: zh
												? '外部授权'
												: 'Account authorization'}
							</span>
						</a>
					{:else}<p role="status">
							{zh ? '本站尚未开放可用的数据来源。' : 'No supported data sources are available on this site.'}
						</p>{/each}
				</div>
			</section>
			<nav>
				<button class="action frame" onclick={() => nav.go('/user/settings/data-export')}>
					<Archive size={16} />{zh ? '导出个人数据' : 'Export personal data'}
				</button>
			</nav>
		{/if}
	</div>
</div>

<style>
	.origins {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(245px, 100%), 1fr));
		gap: 10px;
	}
	.source {
		color: inherit;
		text-decoration: none;
		display: grid;
		grid-template-columns: auto auto minmax(0, 1fr) auto;
		align-items: center;
		text-align: start;
		gap: 6px 9px;
		border: 1px solid var(--line);
		background: var(--paper);
		padding: 16px;
		box-shadow: inset 4px 0 var(--accent);
	}
	.source:hover,
	.source:focus-visible {
		border-color: var(--ink);
	}
	.source .hint {
		grid-column: 3/5;
	}
</style>
