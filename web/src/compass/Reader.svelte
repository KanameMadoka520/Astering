<script lang="ts">
	import { openView } from '../core/viewLoader'
	import { untrack, onDestroy, tick } from 'svelte'
	import {
		PenLine,
		Pin,
		PinOff,
		History,
		Ellipsis,
		Archive,
		Download,
		Printer,
		Trash2,
		ChevronLeft,
		List,
		RotateCcw,
		AArrowUp,
	} from '@lucide/svelte'
	import { saveEntry, purge, revoke } from './api'
	import {
		can,
		denied,
		problem,
		entryURL,
		library,
		kindName,
		bins,
		envelope,
		type Context,
		type Entry,
		type Space,
	} from './model'
	import {
		identity,
		parseCompassReadingPrefs,
		compassReadingPrefsKey,
		readCompassJson,
		writeCompassStorage,
		COMPASS_READING_FONTS,
		COMPASS_READING_SIZES,
	} from './storage'
	import { previous } from './positions'
	import { resolveCompassTheme } from './constants'
	import { prepareCompassHtml, estimateCompassReadingMinutes } from './readerHtml'
	import { dateTime } from '../notes/model'
	import { zoneFor } from '../history/dates'
	import Modal from '../drive/Modal.svelte'
	import Article from './Article.svelte'
	let { lang, session, nav, space, item }: Context & { space?: Space; item?: Entry } = $props()
	const life = new AbortController()
	const key = untrack(() => compassReadingPrefsKey(identity(session)))
	const initial = untrack(() => item!)
	let zh = $derived(lang === 'zh-CN'),
		row = $derived(item!)
	let prefs = $state(parseCompassReadingPrefs(readCompassJson(key)))
	let status = $derived(row.state),
		trash = $derived(status === 'trashed')
	let acl = $derived(can(Math.min(row.max_permission, space!.max_permission)))
	let theme = $derived(resolveCompassTheme(row.theme, space?.theme))
	let prepared = $derived(prepareCompassHtml(row.content))
	let reading = $derived(estimateCompassReadingMinutes(row.content.replace(/<[^>]+>/g, ' ')))
	let zone = $derived(zoneFor(session.user.settings?.timezone))
	let menu = $state(false),
		toc = $state(false),
		settings = $state(false),
		exporting = $state(false),
		busy = $state(false),
		printing = $state(false),
		error = $state('')
	let selected = $state.raw<{ item: Entry; action: 'trash' | 'purge' }>()
	let node = $state<HTMLElement>(),
		article = $state<Article>(),
		progress = $state(0),
		confirmName = $state('')
	let allowed = $derived(!selected || selected.item.revision === row.revision)
	let canConfirm = $derived(
		allowed &&
			!!selected &&
			!busy &&
			(selected.action === 'trash' ? acl.write : acl.manage && confirmName === row.title),
	)
	let blocked = $state(false)
	function scroll() {
		if (!node) return
		const extent = node.scrollHeight - node.clientHeight
		progress = extent > 0 ? Math.max(0, Math.min(1, node.scrollTop / extent)) : 1
	}
	async function jump(id: string) {
		toc = false
		await tick()
		const found = node?.querySelector<HTMLElement>('#' + id)
		if (!found) return
		found.tabIndex = -1
		found.focus({ preventScroll: true })
		found.scrollIntoView({
			block: 'start',
			behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
		})
	}
	function back() {
		const url = previous(session, row.space_id)?.url
		nav.go(url ?? library(row.space_id, { state: row.state }))
	}
	function ask(action: 'trash' | 'purge') {
		selected = { item: row, action }
		menu = false
		confirmName = ''
	}
	async function act(action: 'pin' | 'archive' | 'restore' | 'trash' | 'purge') {
		if (busy || !acl.write || !allowed || blocked) return
		if ((action === 'purge' || action === 'trash') && (!canConfirm || selected?.action !== action)) return
		const current = row
		busy = true
		error = ''
		menu = false
		try {
			if (action === 'purge') {
				await purge(session, current, life.signal)
				if (!life.signal.aborted) nav.go(library(current.space_id, { state: 'trashed' }), true)
			} else {
				const changes =
					action === 'pin'
						? { pinned: !current.pinned }
						: {
								state:
									action === 'trash'
										? ('trashed' as const)
										: action === 'archive'
											? ('archived' as const)
											: ('active' as const),
							}
				await saveEntry(session, current.space_id, envelope(current, changes), life.signal, current.id)
			}
		} catch (e) {
			error = problem(e, zh)
			if (denied(e)) {
				blocked = true
				revoke(session, initial.space_id, initial.id)
			} else if ((e as { status: number })?.status === 409)
				void session.cache.invalidateQueries({ queryKey: ['compass', 'entry', initial.id] })
		} finally {
			selected = undefined
			busy = false
		}
	}
	async function print() {
		printing = true
		menu = false
		error = ''
		const revision = row.revision
		try {
			if (!(await article?.printable()) || revision !== row.revision) {
				error = zh
					? '内容有更新或图片仍在读取。请稍后再试。'
					: 'Still loading images or content changed. Retry.'
				return
			}
			if (!life.signal.aborted && !session.signal.aborted) window.print()
		} finally {
			printing = false
		}
	}
	onDestroy(() => life.abort())
</script>

{#if blocked}<p class="issue">{error}</p>
{:else}
	<div class="commands line">
		<button class="action" aria-label={zh ? '书库' : 'Library'} onclick={back}>
			<ChevronLeft size={17} /><span>{zh ? '书库' : 'Library'}</span>
		</button>
		<div class="grow"></div>
		{#if prepared.headings.length}<button
				class="icon-key"
				aria-label={zh ? '目录' : 'Contents'}
				onclick={() => (toc = true)}
			>
				<List size={17} />
			</button>{/if}
		<button
			class="icon-key"
			aria-label={zh ? '阅读偏好' : 'Reading preferences'}
			onclick={() => (settings = true)}
		>
			<AArrowUp size={18} />
		</button>
		{#if acl.write && !trash}<button
				class="icon-key"
				disabled={busy}
				aria-label={zh ? '置顶条目' : 'Pin entry'}
				aria-pressed={row.pinned}
				onclick={() => act('pin')}
			>
				{#if row.pinned}<PinOff size={17} />{:else}<Pin size={17} />{/if}
			</button>
			<button
				class="action solid"
				aria-label={zh ? '编辑' : 'Edit'}
				disabled={busy}
				onclick={() => nav.go(entryURL(row.id) + '/edit')}
			>
				<PenLine size={16} /><span>{zh ? '编辑' : 'Edit'}</span>
			</button>{/if}
		<button
			class="icon-key"
			aria-label={zh ? '条目操作' : 'Entry actions'}
			disabled={busy || printing}
			onclick={() => (menu = true)}
		>
			<Ellipsis size={18} />
		</button>
	</div>
	<div class="marker"><i style:transform={'scaleX(' + progress + ')'}></i></div>
	{#if error}<p class="cs-stale" role="alert">{error}</p>{/if}
	{#if printing}<p role="status">{zh ? '等待图片加载…' : 'Waiting for images…'}</p>{/if}
	<div class="cs-page reader" data-theme={theme} bind:this={node} onscroll={scroll}>
		<article
			data-print-entry
			class={prefs.font}
			data-size={prefs.size}
			{@attach (el) => {
				const observer = new ResizeObserver(scroll)
				observer.observe(el)
				return () => observer.disconnect()
			}}
		>
			<div class="accent">
				<small class="digits">
					{kindName(row.kind, zh)} / {bins[status][zh ? 0 : 1]} · REV {row.revision}
				</small>
			</div>
			<h1>{row.title}</h1>
			{#if row.subtitle}<div class="subtitle">{row.subtitle}</div>{/if}
			<p class="byline">
				{dateTime(row.updated, zone, lang, true)} · {row.updated_by_id === session.user.id
					? zh
						? '我'
						: 'Me'
					: '#' + row.updated_by_id}
				{#if reading}
					· {zh ? '约 ' + reading + ' 分钟' : reading + ' min read'}{/if}
			</p>
			{#if row.category || row.tags.length}<div class="labels">
					{row.category}
					{row.tags.map((tag) => '#' + tag).join(' ')}
				</div>{/if}
			{#if row.quote}<blockquote>{row.quote}</blockquote>{/if}
			<Article bind:this={article} {lang} {session} space={row.space_id} article={prepared} />
			<div class="end">✦</div>
		</article>
	</div>
	{#if menu}
		<Modal {lang} kicker={'COMPASS / ' + row.id} title={row.title} close={() => (menu = false)}>
			<div class="menu">
				<button class="action" onclick={() => nav.go(entryURL(row.id) + '/history')}>
					<History size={16} />{zh ? '版本历史' : 'Version history'}
				</button>
				<button
					class="action"
					onclick={() => {
						menu = false
						exporting = true
					}}
				>
					<Download size={16} />{zh ? '导出条目' : 'Export entry'}
				</button>
				<button class="action" onclick={print}>
					<Printer size={16} />{zh ? '打印或保存为 PDF' : 'Print or save PDF'}
				</button>
				{#if acl.write}
					{#if status === 'active'}
						<button class="action" onclick={() => act('archive')}>
							<Archive size={16} />{zh ? '归档' : 'Archive'}
						</button>
					{:else}
						<button class="action" onclick={() => act('restore')}>
							<RotateCcw size={16} />{zh ? '恢复到书库' : 'Restore to library'}
						</button>
					{/if}
					{#if !trash}<button class="action danger" onclick={() => ask('trash')}>
							<Trash2 size={16} />{zh ? '移到回收站' : 'Move to trash'}
						</button>
					{:else if acl.manage}<button class="action danger" onclick={() => ask('purge')}>
							<Trash2 size={16} />{zh ? '永久删除' : 'Delete permanently'}
						</button>{/if}
				{/if}
			</div>
		</Modal>
	{/if}
	{#if selected}
		<Modal
			{lang}
			title={selected.action === 'purge'
				? zh
					? '永久删除条目及全部版本？'
					: 'Delete entry and history forever?'
				: zh
					? '移到回收站？'
					: 'Move to trash?'}
			kicker={'REV ' + selected.item.revision}
			close={() => (selected = undefined)}
			locked={busy}
		>
			<p>{row.title}</p>
			{#if selected.action === 'purge'}
				<p>
					{zh
						? '全部历史版本会一并删除，无法撤销。网盘原件会保留。'
						: 'The entire revision history will be lost. Files remain in Drive.'}
				</p>
				<label class="field">
					{zh ? '输入完整标题确认' : 'Type the full title'}<input bind:value={confirmName} />
				</label>
			{:else}<p>
					{zh
						? '保留正文和历史并解除置顶，你仍可从回收站恢复。'
						: 'Keeps text and history. Unpins this entry. You can restore it later.'}
				</p>{/if}
			{#if !allowed}<p class="issue">
					{zh ? '已有更新，请重新确认。' : 'The entry changed. Review first.'}
				</p>{/if}
			{#snippet footer()}<button
					class="action danger"
					disabled={!canConfirm}
					onclick={() => selected && act(selected.action)}
				>
					{zh ? '确认' : 'Confirm'}
				</button>{/snippet}
		</Modal>
	{/if}
	{#if toc}
		<Modal {lang} title={zh ? '目录' : 'Contents'} kicker={row.title} close={() => (toc = false)}>
			<div class="menu">
				{#each prepared.headings as h}<button
						class="section"
						style:padding-left={h.level * 0.7 + 'em'}
						onclick={() => jump(h.id)}
					>
						{h.text}
					</button>{/each}
			</div>
		</Modal>
	{/if}
	{#if settings}
		<Modal
			{lang}
			title={zh ? '阅读偏好' : 'Reading preferences'}
			kicker={row.title}
			close={() => (settings = false)}
		>
			<label class="field">
				{zh ? '字体' : 'Text style'}<select bind:value={prefs.font}>
					{#each COMPASS_READING_FONTS as font}<option value={font}>
							{font === 'serif' ? (zh ? '衬线' : 'Serif') : zh ? '无衬线' : 'Sans'}
						</option>{/each}
				</select>
			</label>
			<label class="field">
				{zh ? '字号' : 'Size'}<select bind:value={prefs.size}>
					{#each COMPASS_READING_SIZES as value, i}<option {value}>
							{(zh ? ['小', '中', '大'] : ['Small', 'Medium', 'Large'])[i]}
						</option>{/each}
				</select>
			</label>
			{#snippet footer()}<button
					class="action solid"
					onclick={() => {
						writeCompassStorage(key, JSON.stringify(prefs))
						settings = false
					}}
				>
					{zh ? '保存偏好' : 'Save preferences'}
				</button>{/snippet}
		</Modal>
	{/if}
	{#if exporting}
		{#await openView('compass/Export', () => import('./Export.svelte')) then modal}
			<modal.default {session} {lang} space={space!} item={row} close={() => (exporting = false)} />
		{/await}
	{/if}
{/if}

<style>
	.commands {
		justify-content: flex-end;
		gap: 4px;
		padding: 4px clamp(4px, 2.4cqw, 38px);
	}
	.commands [aria-pressed='true'] {
		color: var(--blue);
	}
	.marker {
		height: 2px;
		background: var(--line);
	}
	.marker i {
		display: block;
		width: 100%;
		height: 100%;
		background: var(--blue);
		transform-origin: left;
	}
	.reader {
		background: var(--surface);
	}
	article {
		max-width: 42em;
		padding: clamp(18px, 4cqw, 60px) min(2em, 5cqw);
		margin: 0 auto;
	}
	article.serif {
		font-family: var(--book);
	}
	article[data-size='small'] {
		font-size: 1rem;
	}
	article[data-size='medium'] {
		font-size: 1.12rem;
	}
	article[data-size='large'] {
		font-size: 1.3rem;
	}
	h1 {
		font-size: clamp(1.7rem, 2.24em, 3.8rem);
		line-height: 1.26;
		letter-spacing: -0.03em;
		text-wrap: pretty;
		margin: 0.52em 0;
	}
	.subtitle {
		font-size: 1.1em;
		line-height: 1.6;
	}
	.accent {
		display: flex;
		align-items: center;
		color: var(--cs-accent);
		gap: 10px;
	}
	.accent:before {
		content: '';
		height: 4px;
		width: 32px;
		background: currentColor;
	}
	.byline,
	.labels {
		font: 0.83rem/1.64 var(--font);
		color: var(--muted);
	}
	.labels {
		margin-bottom: 1.4em;
	}
	.byline {
		padding-bottom: 1.3em;
		border-bottom: 1px solid var(--line);
		margin: 1em 0;
	}
	blockquote {
		margin: 1.8em 0;
		border-left: 3px solid var(--cs-accent);
		padding: 0.5em 1.25em;
		font-size: 1.14em;
		line-height: 1.76;
		white-space: pre-line;
	}
	.end {
		text-align: center;
		margin: 3em 0 1em;
		color: var(--muted);
	}
	.menu {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
	}
	.menu button {
		justify-content: flex-start;
		border-bottom: 1px solid var(--line);
		padding: 10px;
		min-height: 44px;
	}
	.section {
		text-align: left;
	}
	.section:hover {
		background: var(--paper);
	}
	.field + .field {
		margin-top: 16px;
	}
	@container compass (max-width:420px) {
		.commands {
			padding-inline: 6px;
			gap: 0;
		}
		.commands .action {
			padding: 0;
			justify-content: center;
			min-width: 44px;
		}
		.commands .action span {
			display: none;
		}
	}
	@container compass (max-width:470px) {
		h1 {
			font-size: 1.62em;
		}
	}
	@media print {
		:global(html:has([data-print-entry])),
		:global(body:has([data-print-entry])),
		:global(body:has([data-print-entry]) :is(#app, .below, main, .cs, .cs-page)) {
			display: block !important;
			overflow: visible !important;
			height: auto !important;
			max-height: none !important;
			margin: 0 !important;
			padding: 0 !important;
			container-type: normal !important;
			color: black !important;
			background: white !important;
		}
		:global(body:has([data-print-entry]) :is(.mast, #rail, .cs-head, dialog, .cs-stale)),
		.commands,
		.marker,
		.end {
			display: none !important;
		}
		article {
			font: 400 12pt/1.7 serif !important;
			padding: 0;
			max-width: none;
		}
		article :global(:is(h1, h2, h3, h4)) {
			break-after: avoid;
		}
		article :global(.compass-figure) {
			break-inside: avoid;
		}
		article :global(img) {
			max-height: 200mm !important;
		}
		article :global(a[href]::after) {
			content: ' (' attr(href) ')';
			font-size: 0.84em;
		}
	}
</style>
