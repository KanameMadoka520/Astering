<script lang="ts">
	import { onDestroy } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { ChevronRight, ChevronLeft, RotateCcw } from '@lucide/svelte'
	import { snapshot, revisions, restore, revoke } from './api'
	import {
		entryURL,
		problem,
		page,
		denied,
		can,
		kindName,
		bins,
		type Context,
		type Entry,
		type Space,
	} from './model'
	import { dateTime } from '../notes/model'
	import { zoneFor } from '../history/dates'
	import { size } from '../drive/model'
	import { prepareCompassHtml } from './readerHtml'
	import Modal from '../drive/Modal.svelte'
	import Issue from '../shell/Issue.svelte'
	import Article from './Article.svelte'
	let { session, lang, nav, space, item }: Context & { space?: Space; item?: Entry } = $props()
	const life = new AbortController()
	onDestroy(() => life.abort())
	let row = $derived(item!),
		zh = $derived(lang === 'zh-CN')
	let zone = $derived(zoneFor(session.user.settings?.timezone))
	let n = $derived(page(nav.url.searchParams.get('page')))
	let revision = $derived(
		nav.url.searchParams.has('revision') ? page(nav.url.searchParams.get('revision')) : row.revision,
	)
	const index = createQuery(() => revisions(session, row.id, n))
	const version = createQuery(() => snapshot(session, row, revision))
	let history = $derived(version.data?.revision === revision ? version.data : undefined)
	let stale = $derived(denied(index.error) || denied(version.error))
	let chosen = $state.raw<{ item: Entry; revision: number }>()
	let busy = $state(false),
		error = $state('')
	let selected = $state<HTMLElement>()
	let authorized = $derived(
		can(Math.min(row.max_permission, space!.max_permission)).write && row.state !== 'trashed',
	)
	function pick(selectedRevision: number, page: number) {
		nav.go(entryURL(row.id) + '/history?revision=' + selectedRevision + '&page=' + page)
		if (selected) selected.scrollTop = 0
	}
	async function submit() {
		if (
			!chosen ||
			busy ||
			stale ||
			!authorized ||
			row.revision !== chosen.item.revision ||
			revision !== chosen.revision
		)
			return
		busy = true
		error = ''
		try {
			await restore(session, chosen.item, chosen.revision, life.signal)
			if (!life.signal.aborted) nav.go(entryURL(row.id), true)
		} catch (e) {
			error = problem(e, zh)
			chosen = undefined
			if (denied(e)) revoke(session, row.space_id, row.id)
		} finally {
			busy = false
		}
	}
</script>

<div class="cs-page">
	<div class="cs-inner">
		{#if stale}<p class="issue">{zh ? '已无法访问该版本。' : 'Version unavailable.'}</p>
		{:else}
			<div class="line tools">
				<h1 class="cs-title">{zh ? '版本历史' : 'History'}</h1>
				<div class="grow"></div>
				{#if authorized && history && revision !== row.revision}
					<button class="action yellow" onclick={() => (chosen = { item: row, revision })}>
						<RotateCcw size={15} />{zh ? '恢复这一版' : 'Restore version'}
					</button>
				{/if}
			</div>
			{#if error}<p role="alert" class="issue">{error}</p>{/if}
			<div class="layout">
				<section class="versions">
					{#if index.isError}<Issue {lang} error={index.error} retry={() => index.refetch()} />{/if}
					{#each index.data?.rows ?? [] as r (r.revision)}
						<button
							class="version"
							aria-pressed={r.revision === revision}
							onclick={() => pick(r.revision!, n)}
						>
							<small class="digits">REV {r.revision} · {size(r.content_bytes)}</small>
							<b>{r.title}</b><small>{dateTime(r.created, zone, lang, true)} · #{r.updated_by_id}</small>
						</button>
					{/each}
					{#if (index.data?.pages || 1) > 1}<div class="line pager">
							<button
								class="icon-key"
								aria-label={zh ? '上一页' : 'Previous'}
								disabled={n === 1}
								onclick={() => pick(revision, n - 1)}
							>
								<ChevronLeft size={16} />
							</button>{n} / {index.data?.pages}
							<button
								class="icon-key"
								aria-label={zh ? '下一页' : 'Next'}
								disabled={n >= (index.data?.pages ?? 1)}
								onclick={() => pick(revision, n + 1)}
							>
								<ChevronRight size={16} />
							</button>
						</div>{/if}
				</section>
				<div class="cs-paper" bind:this={selected}>
					{#if version.isError}<Issue {lang} error={version.error} retry={() => version.refetch()} />
					{:else if history}
						<small>
							REV {history.revision} · {kindName(history.kind, zh)} · {bins[history.state][zh ? 0 : 1]}
						</small>
						<h2>{history.title}</h2>
						<p>{history.subtitle}</p>
						{#if history.quote}<blockquote>{history.quote}</blockquote>{/if}
						<p>{history.category} · {history.tags.join(' / ')}</p>
						<Article {session} {lang} space={row.space_id} article={prepareCompassHtml(history.content)} />
					{:else}<p role="status">{zh ? '读取修订…' : 'Loading revision…'}</p>{/if}
				</div>
			</div>
		{/if}
	</div>
</div>
{#if chosen}<Modal
		{lang}
		kicker={'REV ' + chosen.revision}
		title={zh ? '恢复这一版？' : 'Restore version?'}
		close={() => (chosen = undefined)}
		locked={busy}
	>
		<p>
			{zh
				? '将以此版内容生成新版本。现有历史、置顶和归档状态都会保留。'
				: 'This creates a new revision. History, pinning and archive state are preserved.'}
		</p>
		{#if chosen.item.revision !== row.revision}<p class="issue">
				{zh ? '最新版本已变化，请重新查看。' : 'Current revision changed. Review first.'}
			</p>{/if}
		{#snippet footer()}<button
				class="action solid"
				disabled={busy || !chosen || chosen.item.revision !== row.revision || revision !== chosen.revision}
				onclick={submit}
			>
				{zh ? '确认恢复' : 'Confirm restore'}
			</button>{/snippet}
	</Modal>{/if}

<style>
	.tools {
		margin-bottom: 16px;
	}
	.layout {
		display: grid;
		grid-template-columns: clamp(218px, 24cqw, 350px) minmax(0, 1fr);
		gap: 14px;
		align-items: start;
	}
	.versions,
	.cs-paper {
		max-height: calc(100dvh - 245px);
		min-height: 120px;
		overflow: auto;
	}
	.version {
		display: grid;
		gap: 7px;
		padding: 14px 12px;
		width: 100%;
		text-align: left;
		background: var(--surface);
		border-bottom: 1px solid var(--line);
		border-left: 4px solid transparent;
	}
	.version[aria-pressed='true'] {
		border-left-color: var(--blue);
		color: var(--blue);
	}
	.version:hover {
		background: color-mix(in srgb, var(--blue) 5%, var(--surface));
	}
	.pager {
		justify-content: center;
	}
	@container compass (max-width:710px) {
		.layout {
			grid-template-columns: minmax(0, 1fr);
		}
		.versions {
			max-height: 25dvh;
		}
		.cs-paper {
			max-height: none;
		}
	}
</style>
