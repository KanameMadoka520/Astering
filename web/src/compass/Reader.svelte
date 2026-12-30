<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { openView } from '../core/viewLoader'
	import { untrack, onDestroy, tick, onMount } from 'svelte'
	import { cloudValue, saveCloud, seedCloud, watchCloud } from '../core/cloudPreferences'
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
		List,
		RotateCcw,
		AArrowUp,
		LockKeyhole,
		UsersRound,
	} from '@lucide/svelte'
	import { saveEntry, purge } from './api'
	import { changeLabel } from './credit'
	import {
		can,
		denied,
		problem,
		entryURL,
		library,
		kindName,
		bins,
		envelope,
		type SectionContext,
		type Entry,
		type Space,
	} from './model'
	import {
		identity,
		localCompassKey,
		parseCompassReadingPrefs,
		compassReadingPrefsKey,
		readCompassJson,
		COMPASS_READING_FONTS,
		COMPASS_READING_SIZES,
	} from './storage'
	import { compassDraftKey, loadCompassDraft } from './drafts'
	import { resolveCompassTheme } from './constants'
	import { prepareCompassHtml, estimateCompassReadingMinutes } from './readerHtml'
	import { dateTime } from '../notes/model'
	import { zoneFor } from '../history/dates'
	import Modal from '../drive/Modal.svelte'
	import Article from './Article.svelte'
	import Signature from './Signature.svelte'
	let { lang, session, nav, verifyAccess, space, item }: SectionContext & { space?: Space; item?: Entry } =
		$props()
	const life = new AbortController()
	const key = untrack(() => compassReadingPrefsKey(identity(session)))
	const initial = untrack(() => item!)
	const draftKey = untrack(() => compassDraftKey(identity(session), initial.space_id, initial.id))
	function readDraft() {
		return loadCompassDraft(localCompassKey(session, draftKey), initial.space_id, initial.id)
	}
	let localDraft = $state(untrack(() => !!readDraft()))
	let zh = $derived(lang === 'zh-CN'),
		row = $derived(item!)
	const readingKey = 'compass.reading'
	let prefs = $state(
		untrack(() => {
			if (cloudValue(session, readingKey) === undefined) {
				const stored = readCompassJson(localCompassKey(session, key))
				if (stored) seedCloud(session, readingKey, parseCompassReadingPrefs(stored))
			}
			return parseCompassReadingPrefs(cloudValue(session, readingKey))
		}),
	)
	onMount(() => watchCloud(session, readingKey, (value) => (prefs = parseCompassReadingPrefs(value))))
	let originalPrefs = untrack(() => ({ ...prefs }))
	let pendingPrefs = $state(untrack(() => ({ ...prefs })))
	let status = $derived(row.state),
		trash = $derived(status === 'trashed')
	let acl = $derived(can(Math.min(row.max_permission, space!.max_permission)))
	let theme = $derived(resolveCompassTheme(row.theme, space?.theme))
	// A change of pin, author metadata or permission need not remount the
	// article's images. A different entry still starts its own display.
	let content = $derived(row.content)
	let entryId = $derived(row.id)
	let prepared = $derived.by(() => {
		entryId
		return prepareCompassHtml(content)
	})
	let hasBody = $derived(!!prepared.text || !!prepared.images.length)
	let reading = $derived(estimateCompassReadingMinutes(content.replace(/<[^>]+>/g, ' ')))
	let hasContents = $derived(prepared.headings.length > 1)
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
		title = $state<HTMLHeadingElement>(),
		actionsTrigger = $state<HTMLButtonElement>(),
		contentsTrigger = $state<HTMLButtonElement>(),
		preferencesTrigger = $state<HTMLButtonElement>(),
		article = $state<Article>(),
		progress = $state(0),
		section = $state(''),
		confirmName = $state('')
	let allowed = $derived(!selected || selected.item.revision === row.revision)
	let canConfirm = $derived(
		allowed &&
			!!selected &&
			!busy &&
			(selected.action === 'trash' ? acl.write : acl.manage && confirmName === row.title),
	)
	let blocked = $state(false)
	let checkingAccess = $state(false)
	let hasLaterSave = $derived(row.revision > 1 || row.updated_by_id !== row.created_by_id)
	let change = $derived(changeLabel(row, zh))
	let writtenAt = $derived(dateTime(row.created, zone, lang, true))
	let savedAt = $derived(dateTime(row.updated, zone, lang, true))
	let bylineDates = $derived(
		new Intl.DateTimeFormat(lang, {
			timeZone: zone,
			dateStyle: 'medium',
			timeStyle: 'medium',
			hourCycle: 'h23',
		}),
	)
	let scope = $derived.by(() => {
		if (!space?.team_id) return localize('compass.visibility.privateSpace', zh ? '私人空间' : 'Private space')
		if (!row.restricted) return localize('compass.visibility.wholeSpace', zh ? '整个空间' : 'Whole space')
		if (row.audience && !row.audience.member_ids.length && !row.audience.team_ids.length)
			return localize('compass.visibility.authorOnly', zh ? '仅作者可见' : 'Only the author')
		return localize(
			'compass.visibility.selectedAudience',
			zh ? '作者和指定成员或组' : 'Author and selected members or groups',
		)
	})
	let historyLink = $derived(entryURL(row.id) + '/history')
	let scopeLink = $derived(entryURL(row.id) + '/edit#compass-visibility')
	let headings: NodeListOf<HTMLElement> | undefined
	const deniedPurge = () =>
		zh ? '已失去永久删除权限。' : 'You no longer have permission to delete this entry forever.'
	$effect(() => {
		if (selected?.action !== 'purge' || acl.manage || busy) return
		selected = undefined
		confirmName = ''
		error = deniedPurge()
		void tick().then(() => title?.focus())
	})
	$effect(() => {
		void prepared
		const root = node
		void tick().then(() => {
			if (root !== node || !root) return
			headings = root.querySelectorAll<HTMLElement>('[id^="compass-section-"]')
			scroll()
		})
	})
	function scroll() {
		if (!node) return
		const extent = node.scrollHeight - node.clientHeight
		progress = extent > 2 ? Math.max(0, Math.min(1, node.scrollTop / extent)) : 0
		if (!headings?.length) return
		const target = node.getBoundingClientRect().top + 64
		let start = 0
		let end = headings.length
		while (start < end) {
			const middle = (start + end) >>> 1
			if (headings[middle]!.getBoundingClientRect().top <= target) start = middle + 1
			else end = middle
		}
		section = headings[progress > 0.995 ? headings.length - 1 : Math.max(0, start - 1)]!.id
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
	async function closeExport() {
		exporting = false
		await restoreFocus(actionsTrigger)
	}
	function closeContents() {
		toc = false
		void restoreFocus(contentsTrigger)
	}
	function openPreferences() {
		originalPrefs = { ...prefs }
		pendingPrefs = { ...prefs }
		settings = true
	}
	function closePreferences() {
		settings = false
		void restoreFocus(preferencesTrigger)
	}
	function savePreferences() {
		const changes = {
			...(pendingPrefs.font !== originalPrefs.font && { font: pendingPrefs.font }),
			...(pendingPrefs.size !== originalPrefs.size && { size: pendingPrefs.size }),
		}
		prefs = { ...prefs, ...changes }
		if (Object.keys(changes).length) saveCloud(session, readingKey, changes)
		closePreferences()
	}
	async function restoreFocus(trigger: HTMLButtonElement | undefined) {
		await tick()
		if (!life.signal.aborted && !session.signal.aborted) trigger?.focus({ preventScroll: true })
	}
	function navigate(event: MouseEvent, href: string) {
		if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.button !== 0) return
		event.preventDefault()
		nav.go(href)
	}
	function ask(action: 'trash' | 'purge') {
		selected = { item: row, action }
		menu = false
		confirmName = ''
	}
	async function act(action: 'pin' | 'archive' | 'restore' | 'trash' | 'purge') {
		if (busy || !acl.write || !allowed || blocked) return
		if ((action === 'pin' || action === 'archive') && status !== 'active') return
		if (action === 'restore' && status === 'active') return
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
				if (action === 'restore' && !life.signal.aborted) {
					await tick()
					title?.focus()
				}
			}
		} catch (e) {
			if (life.signal.aborted || session.signal.aborted) return
			error = problem(e, zh)
			if (denied(e)) {
				if (action === 'purge' && (e as { status?: number }).status === 403) error = deniedPurge()
				await checkReadingAccess()
			} else if ((e as { status: number })?.status === 409)
				void session.cache.invalidateQueries({ queryKey: ['compass', 'entry', initial.id] })
		} finally {
			selected = undefined
			busy = false
		}
	}
	async function checkReadingAccess() {
		if (checkingAccess || life.signal.aborted || session.signal.aborted) return
		blocked = true
		checkingAccess = true
		try {
			const readable = await verifyAccess(initial.space_id, initial.id)
			if (!readable || life.signal.aborted || session.signal.aborted) return
			selected = undefined
			blocked = false
			await tick()
			title?.focus()
		} finally {
			checkingAccess = false
		}
	}
	async function print() {
		printing = true
		menu = false
		error = ''
		const revision = row.revision
		try {
			if ((article && !(await article.printable())) || revision !== row.revision) {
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

<svelte:window
	onstorage={(event) => {
		if (event.key === null || event.key.startsWith('tcymc-compass-draft:v1:')) localDraft = !!readDraft()
	}}
/>

{#if blocked}
	<div class="stage">
		{#if checkingAccess}
			<p role="status">{zh ? '正在重新检查访问权限…' : 'Checking access again…'}</p>
		{:else}
			<p class="issue" role="alert">{zh ? '暂时无法确认访问权限。' : 'Could not verify access.'}</p>
			<button class="action solid" onclick={checkReadingAccess}>
				{localize('sharing.retry', zh ? '重试' : 'Retry')}
			</button>
		{/if}
	</div>
{:else}
	<div class="commands line">
		<div class="grow"></div>
		{#if hasContents}<button
				class="icon-key contents-button"
				bind:this={contentsTrigger}
				aria-label={zh ? '目录' : 'Contents'}
				aria-haspopup="dialog"
				onclick={() => (toc = true)}
			>
				<List size={17} />
			</button>{/if}
		<button
			class="icon-key"
			bind:this={preferencesTrigger}
			aria-label={zh ? '阅读偏好' : 'Reading preferences'}
			aria-haspopup="dialog"
			onclick={openPreferences}
		>
			<AArrowUp size={18} />
		</button>
		{#if acl.write && status === 'active'}<button
				class="icon-key"
				disabled={busy}
				aria-label={zh ? '置顶条目' : 'Pin entry'}
				aria-pressed={row.pinned}
				onclick={() => act('pin')}
			>
				{#if row.pinned}<PinOff size={17} />{:else}<Pin size={17} />{/if}
			</button>{/if}
		{#if acl.write && !trash}
			{const editLabel = $derived(
				localDraft ? (zh ? '继续草稿' : 'Continue draft') : localize('menu.edit', zh ? '编辑' : 'Edit'),
			)}
			<button
				class="action solid"
				aria-label={editLabel}
				disabled={busy}
				onclick={() => nav.go(entryURL(row.id) + '/edit')}
			>
				<PenLine size={16} /><span>{editLabel}</span>
			</button>{/if}
		<button
			class="icon-key"
			bind:this={actionsTrigger}
			aria-label={zh ? '条目操作' : 'Entry actions'}
			aria-haspopup="dialog"
			aria-expanded={menu || exporting}
			disabled={busy || printing}
			onclick={() => (menu = true)}
		>
			<Ellipsis size={18} />
		</button>
	</div>
	<div class="marker" aria-hidden="true"><i style:transform={'scaleX(' + progress + ')'}></i></div>
	{#if localDraft && acl.write && !trash}<p class="draft-note">
			{zh ? '此设备上有未保存的草稿。' : 'Unsaved changes on this device.'}
		</p>{/if}
	{#if error}<p class="cs-stale" role="alert">{error}</p>{/if}
	{#if printing}<p role="status">{zh ? '等待图片加载…' : 'Waiting for images…'}</p>{/if}
	<div class="cs-page reader" data-theme={theme} bind:this={node} onscroll={scroll}>
		<div class={['reader-layout', { 'with-contents': hasContents }]}>
			{#if hasContents}
				<nav class="contents-rail" aria-label={zh ? '目录' : 'Contents'}>
					<strong>{zh ? '目录' : 'Contents'}</strong>
					{#each prepared.headings as h (h.id)}
						<button
							class="section"
							style:--depth={h.level - 1}
							aria-current={section === h.id ? 'location' : undefined}
							onclick={() => jump(h.id)}
						>
							{h.text}
						</button>
					{/each}
				</nav>
			{/if}
			<article
				data-print-entry
				class={prefs.font}
				data-size={prefs.size}
				aria-labelledby="compass-reader-title"
				{@attach (el) => {
					const observer = new ResizeObserver(scroll)
					observer.observe(el)
					return () => observer.disconnect()
				}}
			>
				<div class="accent">
					<small class="digits">
						{kindName(row.kind, zh)} / {bins[status][zh ? 0 : 1]} · REV {row.revision}
						{#if row.pinned}
							· {zh ? '已置顶' : 'Guiding light'}{/if}
					</small>
				</div>
				<h1 id="compass-reader-title" tabindex="-1" bind:this={title} dir="auto">{row.title}</h1>
				{#if row.subtitle}<div class="subtitle">{row.subtitle}</div>{/if}
				<div class="byline">
					<div class="byline-credits">
						<p>
							<span class="credit-person">
								<strong>{localize('compass.people.author', zh ? '作者' : 'Author')}</strong>
								<Signature
									person={row.created_by}
									account={row.created_by_id}
									source={row.created_source}
									{zh}
									original
								/>
							</span>
							{#if row.created && writtenAt}
								<span class="credit-event">
									<time datetime={row.created} title={writtenAt}>
										{bylineDates.format(new Date(row.created))}
									</time>
								</span>
							{/if}
						</p>
						{#if hasLaterSave}
							<p>
								<span class="credit-person">
									<strong>{localize('compass.people.lastEdited', zh ? '最后编辑' : 'Last edited')}</strong>
									<Signature person={row.updated_by} account={row.updated_by_id} source={row.source} {zh} />
								</span>
								{#if savedAt || change}
									<span class="credit-event">
										{#if row.updated && savedAt}
											<time datetime={row.updated} title={savedAt}>
												{bylineDates.format(new Date(row.updated))}
											</time>
										{/if}
										{#if change}<span>{savedAt ? ' ·\u00a0' : ''}{change}</span>{/if}
									</span>
								{/if}
							</p>
						{/if}
					</div>
					<div class="entry-access">
						<span class="scope">
							{#if row.restricted || !space?.team_id}<LockKeyhole size={15} />{:else}<UsersRound
									size={15}
								/>{/if}
							<span>
								<strong>{localize('compass.visibility.label', zh ? '可见范围' : 'Visibility')}</strong>
								{scope}
							</span>
						</span>
						{#if row.can_manage_audience && acl.write && !trash}
							<a class="action frame" href={scopeLink} onclick={(event) => navigate(event, scopeLink)}>
								{localize('compass.visibility.manage', zh ? '管理可见范围' : 'Manage access')}
							</a>
						{/if}
						<a class="action frame" href={historyLink} onclick={(event) => navigate(event, historyLink)}>
							<History size={15} />{localize('compass.history.title', zh ? '版本历史' : 'Version history')}
						</a>
					</div>
				</div>
				{#if reading}<p class="reading-time">{zh ? '约 ' + reading + ' 分钟' : reading + ' min read'}</p>{/if}
				{#if row.category}
					{const href = $derived(library(row.space_id, { category: row.category }, true))}
					<p class="category"><a {href} onclick={(event) => navigate(event, href)}>{row.category}</a></p>
				{/if}
				{#if row.tags.length}
					<ul class="labels" aria-label={zh ? '标签' : 'Tags'}>
						{#each row.tags as tag (tag)}
							{const href = $derived(library(row.space_id, { tag }, true))}
							<li><a {href} onclick={(event) => navigate(event, href)}>#{tag}</a></li>
						{/each}
					</ul>
				{/if}
				{#if status !== 'active'}
					<div class="state-note">
						<p>
							{trash
								? zh
									? '条目在回收站中，恢复后可以编辑。'
									: 'In the trash. Restore it to start editing again.'
								: zh
									? '条目已归档，仍可阅读。'
									: 'Archived. This entry is still available to read.'}
						</p>
						{#if acl.write}<button class="action frame" disabled={busy} onclick={() => act('restore')}>
								{zh ? '恢复到书库' : 'Restore to library'}
							</button>{/if}
						{#if trash && acl.manage}<button
								class="action danger"
								disabled={busy}
								onclick={() => ask('purge')}
							>
								{zh ? '永久删除' : 'Delete permanently'}
							</button>{/if}
					</div>
				{/if}
				{#if row.quote}<blockquote>{row.quote}</blockquote>{/if}
				{#if hasBody}
					<Article bind:this={article} {lang} {session} space={row.space_id} article={prepared} />
				{:else if !row.quote.trim()}
					<div class="empty">
						<p>{zh ? '还没有写下正文。' : 'Nothing written here yet.'}</p>
						{#if acl.write && !trash}
							{const href = $derived(entryURL(row.id) + '/edit')}
							<a class="action frame" {href} onclick={(event) => navigate(event, href)}>
								{zh ? '开始写作' : 'Start writing'}
							</a>
						{/if}
					</div>
				{/if}
				<div class="end" aria-hidden="true">✦</div>
			</article>
		</div>
	</div>
	{#if menu}
		<Modal {lang} kicker={'COMPASS / ' + row.id} title={row.title} close={() => (menu = false)}>
			<div class="menu">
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
							<Archive size={16} />{localize('menu.archive', zh ? '归档' : 'Archive')}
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
					{localize('misc.confirm', zh ? '确认' : 'Confirm')}
				</button>{/snippet}
		</Modal>
	{/if}
	{#if toc}
		<Modal {lang} title={zh ? '目录' : 'Contents'} kicker={row.title} close={closeContents}>
			<div class="menu">
				{#each prepared.headings as h}<button
						class="section"
						aria-current={section === h.id ? 'location' : undefined}
						style:padding-left={h.level * 0.7 + 'em'}
						onclick={() => jump(h.id)}
					>
						{h.text}
					</button>{/each}
			</div>
		</Modal>
	{/if}
	{#if settings}
		<Modal {lang} title={zh ? '阅读偏好' : 'Reading preferences'} kicker={row.title} close={closePreferences}>
			<label class="field">
				<span>{zh ? '字体' : 'Text style'}</span><select bind:value={pendingPrefs.font}>
					{#each COMPASS_READING_FONTS as font}<option value={font}>
							{font === 'serif' ? (zh ? '衬线' : 'Serif') : zh ? '无衬线' : 'Sans'}
						</option>{/each}
				</select>
			</label>
			<label class="field">
				<span>{zh ? '字号' : 'Size'}</span><select bind:value={pendingPrefs.size}>
					{#each COMPASS_READING_SIZES as value, i}<option {value}>
							{(zh ? ['小', '中', '大'] : ['Small', 'Medium', 'Large'])[i]}
						</option>{/each}
				</select>
			</label>
			{#snippet footer()}<button class="action solid" onclick={savePreferences}>
					{zh ? '保存偏好' : 'Save preferences'}
				</button>{/snippet}
		</Modal>
	{/if}
	{#if exporting}
		{#await openView('compass/Export', () => import('./Export.svelte')) then modal}
			<modal.default {session} {lang} space={space!} item={row} close={closeExport} />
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
	.draft-note {
		margin: 0;
		padding: 8px clamp(8px, 2.4cqw, 38px);
		background: var(--paper);
		color: var(--muted);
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
	.contents-rail {
		display: none;
	}
	@container compass (min-width:920px) {
		.contents-button {
			display: none;
		}
		.reader-layout.with-contents {
			display: grid;
			grid-template-columns: minmax(9rem, 13rem) minmax(0, 1fr);
			gap: clamp(12px, 2cqw, 32px);
			max-width: 77rem;
			margin-inline: auto;
			padding-inline: clamp(12px, 2cqw, 32px);
		}
		.contents-rail {
			display: grid;
			position: sticky;
			top: 20px;
			align-self: start;
			max-height: min(65dvh, 36rem);
			overflow: auto;
			margin-block: clamp(20px, 4cqw, 60px);
			padding-inline-start: 12px;
			border-inline-start: 2px solid var(--cs-accent);
		}
		.contents-rail strong {
			padding: 7px 4px;
		}
		.contents-rail button {
			padding: 8px 4px 8px calc(5px + var(--depth) * 5px);
			color: var(--muted);
		}
		.contents-rail button[aria-current='location'] {
			color: var(--ink);
			background: var(--paper);
			font-weight: 720;
		}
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
	.reading-time,
	.category,
	.labels {
		font: 0.83rem/1.64 var(--font);
		color: var(--muted);
	}
	.labels {
		display: flex;
		flex-wrap: wrap;
		gap: 5px 12px;
		list-style: none;
		padding: 0;
		margin: 0 0 1.4em;
	}
	.category {
		margin: 0 0 0.4em;
	}
	:is(.category, .labels) a {
		color: var(--blue);
		text-decoration: underline;
		text-underline-offset: 0.25em;
	}
	.state-note,
	.empty {
		padding: 0.75em 1em;
		border-inline-start: 3px solid var(--cs-accent);
		background: var(--paper);
		margin-block: 0 1.4em;
	}
	:is(.state-note, .empty) p {
		margin: 0;
	}
	:is(.state-note, .empty) .action {
		margin-block-start: 0.5em;
	}
	.empty .action {
		display: inline-flex;
	}
	.byline {
		display: grid;
		gap: 8px;
		padding: 10px 12px;
		border-block: 1px solid var(--line);
		border-inline-start: 2px solid var(--cs-accent);
		background: var(--paper);
		margin: 1em 0;
		overflow-wrap: anywhere;
	}
	.byline-credits {
		display: grid;
		gap: 4px;
	}
	.byline-credits p {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		column-gap: 12px;
		margin: 0;
	}
	.credit-person,
	.credit-event {
		min-inline-size: 0;
		max-inline-size: 100%;
	}
	.credit-person strong,
	.credit-event time {
		white-space: nowrap;
	}
	.byline strong {
		color: var(--ink);
		margin-inline-end: 0.35em;
	}
	.entry-access,
	.scope {
		display: flex;
		gap: 6px;
		align-items: center;
		flex-wrap: wrap;
	}
	.scope {
		flex-wrap: nowrap;
		margin-inline-end: 4px;
	}
	.scope :global(svg) {
		flex: none;
	}
	.entry-access a {
		min-block-size: 44px;
	}
	.reading-time {
		margin: 0 0 0.5em;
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
		.contents-rail,
		.draft-note,
		.state-note,
		.empty .action,
		.entry-access a,
		.marker,
		.end {
			display: none !important;
		}
		article {
			font: 400 12pt/1.7 serif !important;
			padding: 0;
			max-width: none;
		}
		.reader-layout.with-contents {
			display: block;
			padding: 0;
		}
		:is(.category, .labels) a::after {
			content: none !important;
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
