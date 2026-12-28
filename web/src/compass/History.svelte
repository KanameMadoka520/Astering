<script module lang="ts">
	// Retain the focus request if an asynchronously loaded view remounts for this navigation.
	const pendingFocus = new WeakMap<URL, 'list' | 'detail'>()
</script>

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
	let explicit = $derived(nav.url.searchParams.has('revision'))
	let revision = $derived(explicit ? page(nav.url.searchParams.get('revision')) : row.revision)
	let width = $state(0)
	let split = $derived(width >= 760)
	let listTitle = $state<HTMLElement>()
	let detailTitle = $state<HTMLElement>()
	const index = createQuery(() => revisions(session, row.id, n))
	const version = createQuery(() => {
		const options = snapshot(session, row, revision)
		return { ...options, enabled: options.enabled && (explicit || split) }
	})
	let history = $derived(version.data?.revision === revision ? version.data : undefined)
	let missingFailure = $derived((version.error as { status?: number } | null)?.status === 404)
	let checked = $state.raw<unknown>()
	let missing = $derived(missingFailure && checked === version.error)
	let stale = $derived(denied(index.error) || (denied(version.error) && !missing))
	let chosen = $state.raw<{ item: Entry; revision: number }>()
	let busy = $state(false),
		error = $state('')
	let selected = $state<HTMLElement>()
	let list = $derived(zh ? '保存的版本' : 'Saved versions')
	let authorized = $derived(
		can(Math.min(row.max_permission, space!.max_permission)).write && row.state !== 'trashed',
	)
	$effect(() => {
		if (!missingFailure || missing || denied(index.error)) return
		// A revision 404 can also mean the entry is gone. Check access again before showing the list.
		const failure = version.error
		const controller = new AbortController()
		const options = revisions(session, row.id, n)
		void options
			.queryFn({ signal: controller.signal })
			.then((result) => {
				if (controller.signal.aborted) return
				session.cache.setQueryData(options.queryKey, result)
				checked = failure
			})
			.catch(() => {})
		return () => controller.abort()
	})
	$effect(() => {
		const url = nav.url
		const target = pendingFocus.get(url)
		const heading = target === 'list' ? listTitle : target === 'detail' ? detailTitle : undefined
		if (!heading) return
		const frame = requestAnimationFrame(() => {
			if (nav.url !== url || !heading.isConnected) return
			heading.focus({ preventScroll: true })
			pendingFocus.delete(url)
		})
		return () => cancelAnimationFrame(frame)
	})
	function address(selectedRevision?: number, page = n) {
		const params = new URLSearchParams()
		if (selectedRevision) params.set('revision', String(selectedRevision))
		if (page > 1) params.set('page', String(page))
		return entryURL(row.id) + '/history' + (params.size ? '?' + params : '')
	}
	function navigate(href: string, focus?: 'list' | 'detail', replace = false) {
		const previous = nav.url
		nav.go(href, replace)
		if (focus && previous !== nav.url) pendingFocus.set(nav.url, focus)
	}
	function pick(event: MouseEvent, selectedRevision?: number) {
		if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.button !== 0) return
		event.preventDefault()
		navigate(address(selectedRevision), split ? undefined : selectedRevision ? 'detail' : 'list')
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
			const restored = await restore(session, chosen.item, chosen.revision, life.signal)
			if (!life.signal.aborted) {
				chosen = undefined
				navigate(address(restored.revision, 1), 'detail', true)
			}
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
				<h1 class="cs-title">{zh ? '版本历史' : 'Version history'}</h1>
				<div class="grow"></div>
				{#if authorized && history && revision !== row.revision}
					<button class="action yellow" onclick={() => (chosen = { item: row, revision })}>
						<RotateCcw size={15} />{zh ? '恢复这一版' : 'Restore version'}
					</button>
				{/if}
			</div>
			{#if error}<p role="alert" class="issue">{error}</p>{/if}
			<div class={['layout', { split }]} bind:clientWidth={width}>
				{#if split || !explicit}
					<section class="versions" aria-label={list}>
						<h2 class="list-title" tabindex="-1" bind:this={listTitle}>{list}</h2>
						{#if index.isError}<Issue {lang} error={index.error} retry={() => index.refetch()} />{/if}
						{#each index.data?.rows ?? [] as r (r.revision)}
							<a
								class="version"
								aria-current={r.revision === revision ? 'true' : undefined}
								href={address(r.revision)}
								onclick={(event) => pick(event, r.revision)}
							>
								<small class="digits">
									REV {r.revision} · {size(r.content_bytes)}
									{#if r.revision === row.revision}
										· {zh ? '当前版本' : 'Current'}{/if}
								</small>
								<b>{r.title}</b><small>{dateTime(r.created, zone, lang, true)} · #{r.updated_by_id}</small>
							</a>
						{/each}
						{#if (index.data?.pages || 1) > 1}<div class="line pager">
								<button
									class="icon-key"
									aria-label={zh ? '上一页' : 'Previous'}
									disabled={n === 1}
									onclick={() => nav.go(address(explicit ? revision : undefined, n - 1))}
								>
									<ChevronLeft size={16} />
								</button>{n} / {index.data?.pages}
								<button
									class="icon-key"
									aria-label={zh ? '下一页' : 'Next'}
									disabled={n >= (index.data?.pages ?? 1)}
									onclick={() => nav.go(address(explicit ? revision : undefined, n + 1))}
								>
									<ChevronRight size={16} />
								</button>
							</div>{/if}
					</section>{/if}
				{#if split || explicit}
					<section
						class="cs-paper"
						aria-label={zh ? `版本 ${revision}` : `Version ${revision}`}
						bind:this={selected}
					>
						{#if !split}<a class="action return" href={address()} onclick={(event) => pick(event)}>
								<ChevronLeft size={16} />{zh ? '返回版本列表' : 'Back to the list'}
							</a>{/if}
						<h2 class="list-title" tabindex="-1" bind:this={detailTitle}>
							{zh ? `版本 ${revision}` : `Version ${revision}`}
						</h2>
						{#if missing}<p role="status">{zh ? '该版本不存在。' : 'This revision does not exist.'}</p>
						{:else if version.isError}<Issue {lang} error={version.error} retry={() => version.refetch()} />
						{:else if history}
							<small>
								{kindName(history.kind, zh)} · {bins[history.state][zh ? 0 : 1]}
							</small>
							<h3>{history.title}</h3>
							{#if row.state === 'trashed'}<p class="issue">
									{zh ? '请先从废纸篓恢复条目。' : 'Restore the entry from the trash first.'}
								</p>{/if}
							{#if history.subtitle}<p>{history.subtitle}</p>{/if}
							{#if history.quote}<blockquote>{history.quote}</blockquote>{/if}
							{#if history.category || history.tags.length}
								<p>{[history.category, history.tags.join(' / ')].filter(Boolean).join(' · ')}</p>
							{/if}
							<Article {session} {lang} space={row.space_id} article={prepareCompassHtml(history.content)} />
						{:else}<p role="status">{zh ? '读取修订…' : 'Loading revision…'}</p>{/if}
					</section>{/if}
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
		grid-template-columns: minmax(0, 1fr);
		gap: 14px;
		align-items: start;
	}
	.layout.split {
		grid-template-columns: clamp(218px, 24cqw, 350px) minmax(0, 1fr);
	}
	.split .versions,
	.split .cs-paper {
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
		text-decoration: none;
		background: var(--surface);
		border-bottom: 1px solid var(--line);
		border-left: 4px solid transparent;
	}
	.version b {
		text-decoration: underline;
		text-underline-offset: 0.18em;
	}
	.version[aria-current='true'] {
		border-left-color: var(--blue);
		color: var(--blue);
	}
	.version:hover {
		background: color-mix(in srgb, var(--blue) 5%, var(--surface));
	}
	.pager {
		justify-content: center;
	}
	.list-title {
		font-size: 1.05rem;
		margin: 0 0 10px;
	}
	.return {
		width: fit-content;
		margin-bottom: 10px;
	}
</style>
