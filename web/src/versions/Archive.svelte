<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import {
		ArrowLeft,
		Plus,
		Clock3,
		ArrowRight,
		RefreshCw,
		Save,
		GitBranch,
		ShieldCheck,
	} from '@lucide/svelte'
	import { projectURL } from '../core/navigation.svelte'
	import { size, formatDate } from '../drive/model'
	import { zoneFor } from '../history/dates'
	import { archive } from './service'
	import { readURL, address, type Context, type Intent, type Outcome } from './model'
	import { kindName, snapshotTitle } from './labels'
	import Confirm from './Confirm.svelte'
	import Daily from './Daily.svelte'
	import Detail from './Detail.svelte'
	import Issue from '../shell/Issue.svelte'
	import Pager from '../sharing/Pager.svelte'
	import '../drive/controls.css'
	let { nav, session, lang, project }: Context = $props()
	let zh = $derived(lang === 'zh-CN'),
		id = $derived(project.id!),
		role = $derived(project.max_permission ?? 0)
	let zone = $derived(zoneFor(session.user.settings?.timezone))
	let route = $derived(readURL(nav.url))
	let intent = $state.raw<Intent>(),
		notice = $state.raw<Outcome>()
	let epoch = $state(0)
	const records = createQuery(() => archive(session, id, route.page))
	$effect(() => {
		if (!intent && records.isSuccess && !records.isFetching && route.page > records.data.pages)
			nav.go(address(id, { ...route, page: records.data.pages }), true)
	})
	async function reload() {
		epoch++
		await Promise.all([records.refetch(), session.cache.invalidateQueries({ queryKey: ['projects'] })])
	}
	function select(version: number, replace = false) {
		nav.go(address(id, { page: route.page, version }), replace)
	}
	function finish(result?: Outcome, refresh = false) {
		intent = undefined
		if (!result) {
			if (refresh) void reload()
			return
		}
		notice = result
		epoch++
		if (result.mode === 'restore') nav.go(address(id, { version: result.after }), true)
		else if (result.mode === 'save') nav.go(address(id, { version: result.id }), true)
		else select(0, true)
	}
</script>

<section class="version-ui drive-ui" aria-label={zh ? '项目历史版本' : 'Project snapshots'}>
	<div class={['archive', { selected: !!route.version }]}>
		<header>
			<div class="heading">
				<button class="action back" onclick={() => nav.go(projectURL(project))}>
					<ArrowLeft size={16} /><span>{project.title}</span>
				</button>
				<h1>{zh ? '历史版本' : 'Version history'}</h1>
			</div>
			<div class="header-actions">
				<button
					class="icon-key"
					aria-label={zh ? '刷新历史记录' : 'Refresh history'}
					disabled={records.isFetching}
					onclick={reload}
				>
					<RefreshCw size={17} />
				</button>
				{#if role >= 1}<button class="action solid" onclick={() => (intent = { mode: 'save' })}>
						<Plus size={16} />{zh ? '保存版本' : 'Save snapshot'}
					</button>{/if}
			</div>
		</header>
		{#if role === 2}<Daily {nav} {lang} {session} {project} />{/if}
		{#if notice}
			<div class="notice" role="status">
				{#if notice.mode === 'restore'}
					<strong><ShieldCheck size={16} />{zh ? '内容已恢复并核验。' : 'Restored and verified.'}</strong>
					<a
						href={address(id, { version: notice.before })}
						onclick={(e) => {
							e.preventDefault()
							nav.go(e.currentTarget.href)
						}}
					>
						{zh ? '查看恢复前的保存点' : 'Review the pre-restore snapshot'}
					</a>
				{:else if notice.mode === 'save'}{zh ? '已保存当前版本。' : 'Snapshot created.'}
				{:else}{zh ? '已删除此保存点。' : 'Snapshot deleted.'}{/if}
			</div>
		{/if}
		{#if records.isError}
			<Issue {lang} error={records.error} retry={reload} />
		{:else}
			<div class="workspace">
				<div class="catalogue">
					<div class="label">
						<Clock3 size={15} />
						<h2>{zh ? '保存点' : 'Snapshots'}</h2>
						<span class="digits">{records.data?.total ?? '—'}</span>
					</div>
					{#if records.isPending}
						<p role="status">{zh ? '正在读取保存点…' : 'Loading snapshots…'}</p>
					{:else}
						<ol>
							{#each records.data.items as point (point.id)}
								<li>
									<a
										class={['point', point.kind, { current: point.id === route.version }]}
										aria-current={point.id === route.version ? 'page' : undefined}
										href={address(id, { page: route.page, version: point.id })}
										onclick={(e) => {
											if (!e.metaKey && !e.ctrlKey && !e.shiftKey) {
												e.preventDefault()
												select(point.id)
											}
										}}
									>
										<span class="type">
											<span class="digits">#{point.sequence}</span><span>
												{kindName(point.kind, zh)}
											</span><ArrowRight size={14} />
										</span>
										<strong class="row-name">{snapshotTitle(point, zh)}</strong>
										<span class="when">
											{formatDate(point.created, lang, zone, true)}{point.created_by?.username
												? ' · @' + point.created_by.username
												: ''}
										</span>
										<span class="totals">
											{point.task_count ?? '—'}
											{zh ? '项任务' : 'tasks'} · {point.attachment_count ?? '—'}
											{zh ? '个附件' : 'attachments'} · +{size(point.new_object_bytes)}
										</span>
									</a>
								</li>
							{:else}
								<li class="hint">
									{zh
										? '尚无保存点。只有已保存的历史可以恢复。'
										: 'No snapshots yet. Only saved versions can be restored.'}
								</li>
							{/each}
						</ol>
						<Pager
							{zh}
							page={route.page}
							pages={records.data.pages}
							change={(page) => nav.go(address(id, { page }))}
						/>
					{/if}
				</div>
				{#if route.version}
					{#key route.version + '-' + epoch}
						<Detail
							{lang}
							{session}
							path={{ project: id, version: route.version }}
							{route}
							change={(content, sheet, kind) => nav.go(address(id, { ...route, content, sheet, kind }), true)}
							archive={{
								project,
								back: () => nav.go(address(id, { page: route.page })),
								open: (action) => (intent = action),
							}}
						/>
					{/key}
				{:else}
					<div class="intro panel">
						<svg class="trace" viewBox="0 0 480 125" aria-hidden="true">
							<g fill="none" stroke="var(--line)" stroke-width="1">
								<path d="M0 22H480M0 62H480M0 102H480M58 0V125M172 0V125M292 0V125M420 0V125" />
								<path d="M0 9H480" stroke-dasharray="1 9" stroke-width="6" />
								<path d="M0 80H135L171 44H282L311 73H480" stroke="var(--ink)" stroke-width="3" />
								<path d="M58 80l39 24h118l60 -60" stroke="var(--blue)" stroke-width="2" />
								<circle cx="58" cy="80" r="8" fill="var(--ink)" />
								<circle cx="172" cy="44" r="10" fill="var(--accent)" stroke="var(--ink)" stroke-width="2" />
								<circle cx="275" cy="44" r="7" fill="var(--surface)" stroke="var(--ink)" stroke-width="3" />
								<circle cx="172" cy="104" r="6" fill="var(--blue)" />
								<path d="M420 61l12 12-12 12-12-12z" fill="var(--ink)" />
							</g>
						</svg>
						<h2>{zh ? '选择保存点，与当前项目比较' : 'Choose a snapshot to compare'}</h2>
						<p>
							<GitBranch size={16} />{zh
								? '先预览内容变化，恢复时会自动保存当前版本。'
								: 'Review differences first. A safety snapshot is created before restoring.'}
						</p>
						<p>
							<Save size={16} />{zh
								? '手动和恢复保护版本不会自动过期。每日自动保存仅保留最近 30 个。'
								: 'Manual and restore snapshots do not expire. Only the latest 30 daily snapshots are kept.'}
						</p>
						<p>
							<ShieldCheck size={16} />{zh
								? '保留评论、打卡、工时和当前权限。内容历史无法代替独立备份。'
								: 'Comments, check-ins, time records and access are preserved. Keep independent backups.'}
						</p>
					</div>
				{/if}
			</div>
		{/if}
		{#if intent}
			<Confirm {session} {lang} {nav} {project} {intent} {finish} />
		{/if}
	</div>
</section>

<style>
	.version-ui {
		container: versions / inline-size;
		flex: 1;
		min-width: 0;
		min-height: 0;
		display: flex;
		overflow: auto;
		background: var(--paper);
	}
	.archive {
		margin: 0 auto;
		width: min(100%, 1400px);
		padding: clamp(12px, 2.4cqw, 30px);
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.archive :global(.panel) {
		border: 1px solid var(--line);
		background: var(--surface);
		min-width: 0;
	}
	.archive header {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
		margin-bottom: 9px;
		padding-bottom: 14px;
		border-bottom: 2px solid currentColor;
	}
	.heading {
		min-width: 0;
	}
	.header-actions {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	.back {
		max-width: 100%;
		padding-inline: 0;
		color: var(--muted);
	}
	.back span {
		max-width: min(58cqw, 600px);
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}
	h1,
	h2 {
		margin: 0;
		line-height: 1.2;
	}
	h1 {
		font-size: clamp(1.65rem, 3cqw, 2.3rem);
	}
	.notice {
		display: flex;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
		margin-block-end: 10px;
	}
	.notice strong {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.notice a {
		color: var(--blue);
		text-decoration: underline;
	}
	.workspace {
		display: grid;
		grid-template-columns: clamp(250px, 28%, 350px) minmax(0, 1fr);
		gap: 18px;
		min-height: 0;
		margin-top: 8px;
	}
	.catalogue,
	.workspace :global(.version-detail) {
		overflow: auto;
		min-width: 0;
		overscroll-behavior: contain;
	}
	.label,
	.point .type {
		display: flex;
		align-items: center;
		gap: 7px;
		flex-wrap: wrap;
	}
	.label {
		margin-bottom: 10px;
	}
	.label h2 {
		font-size: 1rem;
	}
	.label .digits,
	.point .type :global(svg) {
		margin-inline-start: auto;
	}
	ol {
		list-style: none;
		padding-inline-start: 13px;
		margin: 0;
	}
	li {
		border-inline-start: 1px solid var(--line);
		padding-left: 17px;
		padding-bottom: 9px;
		position: relative;
	}
	.point {
		display: grid;
		gap: 6px;
		max-width: 100%;
		grid-template-columns: minmax(0, 1fr);
		padding: 11px 12px;
		color: var(--ink);
		text-decoration: none;
		background: var(--surface);
		border: 1px solid var(--line);
		font-size: 0.87rem;
	}
	.point:before {
		content: '';
		position: absolute;
		top: 17px;
		left: -5px;
		width: 9px;
		height: 9px;
		background: var(--surface);
		border: 1px solid var(--ink);
		border-radius: 50%;
	}
	.point.restored:before,
	.point.before_restore:before {
		border-radius: 0;
		transform: rotate(45deg);
		background: var(--accent);
	}
	.point:hover {
		border-color: var(--muted);
	}
	.point.current {
		border-color: var(--ink);
		box-shadow: inset 4px 0 var(--accent);
	}
	.point.current:before {
		background: var(--ink);
		outline: 2px solid var(--accent);
	}
	.type,
	.when,
	.totals {
		font-size: 0.76rem;
		color: var(--muted);
		overflow-wrap: anywhere;
		line-height: 1.5;
	}
	.type .digits {
		font-weight: 600;
		color: var(--ink);
	}
	.when {
		border-top: 1px solid var(--line);
		padding-top: 6px;
	}
	.intro {
		padding: clamp(20px, 4cqw, 54px);
		max-width: 100%;
		align-self: start;
		overflow: auto;
		max-height: 100%;
	}
	.trace {
		max-width: 100%;
		width: 520px;
		display: block;
		margin-bottom: 24px;
	}
	.intro p {
		display: flex;
		gap: 9px;
		align-items: flex-start;
		line-height: 1.55;
		color: var(--muted);
	}
	.intro p :global(svg) {
		flex: none;
		margin-top: 3px;
	}
	@container versions (max-width:760px) {
		.archive {
			display: block;
		}
		.workspace {
			display: block;
			padding-bottom: 84px;
		}
		.archive.selected .catalogue,
		.intro {
			display: none;
		}
		.catalogue,
		.workspace :global(.version-detail) {
			overflow: visible;
		}
		.heading {
			width: 100%;
		}
		.back span {
			max-width: 78cqw;
		}
		.archive header {
			gap: 4px;
			padding-block-end: 8px;
		}
		.header-actions {
			margin-left: auto;
		}
		.archive.selected h1 {
			font-size: 1.3rem;
		}
		.archive.selected .heading {
			display: none;
		}
		.archive.selected .header-actions {
			margin: 0;
			justify-content: space-between;
			width: 100%;
		}
	}
	@media (max-height: 500px) {
		.archive {
			display: block;
		}
		.workspace {
			min-height: 60dvh;
		}
		.workspace :global(.version-detail) {
			overflow: visible;
		}
		.catalogue {
			max-height: 82dvh;
		}
	}
</style>
