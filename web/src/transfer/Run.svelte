<script lang="ts">
	import { onMount } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { ArrowRight, RefreshCw, History } from '@lucide/svelte'
	import type { Navigation } from '../core/navigation.svelte'
	import { Failure, type Session } from '../core/session'
	import type { Lang } from '../board/types'
	import { zoneFor } from '../history/dates'
	import { zoned } from '../views/schedule'
	import Modal from '../drive/Modal.svelte'
	import Csv from './Csv.svelte'
	import Source from './Source.svelte'
	import { receipt, stamp, issue, providers, type Provider, type ReturnCode } from './model'
	import { status, start, imported, type Start } from './service'

	let {
		session,
		lang,
		nav,
		source,
		callback,
		clearCode,
	}: {
		session: Session
		lang: Lang
		nav: Navigation
		source: Provider
		callback?: ReturnCode
		clearCode: () => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let clock = $derived(zoned(zoneFor(session.user.settings?.timezone)))
	let review = $state.raw<{ action: Start; count: number; revision: string }>()
	let sending = $state(false),
		locked = $state(false),
		dirty = $state(false)
	let pending = $state.raw<{ before: string; since: number }>()
	let uncertain = $state(false),
		message = $state(''),
		paused = $state(false)
	let controller = $state.raw<AbortController>()
	let report = $state<HTMLElement>()
	let query = createQuery(() => ({
		...status(session, source),
		refetchInterval: (cache) => {
			if (paused || cache.state.status === 'error') return false
			return pending || receipt(cache.state.data ?? undefined) === 'busy' ? 3000 : false
		},
		refetchIntervalInBackground: false,
	}))
	let result = $derived(query.data ?? undefined)
	let revision = $derived(stamp(result))
	let phase = $derived(receipt(result))
	let waiting = $derived(!!pending || phase === 'busy')
	let block = $derived(waiting || locked || sending || uncertain || query.isPending || query.isError)
	let name = $derived(providers[source].name)
	let observed = $state(false)
	$effect(() => {
		if (query.isError || query.isPending) return
		if (phase === 'busy') {
			observed = true
		} else if (phase !== 'empty' && ((pending?.before !== revision && !!pending) || observed)) {
			pending = undefined
			observed = paused = uncertain = false
			imported(session)
		}
	})
	$effect(() => {
		if (!pending) return
		const timer = setTimeout(() => (paused = true), Math.max(0, 120000 + pending.since - Date.now()))
		return () => clearTimeout(timer)
	})
	onMount(() => {
		const off = nav.guard(
			(physical) =>
				!sending &&
				!locked &&
				(!dirty ||
					(!physical &&
						window.confirm(
							zh
								? '离开将放弃尚未提交的导入设置，继续吗？'
								: 'Discard the current import settings and leave?',
						))),
		)
		const clear = () => {
			controller?.abort()
			review = undefined
		}
		window.addEventListener('pagehide', clear)
		return () => {
			clear()
			off()
			window.removeEventListener('pagehide', clear)
		}
	})
	function begin(action: Start, count: number) {
		if (block || review) return
		review = { action, count, revision }
	}
	function lock(value: boolean) {
		locked = value
	}
	function changed(value: boolean) {
		dirty = value
	}
	async function refresh() {
		if (sending || locked) return
		const check = await query.refetch()
		if (!check.isError) {
			uncertain = false
			message = ''
		}
	}
	async function send() {
		if (!review || block) return
		const current = review
		const c = new AbortController()
		controller = c
		sending = true
		message = ''
		let submitted = false
		try {
			const before = await query.refetch()
			if (c.signal.aborted) return
			if (
				before.isError ||
				stamp(before.data ?? undefined) !== current.revision ||
				receipt(before.data ?? undefined) === 'busy'
			) {
				message = zh
					? '导入状态有变化，请重新核对后继续。'
					: 'Import status changed. Review it before proceeding.'
				return
			}
			submitted = true
			await start(session, current.action, c.signal)
			if (c.signal.aborted) return
			pending = { before: current.revision, since: Date.now() }
			paused = dirty = false
			clearCode()
			void query.refetch()
		} catch (error) {
			if (c.signal.aborted) return
			if (!submitted || (error instanceof Failure && error.status >= 400 && error.status < 500)) {
				message =
					error instanceof Failure && error.status === 413
						? zh
							? '文件过大，请缩小文件后重试。'
							: 'File too large. Try a smaller file.'
						: zh
							? '未能提交，请检查导入格式、授权或权限。'
							: 'Unable to submit. Check the source format, authorization and permissions.'
			} else {
				uncertain = true
				message = zh
					? '未收到提交结果。请先刷新状态并核对已有数据，避免重复导入。'
					: 'Submission unconfirmed. Refresh the status and check imported data before trying again.'
			}
		} finally {
			review = undefined
			controller = undefined
			sending = false
			if (!c.signal.aborted) report?.scrollIntoView({ block: 'start' })
		}
	}
</script>

<section bind:this={report}>
	<div class="group spread">
		<h2 class="group"><History size={17} />{zh ? '导入状态' : 'Import status'}</h2>
		<button
			class="action frame"
			aria-label={zh ? '刷新导入状态' : 'Refresh import status'}
			onclick={refresh}
			disabled={sending || locked || query.isFetching}
		>
			<RefreshCw size={17} />
		</button>
	</div>
	{#if message}<p role="alert" class="issue">{message}</p>{/if}
	{#if query.isError}
		<p class="issue" role="alert">
			{zh ? '未能读取状态。请检查访问权限或刷新。' : 'Status unavailable. Check your access or refresh.'}
		</p>
	{:else if query.isPending}
		<p role="status">{zh ? '正在查找导入记录…' : 'Checking import history…'}</p>
	{:else if waiting}
		<p class="notice" role="status">
			{paused
				? zh
					? '尚未收到完成结果。请稍后刷新，避免重复导入。'
					: 'No completion report yet. Refresh later before starting another import.'
				: zh
					? '已提交，服务器正在处理。可以先离开此页，稍后再回来查看结果。'
					: 'Submitted for processing. You can leave and return later to check progress.'}
		</p>
		{#if !paused}<progress aria-label={zh ? '导入中' : 'Importing'}></progress>{/if}
	{:else if phase === 'empty'}
		<p class="hint">{zh ? '此账户还没有从该来源导入过数据。' : 'No previous import from this source.'}</p>
	{:else}
		<div class="group spread">
			{#if phase === 'done'}
				<strong role="status">{zh ? '导入已完成' : 'Import complete'}</strong>
			{:else}
				<strong role="alert" class="issue">{zh ? '上次导入失败' : 'Previous import failed'}</strong>
			{/if}
			<button class="action frame" onclick={() => nav.go('/projects')}>
				{zh ? '查看项目' : 'View projects'}<ArrowRight size={16} />
			</button>
		</div>
		<p class="hint">
			{clock.local(result?.started_at).replace('T', ' ')} → {clock
				.local(result?.finished_at)
				.replace('T', ' ')} · {clock.zone}
		</p>
		{#if phase === 'error'}<p class="notice">{issue(result?.error_kind, zh)}</p>
		{:else}<p class="hint">
				{zh
					? '再次导入相同来源可能产生重复项目和任务。'
					: 'Importing the same source again may create duplicate projects and tasks.'}
			</p>{/if}
	{/if}
</section>
{#if !query.isPending && !waiting && (!query.isError || query.data !== undefined)}
	<div class="origin" inert={query.isError || uncertain || sending}>
		{#if source === 'csv'}
			<Csv {session} {zh} {begin} {lock} {changed} />
		{:else}
			<Source {session} {zh} {source} {callback} {clearCode} {begin} {lock} {changed} />
		{/if}
	</div>
{/if}
{#if review}
	<Modal
		{lang}
		title={zh ? '确认导入' : 'Confirm import'}
		kicker={name}
		locked={sending}
		close={() => (review = undefined)}
	>
		<div class="integration-form">
			<strong>{name} → @{session.user.username}</strong>
			{#if 'file' in review.action}<span>{review.action.file.name}</span>{/if}
			{#if review.action.kind === 'credentials'}<span>{review.action.body.url}</span>{/if}
			{#if review.count}<span>{zh ? '数据行' : 'Source rows'} · {review.count}</span>{/if}
			<p class="notice">
				{zh
					? '将向当前账户添加数据。已有内容不会自动合并，重复导入会产生副本。请确认来源和目标账户。'
					: 'This adds data to your account. Existing items are not merged. Importing again can create duplicates. Verify both the source and account.'}
			</p>
			{#if sending}
				<p role="status">
					{'file' in review.action
						? zh
							? '正在提交文件，等待服务器确认…'
							: 'Submitting file and waiting for confirmation…'
						: zh
							? '正在提交导入申请…'
							: 'Submitting import request…'}
				</p>
				<progress aria-label={zh ? '提交中' : 'Submitting'}></progress>
			{/if}
		</div>
		{#snippet footer()}
			<button class="action frame" disabled={sending} onclick={() => (review = undefined)}>
				{zh ? '返回核对' : 'Back'}
			</button>
			<button class="action solid" disabled={block || revision !== review?.revision} onclick={send}>
				{zh ? '开始导入' : 'Start import'}
			</button>
		{/snippet}
	</Modal>
{/if}

<style>
	.origin {
		display: contents;
	}
	.origin :global(section) {
		background: var(--surface);
		border: 1px solid var(--line);
		padding: clamp(12px, 1.8vw, 22px);
		min-width: 0;
	}
	.origin[inert] :global(section) {
		opacity: 0.6;
	}
</style>
