<script lang="ts">
	import { createInfiniteQuery } from '@tanstack/svelte-query'
	import {
		wellnessAnalyze,
		wellnessComment,
		wellnessComments,
		wellnessDelete,
		wellnessRemoveComment,
	} from '@sdk/sdk.gen'
	import type { WellnessComments, WellnessEntry } from '@sdk/types.gen'
	import {
		ChevronDown,
		ChevronUp,
		Droplet,
		Pencil,
		Trash2,
		MessageCircle,
		RefreshCw,
		Send,
		Sparkles,
		Coffee,
		Sun,
		Moon,
		Apple,
		ArrowUpRight,
	} from '@lucide/svelte'
	import { creationKey } from '../core/creation'
	import { Failure } from '../core/session'
	import Modal from '../drive/Modal.svelte'
	import MemberAvatar from '../tasks/MemberAvatar.svelte'
	import portrait from '../conversations/portrait'
	import type { Journal } from './types'
	import { calories, explain, label, stamp, timeIn } from './model'
	import Photo from './Photo.svelte'
	let {
		journal,
		entry,
		circle,
		edit,
	}: { journal: Journal; entry: WellnessEntry; circle: boolean; edit: () => void } = $props()
	const icons = { breakfast: Coffee, lunch: Sun, dinner: Moon, snack: Apple, water: Droplet }
	let Icon = $derived(icons[entry.kind])
	let zh = $derived(journal.lang === 'zh-CN')
	let session = $derived(journal.session)
	let settings = $derived(journal.settings)
	let own = $derived(entry.owner_id === session.user.id)
	let water = $derived(entry.kind === 'water')
	let analyzing = $state(false),
		sending = $state(false),
		removing = $state(false)
	let confirm = $state<number>()
	let error = $state(''),
		body = $state(''),
		replying = $state(false),
		expanded = $state(false)
	let retryAnalysis: { key: string; revision: number } | undefined
	let retryText: { key: string; revision: number; text: string } | undefined
	const history = createInfiniteQuery(() => ({
		queryKey: ['wellness', 'comments', entry.id],
		gcTime: 0,
		enabled: expanded,
		refetchInterval: circle ? 25000 : 60000,
		initialPageParam: undefined as number | undefined,
		queryFn: async ({ signal, pageParam }: { signal: AbortSignal; pageParam?: number }) => {
			const { data } = await wellnessComments({
				client: session.client,
				path: { id: entry.id },
				query: { before_id: pageParam },
				signal,
			})
			session.check()
			signal.throwIfAborted()
			return data
		},
		getNextPageParam: (last: WellnessComments) => (last.more ? last.items.at(-1)?.id : undefined),
	}))
	let comments = $derived(
		expanded && !history.isError && history.data
			? history.data.pages.flatMap((p) => p.items)
			: entry.comments,
	)
	let needPhotoModel = $derived(
		entry.has_photo && !settings.model?.supports_image && !entry.description && !entry.kcal,
	)
	let privateError = $state('')
	function issue(e: unknown) {
		if (e instanceof Failure && [403, 404, 409].includes(e.status)) journal.refresh()
		return explain(e, zh)
	}
	async function analyze() {
		if (analyzing || !entry.can_analyze || !settings.model || needPhotoModel) return
		error = ''
		analyzing = true
		if (!retryAnalysis || retryAnalysis.revision !== entry.revision)
			retryAnalysis = { key: creationKey(), revision: entry.revision }
		try {
			await wellnessAnalyze({
				client: session.client,
				path: { id: entry.id },
				body: {
					client_id: retryAnalysis.key,
					model_binding: settings.model.binding,
					revision: entry.revision,
					language: zh ? 'zh' : 'en',
				},
			})
			retryAnalysis = undefined
			journal.refresh()
			journal.notice(zh ? '阿罗娜已发布分析' : 'Arona posted an analysis')
		} catch (e) {
			if (e instanceof Failure) retryAnalysis = undefined
			error = issue(e)
		} finally {
			analyzing = false
		}
	}
	async function comment(event: SubmitEvent) {
		event.preventDefault()
		const text = body.trim()
		if (!text || sending) return
		sending = true
		error = ''
		if (!retryText || retryText.revision !== entry.revision || retryText.text !== text)
			retryText = { key: creationKey(), revision: entry.revision, text }
		try {
			await wellnessComment({
				client: session.client,
				path: { id: entry.id },
				body: {
					client_id: retryText.key,
					revision: entry.revision,
					body: text,
				},
			})
			body = ''
			replying = false
			retryText = undefined
			journal.refresh()
		} catch (e) {
			error = issue(e)
		} finally {
			sending = false
		}
	}
	async function remove() {
		if (confirm === undefined || removing) return
		privateError = ''
		removing = true
		try {
			if (confirm === 0) {
				await wellnessDelete({
					client: session.client,
					path: { id: entry.id },
					query: { revision: entry.revision },
				})
			} else {
				await wellnessRemoveComment({ client: session.client, path: { id: confirm } })
			}
			confirm = undefined
			journal.refresh()
			journal.notice(zh ? '已删除' : 'Deleted')
		} catch (e) {
			privateError = issue(e)
		} finally {
			removing = false
		}
	}
</script>

<article class={['wj-entry', { 'wj-water': water }]} data-kind={entry.kind}>
	<div class="wj-marker">
		{#if circle}<MemberAvatar {session} username={entry.username} />{:else}<Icon size={17} />{/if}
	</div>
	<div class="wj-record">
		<div class="wj-entry-head">
			<div class="wj-row">
				{#if circle}<b class="wj-author" title={'@' + entry.username}>{entry.name}</b>{/if}
				<h3>
					{label(entry.kind, zh)}{#if water}
						· {entry.water_ml} mL{/if}
				</h3>
				<time datetime={entry.logged_at} title={settings.timezone}>
					{circle
						? stamp(entry.logged_at, settings.timezone, zh)
						: timeIn(settings.timezone, entry.logged_at)}
				</time>
				{#if !water && entry.kcal_low !== null}
					<span class="wj-kcal">
						{entry.kcal === null ? (zh ? '估算 ' : 'Est. ') : ''}{calories(entry.kcal_low, entry.kcal_high)} kcal
					</span>
				{/if}
			</div>
			{#if own}
				<div class="wj-actions">
					<button
						class="wj-icon"
						aria-label={zh ? '编辑打卡' : 'Edit entry'}
						onclick={edit}
						disabled={analyzing}
					>
						<Pencil size={15} />
					</button>
					<button
						class="wj-icon delete"
						aria-label={zh ? '删除打卡' : 'Delete entry'}
						onclick={() => {
							confirm = 0
							privateError = ''
						}}
						disabled={analyzing}
					>
						<Trash2 size={15} />
					</button>
				</div>
			{/if}
		</div>
		{#if entry.description || entry.has_photo}
			<div class="wj-content">
				{#if entry.has_photo}<Photo {session} {entry} {zh} />{/if}
				{#if entry.description}<p>{entry.description}</p>{/if}
			</div>
		{/if}
		<div class="wj-record-buttons">
			{#if entry.can_analyze}
				{#if settings.model && !needPhotoModel}
					<button class="wj-arona" disabled={analyzing} onclick={analyze}>
						{#if analyzing}<RefreshCw size={17} class="wj-spin" />{zh ? '阿罗娜正在分析…' : 'Analyzing…'}
						{:else}<img src={portrait} width="22" height="22" alt="" />{zh
								? '阿罗娜分析'
								: 'Ask Arona'}<Sparkles size={14} />{/if}
					</button>
				{:else}
					<button class="wj-link" onclick={() => journal.nav.go('/user/settings/ai')}>
						{needPhotoModel
							? zh
								? '配置读图模型'
								: 'Choose a vision model'
							: zh
								? '配置阿罗娜'
								: 'Set up Arona'}<ArrowUpRight size={14} />
					</button>
				{/if}
			{/if}
			<button class="wj-link" aria-expanded={replying} onclick={() => (replying = !replying)}>
				<MessageCircle size={15} />{replying ? (zh ? '收起' : 'Close') : zh ? '评论' : 'Comment'}
			</button>
			{#if !water && !entry.can_analyze}<small>
					{zh ? '对方未允许模型分析' : 'Model access not granted'}
				</small>{/if}
		</div>
		{#if entry.can_analyze && settings.model}
			<small class="wj-model-hint">
				{#if needPhotoModel}
					{zh
						? '当前模型不能读图。可补充文字或切换模型。'
						: 'This model needs a description or a switch to vision.'}
				{:else}
					{zh ? '用我的' : 'Use my'}
					{settings.model.model} · {label(settings.preferences.preset, zh)}
					{#if entry.has_photo}
						· {settings.model.supports_image
							? zh
								? '会发送照片（动图取首帧）'
								: 'Photo shared, first frame only'
							: zh
								? '仅发送文字'
								: 'Text only'}{/if}
					· {own
						? zh
							? '分析随记录可见'
							: 'Shared with this entry'
						: zh
							? '你和发布者可见'
							: 'You and the author only'}
				{/if}
			</small>
		{/if}
		{#if error}<p class="wj-feedback error" role="alert">{error}</p>{/if}
		{#if replying}
			<form class="wj-reply" onsubmit={comment}>
				<textarea
					bind:value={body}
					rows="2"
					maxlength="1000"
					required
					aria-label={zh ? '评论内容' : 'Comment text'}
					disabled={sending}
					placeholder={own
						? zh
							? '写下补充，随这次打卡可见'
							: 'Add a note visible with the entry'
						: zh
							? '只有你和发布者可见'
							: 'Only you and the author can read this'}></textarea>
				<button class="wj-btn solid" disabled={sending || !body.trim()}>
					<Send size={15} />{zh ? '发送' : 'Send'}
				</button>
			</form>
		{/if}

		{#each comments as item (item.id)}
			{const ai = $derived(item.kind === 'arona')}
			<section class={['wj-comment', { analysis: ai }]}>
				<div class="wj-comment-head">
					{#if ai}<img src={portrait} width="32" height="32" alt="" />
					{:else}<MemberAvatar {session} username={item.username} />{/if}
					<div>
						<div class="wj-row">
							<b>{ai ? (zh ? '阿罗娜' : 'Arona') : item.name}</b>
							{#if ai}
								<span>{item.model}</span>
								<span>{zh ? `${item.name} 发起` : `Asked by ${item.name}`}</span>
							{/if}
						</div>
						<div class="wj-row wj-byline">
							<time datetime={item.created_at}>{stamp(item.created_at, settings.timezone, zh)}</time>
							{#if ai}<span>
									{item.used_image ? (zh ? '已读图' : 'Photo used') : zh ? '文字分析' : 'Text only'}
								</span>{/if}
							{#if entry.revision !== item.entry_revision}<span>
									{zh ? '编辑前的记录' : 'Before edit'}
								</span>{/if}
						</div>
					</div>
					{#if item.initiator_id === session.user.id}
						<button
							class="wj-icon delete"
							onclick={() => {
								confirm = item.id
								privateError = ''
							}}
							aria-label={zh ? '删除评论' : 'Delete comment'}
						>
							<Trash2 size={15} />
						</button>
					{/if}
				</div>
				{#if ai}
					<strong class="wj-estimate">
						{item.kcal_low !== null
							? (zh ? '估算热量 ' : 'Estimated ') + calories(item.kcal_low, item.kcal_high) + ' kcal'
							: zh
								? '信息不足，未估算热量'
								: 'Not enough information to estimate calories'}
					</strong>
				{/if}
				<p>{item.body}</p>
				{#if item.suggestion}<p class="wj-advice">
						<b>{zh ? '建议' : 'Suggestion'}</b>{item.suggestion}
					</p>{/if}
			</section>
		{/each}
		{#if entry.more_comments || expanded}
			<div class="wj-row">
				{#if !expanded || history.hasNextPage || history.isError}
					<button
						class="wj-link"
						disabled={expanded && history.isFetching}
						onclick={() => {
							if (!expanded) expanded = true
							else if (history.isError) void history.refetch()
							else void history.fetchNextPage()
						}}
					>
						<ChevronDown size={16} />{history.isError
							? zh
								? '重新加载评论'
								: 'Retry'
							: zh
								? '查看更早评论'
								: 'Earlier comments'}
					</button>
				{/if}
				{#if expanded}<button class="wj-link" onclick={() => (expanded = false)}>
						<ChevronUp size={16} />{zh ? '收起评论' : 'Show fewer'}
					</button>{/if}
			</div>
		{/if}
	</div>
</article>

{#if confirm !== undefined}
	<Modal
		title={confirm === 0
			? zh
				? '删除这次打卡？'
				: 'Delete this entry?'
			: zh
				? '删除这条评论？'
				: 'Delete this comment?'}
		lang={journal.lang}
		kicker={entry.local_day}
		locked={removing}
		close={() => (confirm = undefined)}
	>
		<p>
			{confirm === 0
				? zh
					? '这条记录的照片和所有评论会一并删除，无法撤销。'
					: 'Its photo and all comments will be removed permanently.'
				: zh
					? '删除后无法恢复。若这是你的热量分析，当日统计将重新计算。'
					: 'This cannot be undone. Totals will be recalculated if needed.'}
		</p>
		{#if privateError}<p class="wj-feedback error" role="alert">{privateError}</p>{/if}
		{#snippet footer()}
			<button class="wj-btn" disabled={removing} onclick={() => (confirm = undefined)}>
				{zh ? '取消' : 'Cancel'}
			</button>
			<button class="wj-btn danger" disabled={removing} onclick={remove}>
				{zh ? '确认删除' : 'Delete permanently'}
			</button>
		{/snippet}
	</Modal>
{/if}
