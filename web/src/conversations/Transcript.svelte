<script lang="ts">
	import type { ReadingPosition } from './reading-position'
	import { localize } from '../i18n/messages.svelte'
	import { continuation, executionIssue } from './recovery'
	import { Volume2, Square, ArrowDownToLine, ArrowUpToLine, Check, Copy, GitBranch } from '@lucide/svelte'
	import {
		elementScroll,
		measureElement,
		observeElementOffset,
		observeElementRect,
		Virtualizer,
		type VirtualItem,
	} from '@tanstack/virtual-core'
	import { onMount, tick, untrack } from 'svelte'
	import type { ChatTurn, Conversation } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import { acknowledge } from './api'
	import type { HistoryReader } from './history-reader.svelte'
	import { historyChanged } from './history-window'
	import { getNativeAndroidClientInfo } from '../native/bridge'
	import { readAloud, stopReading, replyReading } from '../native/playback'

	import { stamp, seconds, number, activity } from './format'
	import OutputSpeed from './OutputSpeed.svelte'
	import type { MessageRenderer } from './loadTranscript'
	import Attachment from './Attachment.svelte'
	import Execution from './Execution.svelte'
	import Phases from './Phases.svelte'
	import { display } from './display'
	import Evidence from './Evidence.svelte'
	import VersionReceipts from './VersionReceipts.svelte'
	import portrait from '../../../assets/arona/assistant-orbit.svg?no-inline'
	let {
		renderer,
		session,
		chat,
		nav,
		zh,
		fork,
		busy,
		covered,
		initialReading,
		history,
	}: {
		renderer: MessageRenderer
		session: Session
		chat: Conversation
		nav: Navigation
		zh: boolean
		fork: (turn: string) => void
		busy: boolean
		covered: boolean
		initialReading?: ReadingPosition
		history?: HistoryReader
	} = $props()
	let page = $derived(history?.page)
	let turns = $derived(page?.conversation.turns ?? chat.turns ?? [])
	let count = $derived(turns.length)
	let start = $derived(page?.start ?? 0)
	let turnCount = $derived(page?.total_turns ?? count)
	let atEnd = $derived(start + count === turnCount)
	let ends = $derived(`${turns[0]?.id ?? ''}:${turns.at(-1)?.id ?? ''}`)
	// Each streamed frame replaces chat. Only an actual session switch may
	// discard the active turn that is waiting for its final reply.
	let conversation = $derived(chat.id)
	const prefs = untrack(() => display(session))
	const replies = untrack(() => replyReading(session))
	const speaker = Symbol('Arona')
	let speaking = $state(''),
		voiceError = $state('')
	let enabledVoice = $state(untrack(() => !session.deviceSid && 'speechSynthesis' in globalThis))
	let candidate = '',
		muted = '',
		playGeneration = 0
	// If a reply finished while hidden the UI can still have a running
	// snapshot when reopened. Don't re-arm that same turn before its final
	// frame arrives. The explicit playback button remains available.
	function interrupt() {
		const latest = chat.turns?.at(-1)
		if (latest?.status === 'running') muted = latest.request_id || latest.id || ''
		candidate = ''
		stopVoice()
	}
	function stopVoice() {
		playGeneration++
		speaking = voiceError = ''
		stopReading(speaker)
	}
	async function play(turn: ChatTurn) {
		const key = turn.id,
			text = turn.result?.reply
		if (!key || !text || covered || !enabledVoice || document.hidden) return
		const stop = speaking === key
		stopVoice()
		if (stop) return
		const epoch = playGeneration
		speaking = key
		const outcome = await readAloud(session, text, speaker)
		if (epoch !== playGeneration || session.signal.aborted) return
		speaking = ''
		if (outcome === 'unavailable') voiceError = key
	}
	$effect(() => {
		void conversation
		void covered
		void $replies
		untrack(() => {
			if (covered) return interrupt()
			candidate = ''
			stopVoice()
		})
	})
	$effect(() => {
		const latest = chat.turns?.at(-1),
			id = latest?.request_id || latest?.id
		const phase = latest?.status
		const canPlay = !covered && $replies && enabledVoice
		untrack(() => {
			if (!latest || !id || !canPlay || document.hidden) {
				if (id && phase === 'running' && (covered || document.hidden)) muted = id
				candidate = ''
				return
			}
			if (phase === 'running') {
				if (muted === id) return
				muted = ''
				if (candidate !== id) stopVoice()
				candidate = id
				return
			}
			const shouldRead = phase === 'completed' && candidate === id && muted !== id
			candidate = ''
			muted = ''
			if (shouldRead) void play(latest)
		})
	})
	onMount(() => {
		if (session.deviceSid)
			void getNativeAndroidClientInfo().then((info) => {
				enabledVoice = !!info?.capabilities.speechPlayback
			})
		const hide = () => {
			if (document.hidden) interrupt()
		}
		document.addEventListener('visibilitychange', hide)
		return () => {
			document.removeEventListener('visibilitychange', hide)
			stopVoice()
		}
	})

	let view = $state<HTMLDivElement>(),
		tape = $state<HTMLDivElement>(),
		total = $state(0),
		rows = $state.raw<VirtualItem[]>([])
	let first = $state(0),
		last = $state(0)
	let copied = $state(''),
		copyError = $state(''),
		readError = $state(''),
		readAttempt = $state(0)
	let jump = $state(false)
	let selected = $state(1)
	let clearCopy: number, followFrame: number
	let newest = $derived(chat.latest_reply_id?.split(':')[0])
	let readable = $state.raw<{ reply?: string }>()
	function replyDisplayed() {
		const marker = { reply: chat.latest_reply_id }
		readable = marker
		return () => {
			if (readable === marker) readable = undefined
		}
	}
	let following = true
	let restoring = false
	let previousScroll = 0
	let navigation = 0
	let retryNavigation: (() => Promise<void>) | undefined
	let installedStart = 0
	let installedRevision: string | undefined
	const openedChat = untrack(() => chat.id)
	type Anchor = Pick<ReadingPosition, 'turn' | 'top'>
	function readingAnchor(screen: HTMLDivElement): ReadingPosition | undefined {
		const top = screen.getBoundingClientRect().top
		const anchor = Array.from(screen.querySelectorAll<HTMLElement>('article[data-turn]')).find(
			(row) => row.getBoundingClientRect().bottom > top,
		)
		return anchor?.dataset.turn
			? {
					index: Number(anchor.dataset.index),
					turn: anchor.dataset.turn,
					top: anchor.getBoundingClientRect().top - top,
				}
			: undefined
	}
	export function readingPosition(chatID: string) {
		if (chatID !== openedChat || restoring || !view?.clientHeight) return
		return following ? null : readingAnchor(view)
	}
	async function place(screen: HTMLDivElement, anchor: Anchor | undefined, target: number, intent: number) {
		await tick()
		if (intent !== navigation || !screen.isConnected || view !== screen) return
		// Commit the pending offset only after the tape has its new height.
		virtual._willUpdate()
		const local = anchor ? turns.findIndex((turn) => turn.id === anchor.turn) : -1
		const offset = Math.min(count - 1, Math.max(0, target - start))
		const found =
			anchor && local >= 0 && screen.querySelector(`article[data-turn="${CSS.escape(anchor.turn)}"]`)
		if (!found) {
			if (local < 0) virtual.scrollToIndex(offset, { align: 'start' })
			else {
				await new Promise<void>((done) =>
					virtual.scrollToIndex(local, { align: 'start', onSettled: () => done() }),
				)
			}
		}
		if (anchor && local >= 0) {
			await new Promise<void>((done) => requestAnimationFrame(() => done()))
			if (intent !== navigation || !screen.isConnected) return
			const row = screen.querySelector(`article[data-turn="${CSS.escape(anchor.turn)}"]`)
			if (row)
				screen.scrollTop += row.getBoundingClientRect().top - screen.getBoundingClientRect().top - anchor.top
		}
		previousScroll = screen.scrollTop
		history?.position(start + (local < 0 ? offset : local))
	}
	function rememberPosition() {
		if (covered || !view?.clientHeight || restoring) return
		const position = view.scrollTop
		const upward = position < previousScroll
		// Measurements can grow the tape after the browser reports a write
		// that reached its previous end. Only a move away can leave follow mode.
		if (position !== previousScroll && (upward || !following))
			following = atEnd && view.scrollHeight - position - view.clientHeight < 60
		previousScroll = position
		history?.position(start + first)
		if (upward && position < 100 && page && start > 0 && !history?.loading && !history?.pageError)
			void extend('older')
	}
	function followLatest() {
		if (covered || !following || !atEnd || restoring) return
		cancelAnimationFrame(followFrame)
		followFrame = requestAnimationFrame(() => {
			if (following && !covered && atEnd && !restoring && view?.clientHeight && turns.length)
				virtual.scrollToEnd()
		})
	}
	function paint(v: Virtualizer<HTMLDivElement, HTMLElement>) {
		total = v.getTotalSize()
		rows = v.getVirtualItems()
		first = v.range?.startIndex ?? 0
		last = v.range?.endIndex ?? 0
	}
	const virtual = new Virtualizer<HTMLDivElement, HTMLElement>({
		count: 0,
		getScrollElement: () => view ?? null,
		indexAttribute: 'data-window-index',
		getItemKey: (i) => i,
		estimateSize: () => 305,
		// Start at the latest reply. Measuring the first turns only to discard
		// them on the next frame is particularly expensive for long histories.
		initialOffset: (v) => v.getTotalSize(),
		overscan: 2,
		// Defer height corrections so that changing the visible turns doesn't
		// resize another observed row during the same WebKit notification.
		useAnimationFrameWithResizeObserver: true,
		observeElementRect(instance, notify) {
			// A minimized reader has no layout. Keep the last usable viewport.
			return observeElementRect(instance, (rect) => {
				if (rect.width && rect.height) notify(rect)
			})
		},
		observeElementOffset(instance, notify) {
			return observeElementOffset(instance, (offset, scrolling) => {
				if (instance.scrollElement?.clientHeight) notify(offset, scrolling)
			})
		},
		measureElement(node, entry, instance) {
			const size = measureElement(node, entry, instance)
			if (size) return size
			const index = instance.indexFromElement(node)
			return (
				instance.itemSizeCache.get(instance.options.getItemKey(index)) ?? instance.options.estimateSize(index)
			)
		},
		scrollToFn(offset, options, instance) {
			elementScroll(offset, options, instance)
			// Offset corrections belong to the virtualizer. Its later scroll
			// event must not look like the reader moved upwards into history.
			if (instance.scrollElement?.clientHeight) previousScroll = instance.scrollElement.scrollTop
		},
		onChange: paint,
	})
	$effect.pre(() => {
		const size = count
		const origin = start
		const revision = page?.revision
		void ends
		// Detail belongs to one chat and its history is append-only. A new
		// key function resets virtual measurements, so refresh it only when
		// real rows change rather than on each streamed update to the tail.
		untrack(() => {
			const current = view
			const relocated =
				(installedRevision || revision) && (installedStart !== origin || installedRevision !== revision)
			if (current && !restoring && relocated) {
				const anchor = following ? undefined : readingAnchor(current)
				const intent = ++navigation
				restoring = true
				const restore = anchor
					? place(current, anchor, origin, intent)
					: tick().then(() => {
							if (intent !== navigation || !current.isConnected || view !== current) return
							if (following && atEnd && count) virtual.scrollToEnd()
							previousScroll = current.scrollTop
						})
				void restore.finally(() => {
					if (intent === navigation) restoring = false
				})
			}
			// Keep the same keyed articles in the first paint after prepending.
			// Unrelated jumps and generation changes need their own target.
			const overlaps =
				revision &&
				revision === installedRevision &&
				installedStart !== origin &&
				installedStart < origin + size &&
				origin < installedStart + virtual.options.count
			installedStart = origin
			installedRevision = revision
			virtual.setOptions({
				...virtual.options,
				count: size,
				anchorTo: overlaps ? 'end' : 'start',
				getItemKey: (i) => untrack(() => turns[i]?.id ?? i),
			})
			paint(virtual)
		})
	})
	$effect.pre(() => {
		if (turns.length) followLatest()
	})
	function measure(node: HTMLElement) {
		// Let Svelte finish inserting the other turns and their Markdown before
		// reading any heights. A jump otherwise forces layout once per turn.
		queueMicrotask(() => {
			if (node.isConnected) virtual.measureElement(node)
		})
		return () => virtual.measureElement(null)
	}
	export async function move(index: number, anchor?: Anchor) {
		if (!Number.isSafeInteger(index) || index < 0 || index >= turnCount) return
		const intent = ++navigation
		const current = view
		cancelAnimationFrame(followFrame)
		restoring = true
		retryNavigation = undefined
		try {
			if (page && history) {
				if (!(await history.load(index, 'jump'))) {
					if (intent === navigation) retryNavigation = () => move(index, anchor)
					return
				}
				await tick()
			}
			if (intent !== navigation || !current?.isConnected || view !== current) return
			const target = Math.min(index, turnCount - 1)
			following = !anchor && target === turnCount - 1
			if (anchor) {
				await place(current, anchor, target, intent)
				return
			}
			if (following) virtual.scrollToEnd()
			else virtual.scrollToIndex(target - start, { align: 'start' })
			// A programmatic jump to the beginning of a window is not a request
			// to prepend an adjacent one. Compare the next scroll with the new position.
			previousScroll = current.scrollTop
			history?.position(target)
			jump = false
			current.focus({ preventScroll: true })
		} finally {
			if (intent === navigation) restoring = false
		}
	}
	async function extend(direction: 'older' | 'newer') {
		const current = view
		if (!history || !page || !current || history.loading || restoring) return
		const intent = ++navigation
		const anchor = readingAnchor(current)
		const target = direction === 'older' ? start - 1 : start + count
		restoring = true
		following = false
		retryNavigation = undefined
		cancelAnimationFrame(followFrame)
		try {
			if (!(await history.load(target, direction))) {
				if (intent === navigation) retryNavigation = () => extend(direction)
				return
			}
			await place(current, anchor, target, intent)
		} finally {
			if (intent === navigation) restoring = false
		}
	}
	onMount(() => {
		const stop = virtual._didMount()
		virtual._willUpdate()
		// A formatter, an attachment, or a changing viewport can move the
		// bottom after the first offset was computed from estimated heights.
		const bounds = new ResizeObserver(() => {
			// Remeasuring a turn can shrink the tape and clamp the browser
			// before the scroll event arrives. Content can grow again in between.
			if (following && view?.clientHeight) {
				const offset = view.scrollTop
				if (offset < previousScroll && view.scrollHeight - view.clientHeight - offset < 1)
					previousScroll = offset
			}
			followLatest()
		})
		if (view) bounds.observe(view)
		if (tape) bounds.observe(tape)
		if (initialReading && turnCount) void move(Math.min(initialReading.index, turnCount - 1), initialReading)
		else followLatest()
		return () => {
			bounds.disconnect()
			stop()
			clearTimeout(clearCopy)
			cancelAnimationFrame(followFrame)
		}
	})

	async function copy(turn: ChatTurn) {
		const id = turn.id ?? ''
		copyError = ''
		try {
			await navigator.clipboard.writeText(turn.result?.reply ?? '')
			copied = id
			clearTimeout(clearCopy)
			clearCopy = window.setTimeout(() => (copied = ''), 1800)
		} catch {
			copyError = id
		}
	}

	function watch(node: HTMLElement, version: string) {
		let timer: number
		let visible = false
		let marked = false
		const current = chat.id!
		const reset = () => {
			clearTimeout(timer)
			if (
				marked ||
				!visible ||
				document.visibilityState !== 'visible' ||
				document.querySelector('dialog[open]')
			)
				return
			timer = window.setTimeout(() => {
				if (
					!node.isConnected ||
					!visible ||
					covered ||
					document.visibilityState !== 'visible' ||
					document.querySelector('dialog[open]')
				)
					return
				const box = node.getBoundingClientRect()
				const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
				if (!hit || !node.contains(hit)) return
				marked = true
				void acknowledge(session, current, version)
					.then((result) => history?.acknowledged(version, result))
					.catch((error) => {
						if (historyChanged(error)) history?.acknowledged(version)
						if (node.isConnected && chat.id === current && chat.latest_reply_id === version)
							readError = version
					})
			}, 800)
		}
		const seen = new IntersectionObserver(
			([e]) => {
				visible = e.intersectionRatio >= 0.95
				reset()
			},
			{ threshold: [0, 0.95, 1] },
		)
		seen.observe(node)
		document.addEventListener('visibilitychange', reset)
		document.addEventListener('close', reset, true)
		return () => {
			clearTimeout(timer)
			seen.disconnect()
			document.removeEventListener('visibilitychange', reset)
			document.removeEventListener('close', reset, true)
		}
	}
</script>

<div class="ar-reader">
	<!-- svelte-ignore a11y_no_noninteractive_tabindex (The scrollable region needs a tab stop.) -->
	<div
		class="ar-viewport"
		bind:this={view}
		onscroll={rememberPosition}
		tabindex="0"
		role="region"
		aria-label={zh ? '对话记录' : 'Conversation transcript'}
	>
		<div class="ar-tape" bind:this={tape} style:height={total + 'px'}>
			{#each rows as row (row.key)}
				{const turn = $derived(turns[row.index])}
				{#if turn}
					{const run = $derived(turn.result)}
					<article
						data-index={start + row.index}
						data-window-index={row.index}
						data-turn={turn.id}
						{@attach measure}
						style:transform={'translateY(' + row.start + 'px)'}
						aria-label={(zh ? '第 ' : 'Turn ') + (start + row.index + 1) + (zh ? ' 轮' : '')}
					>
						<div class="ar-seq">
							<span class="digits">{number(start + row.index + 1)}</span><i></i><time datetime={turn.started}>
								{stamp(turn.started)}
							</time>
						</div>
						<div class="ar-user">{turn.prompt}</div>
						{#if turn.attachments?.length}
							<div class="ar-files">
								{#each turn.attachments as file (file.id)}<Attachment
										{session}
										{file}
										{zh}
										id={chat.id!}
									/>{/each}
							</div>
						{/if}
						{#each turn.steering ?? [] as item}
							<div class="ar-steer">
								<small>
									{zh ? '补充指令' : 'Additional instruction'}
									{#if item.status === 'applied'}
										· {zh ? '已纳入上下文' : 'In context'}
									{:else if item.status === 'pending'}
										· {zh ? '已送达，待纳入' : 'Received, not yet in context'}{/if}
									{#if stamp(item.created)}
										· <time datetime={item.created}>{stamp(item.created)}</time>{/if}
								</small>{item.message}
							</div>
						{/each}
						<div class="ar-byline">
							<img class="ar-reply-portrait" src={portrait} width="25" height="25" alt="" decoding="async" />
							<strong>{zh ? '阿罗娜' : 'Arona'}</strong>
							{#if run?.model}<span>{run.model}</span>{/if}
							{#if turn.status !== 'completed'}
								<b>
									{continuation(turn, zh).locked
										? zh
											? '仅供查阅'
											: 'Read only'
										: activity(turn.status, zh)}
								</b>
							{/if}
						</div>
						{#if run}
							{#if run.steps?.length}<Phases {renderer} {nav} {run} {zh} prefs={$prefs} />{/if}
							<Evidence {nav} {run} {zh} />
							{#if run.reply}<renderer.default
									text={run.reply}
									onReadable={chat.unread && turn.id === newest ? replyDisplayed : undefined}
									{nav}
									{zh}
									streaming={turn.status === 'running'}
								/>{/if}
							{#if run.question}<p>{run.question}</p>{/if}
							{const issue = $derived(executionIssue(turn, zh))}
							{#if issue}<div class="ar-warning">{issue}</div>{/if}
							<VersionReceipts {nav} {run} {zh} />
							<div class="ar-metrics">
								<time datetime={turn.finished}>{stamp(turn.finished)}</time>
								{#if run.duration_ms}<span>{seconds(run.duration_ms)}</span>{/if}
								{#if turn.status === 'completed'}<OutputSpeed step={run.steps?.at(-1)} {zh} />{/if}
							</div>
							<footer>
								<Execution {run} {zh} status={turn.status} attachments={turn.attachments} />
								<div>
									{#if run.reply}
										{#if enabledVoice && turn.status === 'completed'}
											{const title = $derived(
												speaking === turn.id
													? zh
														? '停止朗读'
														: 'Stop reading'
													: zh
														? '朗读回复'
														: 'Read reply aloud',
											)}
											<button class="icon-key" aria-label={title} {title} onclick={() => play(turn)}>
												{#if speaking === turn.id}<Square size={16} />{:else}<Volume2 size={17} />{/if}
											</button>
										{/if}
										<button
											class="icon-key"
											aria-label={zh ? '复制回复' : 'Copy response'}
											title={zh ? '复制回复' : 'Copy response'}
											onclick={() => copy(turn)}
										>
											{#if copied === turn.id}<Check size={17} />{:else}<Copy size={16} />{/if}
										</button>
									{/if}
									<button
										class="icon-key"
										aria-label={zh ? '从此处分支' : 'Branch from here'}
										title={zh ? '从此处分支' : 'Branch from here'}
										disabled={busy}
										onclick={() => fork(turn.id!)}
									>
										<GitBranch size={16} />
									</button>
								</div>
							</footer>
						{/if}
						{#if voiceError === turn.id}<small class="issue" role="status">
								{zh
									? '未找到可用的离线语音，请检查系统朗读设置。'
									: 'No local voice. Check device speech settings.'}
							</small>{/if}
						{#if copyError === turn.id}<small class="issue">
								{zh ? '复制失败，请手动选择文字。' : 'Copy failed. Select the text manually.'}
							</small>{/if}
						{#if chat.unread && turn.id === newest && chat.latest_reply_id && !covered && (!run?.reply || readable?.reply === chat.latest_reply_id)}
							{#key chat.latest_reply_id + readAttempt}
								<div class="ar-sentinel" {@attach (node) => watch(node, chat.latest_reply_id!)}></div>
							{/key}
							{#if readError === chat.latest_reply_id}<button
									class="action"
									onclick={() => {
										readError = ''
										readAttempt++
									}}
								>
									{zh ? '重试标为已读' : 'Retry marking as read'}
								</button>{/if}
						{/if}
					</article>
				{/if}
			{/each}
		</div>
	</div>
	{#if page && (history?.pageError || history?.loading)}
		<div class="ar-history-paging" role="status">
			{#if history?.pageError}
				{zh ? '读取对话记录失败。' : 'History could not be loaded.'}
				<button class="action" onclick={() => (retryNavigation ? retryNavigation() : history?.retry())}>
					{localize('sharing.retry', zh ? '重试' : 'Retry')}
				</button>
			{:else}
				{zh ? '正在读取对话记录…' : 'Loading conversation history…'}
			{/if}
		</div>
	{/if}
	{#if turnCount > 1}
		<div class="ar-jump">
			{#if speaking}<button
					class="icon-key"
					aria-label={zh ? '结束当前播报' : 'End playback'}
					onclick={stopVoice}
				>
					<Square size={16} />
				</button>{/if}

			<button class="icon-key" aria-label={zh ? '第一轮' : 'First turn'} onclick={() => move(0)}>
				<ArrowUpToLine size={15} />
			</button>
			{#if page && start > 0}
				<button class="action ar-history-page" disabled={history?.loading} onclick={() => extend('older')}>
					{zh ? '更早' : 'Older'}
				</button>
			{/if}
			{#if jump}
				<form
					onsubmit={(e) => {
						e.preventDefault()
						move(selected - 1)
					}}
				>
					<input
						type="number"
						min={1}
						max={turnCount}
						required
						bind:value={selected}
						aria-label={zh ? '轮次' : 'Turn number'}
					/>
					<button class="action">{zh ? '定位' : 'Go'}</button>
				</form>
			{:else}
				<button
					class="digits"
					aria-label={zh ? '跳转到某一轮' : 'Jump to turn'}
					onclick={async () => {
						selected = start + first + 1
						jump = true
						await tick()
						const input = view?.parentElement?.querySelector('.ar-jump input') as HTMLInputElement
						input?.focus()
						input?.select()
					}}
				>
					{number(start + last + 1)} / {turnCount}
				</button>
			{/if}
			{#if page && !atEnd}
				<button class="action ar-history-page" disabled={history?.loading} onclick={() => extend('newer')}>
					{zh ? '更新' : 'Newer'}
				</button>
			{/if}
			<button
				class="icon-key"
				aria-label={zh ? '最新一轮' : 'Latest turn'}
				onclick={() => move(turnCount - 1)}
			>
				<ArrowDownToLine size={15} />
			</button>
		</div>
	{/if}
</div>
