<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import {
		ArrowRight,
		Database,
		FileSpreadsheet,
		Archive,
		RefreshCw,
		FileJson,
		ListChecks,
		Columns3,
		CheckCheck,
		SquareCheck,
	} from '@lucide/svelte'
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
	import TransferHeader from './TransferHeader.svelte'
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
	const marks = {
		'vikunja-file': Archive,
		csv: FileSpreadsheet,
		ticktick: CheckCheck,
		wekan: FileJson,
		planka: Database,
		todoist: ListChecks,
		trello: Columns3,
		'microsoft-todo': SquareCheck,
	} satisfies Record<Provider, typeof Archive>
	let enabled = $derived(available(info.data?.available_migrators))
	let groups = $derived(
		[
			{
				label: zh ? '从文件导入' : 'From a file',
				choices: enabled.filter((item) => item === 'csv' || upload(item)),
			},
			{
				label: zh ? '连接其他服务' : 'From a service',
				choices: enabled.filter((item) => item !== 'csv' && !upload(item)),
			},
		].filter((group) => group.choices.length),
	)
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
		<TransferHeader
			{nav}
			{zh}
			username={session.user.username}
			detail={!!raw}
			source={source ? providers[source].name : ''}
		/>

		{#if info.isError}
			<section>
				<p role="alert" class="issue">
					{zh ? '未能读取服务器支持的导入方式。' : 'Could not load available sources.'}
				</p>
				<div>
					<button class="action frame" onclick={() => info.refetch()}>
						<RefreshCw size={16} />{localize('sharing.retry', zh ? '重试' : 'Retry')}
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
					<h2 class="group">
						{zh ? '选择数据来源' : 'Choose a source'}<span class="count">{enabled.length}</span>
					</h2>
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
						? '导入会新增项目和任务。重复导入可能生成副本，建议先导出当前数据。'
						: 'Imports add projects and tasks. Repeating an import may create duplicates. Export your data first.'}
				</p>
				{#each groups as group}
					<div class="collection">
						<h3>{group.label}</h3>
						<div class="origins">
							{#each group.choices as item (item)}
								{const Mark = $derived(marks[item])}
								<a class="source" href={'/migrate/' + item} onclick={(e) => openSource(e, item)}>
									<span class="icon"><Mark size={20} /></span><strong>{providers[item].name}</strong>
									<span class="point"><ArrowRight size={17} /></span>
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
							{/each}
						</div>
					</div>
				{:else}<p role="status">
						{zh ? '本站尚未开放可用的数据来源。' : 'No supported data sources are available on this site.'}
					</p>{/each}
			</section>
			<nav class="archive-link">
				<span>{zh ? '需要留一份当前数据吗？' : 'Need a copy of your current data?'}</span>
				<button class="action frame" onclick={() => nav.go('/user/settings/data-export')}>
					<Archive size={16} />{zh ? '导出个人数据' : 'Export personal data'}
				</button>
			</nav>
		{/if}
	</div>
</div>

<style>
	.count {
		display: inline-grid;
		place-items: center;
		background: var(--ink);
		color: var(--surface);
		font: 600 0.79rem / 1.5 monospace;
		min-width: 24px;
		min-height: 23px;
		padding-inline: 0.35rem;
		clip-path: polygon(0 0, 100% 0, 100% calc(100% - 5px), calc(100% - 5px) 100%, 0 100%);
	}
	.collection {
		min-width: 0;
	}
	h3 {
		display: flex;
		gap: 10px;
		align-items: center;
		font-size: 0.86rem;
		margin: 6px 0 10px;
	}
	h3::after {
		content: '';
		flex: 1;
		border-top: 1px solid var(--line);
	}
	.origins {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(204px, 100%), 1fr));
		gap: 8px;
	}
	.source {
		color: inherit;
		text-decoration: none;
		display: grid;
		align-items: center;
		grid-template-columns: auto minmax(0, 1fr) auto;
		gap: 6px 9px;
		border: 1px solid var(--line);
		background: var(--paper);
		padding: 14px 12px;
		min-height: 78px;
		transition:
			border-color 0.16s,
			background-color 0.16s;
	}
	.icon {
		display: grid;
		place-items: center;
		grid-row: 1/3;
		width: 2.2rem;
		height: 2.4rem;
		background: var(--surface);
		border: 1px solid var(--line);
		box-shadow: 0 3px 0 0 var(--dim);
	}
	.point {
		grid-column: 3;
		grid-row: 1/3;
		display: flex;
		transition: transform 0.18s var(--ease);
	}
	.source:hover,
	.source:focus-visible {
		border-color: var(--ink);
		background: var(--surface);
	}
	.source:is(:hover, :focus-visible) .point {
		transform: translateX(3px);
	}
	.source:is(:hover, :focus-visible) .icon {
		background: var(--accent);
		color: var(--hot);
		border-color: var(--hot);
	}
	.source .hint {
		grid-column: 2;
		font-size: 0.78rem;
		line-height: 1.35;
	}
	.source strong {
		line-height: 1.35;
		text-wrap: balance;
	}
	.archive-link {
		display: flex;
		flex-wrap: wrap;
		gap: 12px;
		align-items: center;
		justify-content: space-between;
		font-weight: 550;
	}
	.action.frame {
		min-height: 44px;
	}
	@media (max-width: 530px) {
		.source {
			min-height: 62px;
			padding: 10px 12px;
			row-gap: 2px;
		}
		.source .hint {
			font-size: 0.82rem;
		}
		.archive-link {
			gap: 8px;
		}
		.archive-link button {
			flex: 1 0 auto;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.source,
		.point {
			transition: none;
		}
		.source:is(:hover, :focus-visible) .point {
			transform: none;
		}
	}
</style>
