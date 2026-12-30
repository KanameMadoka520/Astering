<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { onDestroy, tick, untrack } from 'svelte'
	import {
		ChevronLeft,
		ChevronRight,
		Plus,
		RefreshCw,
		Copy,
		ArrowDownLeft,
		Sparkles,
		ListChecks,
	} from '@lucide/svelte'
	import Issue from '../shell/Issue.svelte'
	import Modal from '../drive/Modal.svelte'
	import Recorder from './Recorder.svelte'
	import {
		manual,
		quote,
		stamp,
		receiptUpdate,
		dateTime,
		followed,
		target,
		type Article,
		type Context,
		type Page,
		type Receipt,
	} from './model'
	import { preferenceQuery } from './preferences'
	import { zoneFor } from '../history/dates'
	import { segmentQuery, latest, append as saveSegment, record, changed } from './api'
	import { stageDraft } from './handoff'
	import type { AsterNoteSegmentWritable } from '@sdk/types.gen'
	let {
		session,
		lang,
		nav,
		note,
		append,
		active,
		match,
		locked,
		recording = $bindable(false),
		pendingCaption = $bindable(false),
		segmentDraft = $bindable(false),
	}: Context & {
		note: Article
		append: (s: string) => boolean
		match?: number
		active: boolean
		locked: boolean
		recording: boolean
		pendingCaption: boolean
		segmentDraft: boolean
	} = $props()
	const id = untrack(() => note.id)
	const life = new AbortController()
	let zh = $derived(lang === 'zh-CN')
	let positions = $state([0]),
		index = $state(0),
		last = $state(true),
		pinned = $state<number>()
	let cursor = $derived(last ? -1 : positions[index])
	let block = $state<HTMLElement>()
	let selection = $state<number[]>([]),
		fragment = $state('')
	let frozen = $state.raw<Page>()
	const request = createQuery(() => segmentQuery(session, id, cursor))
	const lastSegmentID = () => session.cache.getQueryData<Page>(latest(id))?.next
	let readAccessLost = $derived([401, 403, 404].includes((request.error as { status?: number })?.status ?? 0))
	let canWrite = $derived(note.role !== 'viewer' && !readAccessLost)
	let recorderMounted = $state(untrack(() => canWrite))
	const preferences = createQuery(() => ({ ...preferenceQuery(session), enabled: canWrite }))
	let zone = $derived(preferences.data?.live_notes_timezone || zoneFor(session.user.settings?.timezone))
	let page = $derived(readAccessLost ? undefined : (frozen ?? request.data))
	let rows = $derived(page?.items ?? [])
	let all = $derived(rows.length > 0 && rows.every((r) => selection.includes(r.id)))
	let text = $derived(readAccessLost ? '' : fragment || quote(rows, selection, zone, lang))
	let matchMissing = $derived(!last && pinned && index === 0 && rows[0]?.id !== pinned && !request.isPending)
	let sending = $state(false),
		draft = $state(''),
		intent = $state<'organize' | 'plan'>('organize')
	let added = $state(''),
		copied = $state(false),
		copyError = $state(false)
	let manualOpen = $state(false),
		saving = $state(false),
		failed = $state(false),
		sentence = $state(''),
		start = $state(0),
		end = $state(0),
		clock = $state(''),
		mirror = $state(false)
	let raw = $state.raw<AsterNoteSegmentWritable>()
	let tooLarge = $state(false)
	let reloadArticle = false
	let notifyTabs = false
	let refreshTimer: ReturnType<typeof setTimeout> | undefined
	let latestReceiptCount = 0
	let reconciledCount = 0
	let catchingUp = false
	// A second client can append between opening an article and following
	// a link into the same transcript. Re-read the authoritative revision
	// and byte counters once per advance. Never overwrite the editor.
	$effect(() => {
		const observed = request.data?.total
		if (
			!observed ||
			observed <= note.segment_count ||
			observed <= reconciledCount ||
			request.isFetching ||
			request.isError ||
			recording ||
			saving
		)
			return
		reconciledCount = observed
		untrack(() => {
			if (life.signal.aborted || session.signal.aborted) return
			changed(session)
			void session.cache.invalidateQueries({ queryKey: record(id), exact: true }, { cancelRefetch: false })
		})
	})
	function reset() {
		selection = []
		fragment = ''
		frozen = undefined
		added = ''
		copied = false
		copyError = false
	}
	function jumpLatest() {
		reset()
		last = true
		pinned = undefined
		if (cursor === -1 && !request.isFetching) void request.refetch()
	}
	function first(found?: number) {
		reset()
		pinned = found
		last = false
		positions = [found ? found - 1 : 0]
		index = 0
	}
	function move(dir: number) {
		if (last || request.isFetching) return
		if (dir > 0 && page?.hasMore && page.next > cursor) positions[index + 1] = page.next
		else if (dir > 0 || index === 0) return
		reset()
		index += dir
	}
	function pin() {
		if (last && !frozen && request.data) frozen = request.data
	}
	function selectText() {
		const selection = window.getSelection()
		if (!block || !selection || !block.contains(selection.anchorNode) || !block.contains(selection.focusNode))
			return
		const text = selection.toString().trim()
		if (text) {
			pin()
			fragment = text
		}
	}
	function selectPage() {
		pin()
		selection = all ? [] : rows.map((r) => r.id)
		fragment = ''
	}
	function apply() {
		if (!canWrite || !text.trim() || added === text || locked) return
		if (append(text)) added = text
	}
	async function copy() {
		try {
			await navigator.clipboard.writeText(text)
			copied = true
			copyError = false
		} catch {
			copyError = true
		}
	}
	function handoff(purpose: 'organize' | 'plan') {
		intent = purpose
		const prompt =
			purpose === 'plan'
				? zh
					? '请从选段提取行动项，提出项目与任务安排建议。先列计划供我确认。'
					: 'Propose projects and tasks from these excerpts. Show a plan for review.'
				: zh
					? '请整理选段，说明关键观点、结论和待确认的问题。'
					: 'Summarize key ideas, decisions and open questions in these excerpts.'
		draft =
			prompt +
			'\n\n' +
			(zh ? '来源笔记' : 'Source note') +
			' #' +
			id +
			' · ' +
			note.title +
			'\n' +
			target(id) +
			'\n\n' +
			text
		sending = true
	}
	function deliver() {
		if (readAccessLost || draft.length > 12000 || !draft.trim()) return
		const clear = stageDraft(session, draft)
		try {
			nav.go('/ai?source=notes')
			if (nav.url.pathname !== '/ai') clear()
		} catch {
			clear()
		}
	}
	function begin() {
		if (!canWrite || recording || locked) return
		sentence = ''
		clock = ''
		start = last ? (rows.at(-1)?.end_ms ?? 0) : 0
		end = start
		mirror = !!preferences.data?.live_notes_auto_append
		failed = false
		raw = undefined
		invalid = false
		manualOpen = true
	}
	function dismiss() {
		if (saving) return
		const warning = raw
			? zh
				? '这条分段可能已保存。关闭后，请先在转录中核对，再决定是否重新添加。关闭表单吗？'
				: 'This segment may already be saved. Check the transcript before adding it again. Close the form?'
			: zh
				? '放弃尚未保存的分段吗？'
				: 'Discard the unsaved segment?'
		if (sentence.trim() && !confirm(warning)) return
		manualOpen = false
		raw = undefined
		sentence = ''
	}
	let valid = $derived(
		!!sentence.trim() &&
			Number.isSafeInteger(start) &&
			Number.isSafeInteger(end) &&
			start >= 0 &&
			end >= start,
	)
	let invalid = $state(false)
	async function submit() {
		if (!canWrite || !valid || saving || recording || locked) return
		const body = raw ?? manual(sentence, start, end, clock, zone, mirror)
		if (!body) {
			invalid = true
			return
		}
		raw = body
		saving = true
		invalid = false
		failed = false
		try {
			const result = await saveSegment(session, id, body, life.signal)
			if (life.signal.aborted || readAccessLost) return
			tooLarge = !!body.append_to_article && !result.article_appended
			sentence = ''
			raw = undefined
			manualOpen = false
			if (canWrite) jumpLatest()
		} catch (e) {
			failed = true
			const status = (e as { status: number })?.status
			if (status === 422 || status === 400) raw = undefined
		} finally {
			saving = false
		}
	}
	function refresh() {
		clearTimeout(refreshTimer)
		refreshTimer = undefined
		if (session.signal.aborted || life.signal.aborted) return
		changed(session, notifyTabs)
		notifyTabs = false
		if (reloadArticle) {
			reloadArticle = false
			void session.cache.invalidateQueries({ queryKey: record(id) })
		}
	}
	function receive(receipt: Receipt) {
		if (!canWrite || life.signal.aborted || session.signal.aborted || receipt.segment.note_id !== id) return
		if (receipt.segment.append_to_article && !receipt.segment.article_appended) tooLarge = true
		const key = latest(id)
		const first = latestReceiptCount === 0
		if (receipt.stats.segment_count > latestReceiptCount) notifyTabs = true
		latestReceiptCount = Math.max(latestReceiptCount, receipt.stats.segment_count)
		const previousTail = session.cache.getQueryData<Page>(key)
		const tail = session.cache.setQueryData<Page>(key, (previous) =>
			previous ? followed(previous, receipt) : undefined,
		)
		if (last && (tail ? tail.incomplete && !previousTail?.incomplete : first)) void catchUp()
		const articleKey = record(id)
		session.cache.setQueryData<Article>(articleKey, (previous) =>
			previous ? receiptUpdate(previous, receipt) : undefined,
		)
		const article = session.cache.getQueryData<Article>(articleKey)
		if (!article || !receipt.stats.article_revision || receipt.stats.article_revision > article.revision)
			reloadArticle = true
		if (!refreshTimer)
			refreshTimer = setTimeout(refresh, (article?.content_bytes ?? 0) > 512 * 1024 ? 12000 : 4000)
	}
	async function catchUp() {
		if (catchingUp || life.signal.aborted || session.signal.aborted) return
		catchingUp = true
		const key = latest(id)
		// Join an active tail read, then consult the latest receipt count.
		// A GET that began before that receipt can legitimately miss it.
		const load = () =>
			session.cache.invalidateQueries({ queryKey: key, exact: true }, { cancelRefetch: false })
		try {
			await load()
			const tail = session.cache.getQueryData<Page>(key)
			if (last && tail && tail.total < latestReceiptCount && !life.signal.aborted && !session.signal.aborted)
				await load()
		} finally {
			catchingUp = false
		}
	}
	function recover() {
		if (life.signal.aborted || session.signal.aborted) return
		// The previous connection may have committed a final segment before its
		// receipt was lost. Keep a selected page on screen while reading the tail.
		void catchUp()
		reloadArticle = true
		refresh()
	}
	$effect(() => {
		const wanted = match
		if (wanted) untrack(() => first(wanted))
	})
	$effect(() => {
		const bottom = rows.at(-1)?.id
		if (!active || !block || !bottom) return
		if (last && !frozen)
			tick().then(() => {
				if (block && !frozen && last) block.scrollTop = block.scrollHeight
			})
		else if (!last) block.scrollTop = 0
	})
	$effect(() => {
		if (!recording && refreshTimer) refresh()
	})
	$effect(() => {
		segmentDraft = canWrite && ((manualOpen && !!sentence.trim()) || saving)
	})
	$effect(() => {
		if (canWrite) recorderMounted = true
	})
	$effect(() => {
		if (!readAccessLost) return
		reset()
		manualOpen = false
		sentence = ''
		raw = undefined
		tooLarge = false
		sending = false
		draft = ''
	})
	$effect(() => {
		void text
		copied = false
		copyError = false
	})
	onDestroy(() => {
		if (refreshTimer) {
			clearTimeout(refreshTimer)
			if (!session.signal.aborted) changed(session, notifyTabs)
		}
		life.abort()
	})
</script>

{#if recorderMounted}
	<Recorder
		{session}
		{lang}
		{nav}
		{id}
		{receive}
		{recover}
		{lastSegmentID}
		captionAccessLost={!canWrite}
		visible={active && canWrite}
		segmentCount={note.segment_count}
		bind:recording
		bind:pendingCaption
		blocked={locked || manualOpen}
	/>
{/if}
<div class="tools">
	<button class="action" aria-pressed={last && !frozen} onclick={jumpLatest}>{zh ? '最新' : 'Latest'}</button>
	<button class="action" aria-pressed={!last && !pinned} onclick={() => first()}>
		{zh ? '从头' : 'First'}
	</button>
	{#if !last}
		<button
			class="icon-key"
			disabled={!index || request.isFetching}
			aria-label={zh ? '上一页' : 'Previous segments'}
			onclick={() => move(-1)}
		>
			<ChevronLeft size={16} />
		</button>
		<button
			class="icon-key"
			disabled={!page?.hasMore || request.isFetching}
			aria-label={zh ? '下一页' : 'Next segments'}
			onclick={() => move(1)}
		>
			<ChevronRight size={16} />
		</button>
	{/if}
	{#if rows.length}<button
			class="icon-key"
			aria-label={zh ? '选中本页' : 'Select page'}
			aria-pressed={all}
			onclick={selectPage}
		>
			<ListChecks size={17} />
		</button>{/if}
	{#if canWrite}
		<button
			class="icon-key append"
			aria-label={localize('notes.speech.manual', zh ? '手动添加分段' : 'Add segment manually')}
			disabled={recording || locked}
			onclick={begin}
		>
			<Plus size={18} />
		</button>
	{/if}
</div>
{#if page?.incomplete || (last && page && page.total < note.segment_count) || frozen}<button
		class="action resume"
		onclick={jumpLatest}
	>
		<RefreshCw size={15} />{frozen
			? zh
				? '已暂停跟随，回到最新'
				: 'Paused · Resume'
			: zh
				? '有新分段，刷新'
				: 'New segments · Refresh'}
	</button>{/if}
{#if tooLarge}<p class="issue">
		{zh ? '已保存原始分段，正文空间不足，未能追加。' : 'Transcript saved. Article size limit reached.'}
	</p>{/if}
{#if request.isError}<Issue {lang} error={request.error} retry={() => request.refetch()} />
{:else if !page}<div class="stage" role="status">{zh ? '读取原始转录…' : 'Loading transcript…'}</div>
{:else if matchMissing}<div class="stage">
		{zh ? '未找到此分段，请检查来源。' : 'Segment unavailable. Check the source.'}
	</div>
{:else if !rows.length}<div class="stage">
		<p>
			{canWrite
				? localize(
						'notes.speech.start',
						zh
							? '暂无分段。开始听写或手动添加，原始文字会按顺序保留。'
							: 'Start dictation or add a segment. Original text stays in order.',
					)
				: localize('notes.speech.empty', zh ? '暂无原始转录。' : 'No transcript yet.')}
		</p>
		{#if canWrite}
			<button class="action frame" disabled={recording || locked} onclick={begin}>
				{localize('notes.speech.add', zh ? '添加分段' : 'Add segment')}
			</button>
		{/if}
	</div>
{:else}
	<div
		class="rows"
		data-voice-scroll="transcript"
		bind:this={block}
		aria-label={zh ? '原始分段' : 'Original segments'}
		role="region"
		{@attach (node: HTMLDivElement) => {
			const watch = new AbortController()
			for (const type of ['touchmove', 'wheel'])
				node.addEventListener(type, pin, { passive: true, signal: watch.signal })
			for (const type of ['pointerup', 'keyup'])
				node.addEventListener(type, selectText, { signal: watch.signal })
			return () => watch.abort()
		}}
	>
		{#each rows as row (row.id)}
			{const captured = $derived(dateTime(row.captured_at, zone, lang, true))}
			{const author = $derived(row.author?.name.trim() || row.author?.username)}
			<div
				class={['row', { match: row.id === pinned, chosen: selection.includes(row.id) }]}
				data-segment={row.id}
			>
				<input
					type="checkbox"
					aria-label={(zh ? '选择分段' : 'Select segment') + ' #' + row.id}
					bind:group={selection}
					value={row.id}
					onchange={() => {
						pin()
						fragment = ''
					}}
				/>
				<div>
					<div class="segment-meta">
						<bdi class="author">
							{author || localize('notes.speech.anonymous', zh ? '匿名' : 'Anonymous')}
						</bdi>
						{#if row.author?.username && row.author.username !== author}
							<bdi class="handle">@{row.author.username}</bdi>
						{/if}
						{#if stamp(row)}<span class="digits">{stamp(row)}</span>{/if}
					</div>
					<small>
						{#if captured}<time datetime={row.captured_at} title={zone}>{captured}</time>
						{:else}{zh ? '未记录采集时间' : 'Capture time unknown'}{/if}{row.article_appended
							? zh
								? ' · 已入正文'
								: ' · In article'
							: ''}
					</small>
					<p dir="auto">{row.text}</p>
				</div>
			</div>
		{/each}
	</div>
{/if}
{#if text && !request.isError}
	<div class="actions">
		<button class="icon-key" aria-label={zh ? '复制选段' : 'Copy excerpts'} onclick={copy}>
			<Copy size={17} />
		</button>
		{#if canWrite}
			<button class="action frame" disabled={locked || added === text} onclick={apply}>
				<ArrowDownLeft size={16} />{added === text ? (zh ? '已追加' : 'Added') : zh ? '加入正文' : 'Append'}
			</button>
		{/if}
		<button class="action solid" onclick={() => handoff('organize')}>
			<Sparkles size={16} />{zh ? '交给阿罗娜' : 'Ask Arona'}
		</button>
		<button
			class="action"
			onclick={() => {
				selection = []
				fragment = ''
			}}
		>
			{zh ? '清除' : 'Clear'}
		</button>
		{#if copied || copyError}<small role="status">
				{copyError ? (zh ? '无法复制' : 'Copy failed') : zh ? '已复制' : 'Copied'}
			</small>{/if}
	</div>
{/if}
{#if manualOpen && canWrite}
	<Modal
		{lang}
		title={localize('notes.speech.manual', zh ? '手动添加分段' : 'Add segment manually')}
		kicker={zone}
		close={dismiss}
		locked={saving}
	>
		<div class="entry">
			<p class="hint">
				{zh
					? '原始分段保存后不可修改。偏移按毫秒计，手填时长将标为估算。未填写的采集时间保持未知。'
					: 'Original segments cannot be edited. Manual offsets in milliseconds are marked as estimates. Leave the capture time empty if unknown.'}
			</p>
			<textarea
				class="note-text"
				aria-label={zh ? '分段内容' : 'Segment text'}
				disabled={!!raw}
				bind:value={sentence}></textarea>
			<label class="field">
				{zh ? '开始偏移（毫秒）' : 'Start (ms)'}<input
					type="number"
					step="1"
					min="0"
					disabled={!!raw}
					bind:value={start}
				/>
			</label>
			<label class="field">
				{zh ? '结束偏移（毫秒）' : 'End (ms)'}<input
					type="number"
					step="1"
					min={start}
					disabled={!!raw}
					bind:value={end}
				/>
			</label>
			<label class="field">
				{zh ? '采集日期和时间（可选）' : 'Capture date and time (optional)'}<input
					type="datetime-local"
					disabled={!!raw}
					bind:value={clock}
				/>
			</label>
			<label class="check">
				<input type="checkbox" disabled={!!raw} bind:checked={mirror} />{zh
					? '同时追加到正文'
					: 'Also append to the article'}
			</label>
			{#if invalid}<p class="issue" role="alert">
					{zh
						? '检查文字、时区和起止位置。每段最多 64 KiB，时间不能落在重复或跳过的时刻。'
						: 'Check text, zone and offsets. Use up to 64 KiB and avoid ambiguous or skipped times.'}
				</p>{/if}
		</div>
		{#snippet footer()}
			<div class="segment-footer">
				{#if failed}<p class="issue" role="alert">
						{#if raw}
							{zh ? '未能确认保存，重试将沿用原分段编号。' : 'Save unconfirmed. Retry reuses the segment ID.'}
						{:else}
							{zh
								? '服务器未接受这次提交。请检查内容后重试。'
								: 'The server rejected this submission. Check the fields and retry.'}
						{/if}
					</p>{/if}
				<button class="action" disabled={saving} onclick={dismiss}>
					{raw ? (zh ? '关闭表单' : 'Close form') : localize('misc.cancel', zh ? '取消' : 'Cancel')}
				</button>
				<button class="action solid" disabled={saving || locked || !valid} onclick={submit}>
					{failed ? localize('sharing.retry', zh ? '重试' : 'Retry') : zh ? '保存分段' : 'Save segment'}
				</button>
			</div>
		{/snippet}
	</Modal>
{/if}
{#if sending}
	<Modal
		{lang}
		title={zh ? '交给阿罗娜' : 'Ask Arona'}
		kicker={'NOTES / ' + id}
		close={() => (sending = false)}
	>
		<div class="entry">
			<label class="field">
				{zh ? '目的' : 'Purpose'}<select
					value={intent}
					onchange={(e) => handoff(e.currentTarget.value === 'plan' ? 'plan' : 'organize')}
				>
					<option value="organize">{zh ? '整理选段' : 'Summarize'}</option><option value="plan">
						{zh ? '安排任务' : 'Plan tasks'}
					</option>
				</select>
			</label>
			<textarea class="note-text" rows="11" bind:value={draft} aria-label={zh ? '对话草稿' : 'Chat draft'}
			></textarea>
			<p class="notice">
				{zh
					? '只带到新对话的输入框，不会自动发送或授予笔记工具权限。'
					: 'Opens a draft in a new chat. No message is sent. No note access is granted.'}
			</p>
			{#if draft.length > 12000}<p class="issue">
					{zh ? '请缩短内容，草稿上限 12000。' : 'Shorten the draft to 12,000 characters.'}
				</p>{/if}
		</div>
		{#snippet footer()}<button
				class="action solid"
				disabled={!draft.trim() || draft.length > 12000 || recording}
				onclick={deliver}
			>
				{zh ? '打开对话草稿' : 'Open draft'}
			</button>{/snippet}
	</Modal>
{/if}

<style>
	.tools,
	.actions {
		display: flex;
		align-items: center;
		gap: 3px;
		flex-wrap: wrap;
		padding: 4px 8px;
		border-block-end: 1px solid var(--line);
	}
	.actions {
		border: 0;
		border-top: 1px solid var(--line);
		gap: 6px;
		max-height: 22dvh;
		overflow: auto;
	}
	.tools .action,
	.actions .action {
		padding: 5px 8px;
		font-size: 0.81rem;
	}
	.tools button[aria-pressed='true'] {
		color: var(--blue);
		background: var(--paper);
	}
	.tools .append {
		margin-left: auto;
	}
	.resume {
		font-size: 0.77rem;
		color: var(--blue);
	}
	.rows {
		min-height: 7rem;
		overflow: auto;
		overscroll-behavior: contain;
		flex: 1;
	}
	.row {
		padding: 14px;
		display: grid;
		grid-template-columns: 20px minmax(0, 1fr);
		gap: 10px;
		border-bottom: 1px solid var(--dim);
	}
	.row.chosen {
		background: color-mix(in srgb, var(--blue) 6%, var(--surface));
	}
	.row.match {
		border-inline-start: 4px solid var(--accent);
	}
	.row .digits {
		color: var(--blue);
	}
	.segment-meta {
		display: flex;
		align-items: baseline;
		flex-wrap: wrap;
		gap: 0.1rem 0.5rem;
		overflow-wrap: anywhere;
	}
	.author {
		font-weight: 720;
	}
	.handle {
		color: var(--muted);
		font-size: 0.78rem;
	}
	.row small {
		display: inline-block;
		font-size: 0.75rem;
		color: var(--muted);
	}
	.row p {
		margin: 6px 0 0;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		line-height: 1.6;
	}
	.entry {
		display: grid;
		gap: 12px;
		grid-template-columns: minmax(0, 1fr);
	}
	.issue {
		padding: 4px 12px;
		margin: 0;
		font-size: 0.81rem;
	}
	.segment-footer {
		display: flex;
		justify-content: flex-end;
		flex-wrap: wrap;
		gap: 8px;
		width: 100%;
		min-width: 0;
	}
	.segment-footer .issue {
		flex: 0 0 100%;
		min-width: 0;
		padding: 0;
		overflow-wrap: anywhere;
	}
	@container notes (max-width:426px) {
		.row {
			padding: 10px;
		}
		.row small {
			display: block;
			margin: 4px 0;
		}
		.tools {
			gap: 0;
			padding: 4px;
		}
		.tools .action {
			padding: 4px 6px;
		}
	}
</style>
