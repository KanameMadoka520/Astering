<script lang="ts">
	import { onDestroy } from 'svelte'
	import { Bell, BellRing } from '@lucide/svelte'
	import type { Subscription, TaskReadOneBody } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import type { Lang } from '../board/types'
	import { inherited, type Kind } from './model'
	import { follow } from './service'
	let {
		session,
		lang,
		kind,
		id,
		subscription,
		collapseAtNarrow = false,
	}: {
		session: Session
		lang: Lang
		kind: Kind
		id: number
		subscription?: Subscription | null
		collapseAtNarrow?: boolean
	} = $props()
	const helpId = $props.id()
	let busy = $state(false),
		failed = $state(false),
		result = $state<'confirmed' | 'unchanged' | 'unknown'>()
	let wanted = false
	let alive = true
	onDestroy(() => (alive = false))
	let zh = $derived(lang === 'zh-CN')
	let on = $derived(!!subscription)
	let via = $derived(inherited(subscription, kind, id))
	let action = $derived(on ? (zh ? '取消订阅' : 'Unsubscribe') : zh ? '订阅' : 'Subscribe')
	let object = $derived(kind === 'task' ? (zh ? '此任务' : 'this task') : zh ? '此项目' : 'this project')
	let title = $derived(zh ? action + object : action + (on ? ' from ' : ' to ') + object)
	let hint = $derived(
		via
			? zh
				? '沿用上层订阅，取消只会静音此处'
				: 'Inherited. Unsubscribing mutes only this item.'
			: kind === 'project'
				? zh
					? '接收此项目和子项目的动态'
					: 'Updates to this project and its subprojects'
				: zh
					? '接收任务评论和指派通知'
					: 'Get updates on comments and assignments',
	)
	function current(target: { session: Session; kind: Kind; id: number }) {
		return (
			alive &&
			!target.session.signal.aborted &&
			session === target.session &&
			kind === target.kind &&
			id === target.id
		)
	}
	function checkResult(target: { session: Session; id: number }, reads: number, expected: boolean) {
		const actual = target.session.cache.getQueryState<TaskReadOneBody | null>(['task', target.id])
		if (actual?.status !== 'success' || actual.dataUpdateCount <= reads || actual.data?.id !== target.id)
			return 'unknown'
		return !!actual.data.subscription === expected ? 'confirmed' : 'unchanged'
	}
	async function toggle() {
		if (busy || session.guest || result === 'unknown') return
		const target = { session, kind, id }
		const reads = session.cache.getQueryState(['task', id])?.dataUpdateCount ?? 0
		const expected = !on
		busy = true
		failed = false
		result = undefined
		wanted = expected
		let unconfirmed = false
		try {
			await follow(target.session, target.kind, target.id, !expected)
		} catch {
			unconfirmed = true
		} finally {
			if (current(target)) {
				if (target.kind === 'task') {
					const verified = checkResult(target, reads, expected)
					if (unconfirmed || verified !== 'confirmed') result = verified
				} else failed = unconfirmed
			}
			busy = false
		}
	}
	async function refresh() {
		if (busy || session.guest || kind !== 'task') return
		const target = { session, kind, id }
		const queryKey = ['task', id]
		const reads = session.cache.getQueryState(queryKey)?.dataUpdateCount ?? 0
		busy = true
		try {
			await target.session.cache.refetchQueries({ queryKey, exact: true, type: 'active' })
			if (current(target)) result = checkResult(target, reads, wanted)
		} finally {
			busy = false
		}
	}
</script>

{#if !session.guest}
	<button
		class={['follow', { compact: kind === 'task', narrow: collapseAtNarrow }]}
		disabled={busy || result === 'unknown'}
		aria-label={title}
		aria-describedby={collapseAtNarrow ? helpId : undefined}
		aria-pressed={on}
		title={hint}
		onclick={toggle}
	>
		{#if on}<BellRing size={16} />{:else}<Bell size={16} />{/if}
		<span>
			{kind === 'task' ? action : title}{#if via && kind === 'task'}
				· {zh ? '继承' : 'Inherited'}{/if}
			{#if kind === 'project'}<small>{hint}</small>{/if}
		</span>
	</button>
	{#if collapseAtNarrow}
		<span class="focus-help" id={helpId} role="tooltip">{title}{zh ? '。' : '. '}{hint}</span>
	{/if}
	{#if result === 'confirmed'}
		<small class="feedback" role="status">
			{zh ? '已核对订阅状态。' : 'Subscription confirmed from the server.'}
		</small>
	{:else if result === 'unchanged'}
		<small class="failure" role="alert">
			{zh ? '已核对，订阅未发生变化。' : 'Checked with the server. Subscription is unchanged.'}
		</small>
	{:else if result === 'unknown'}
		<div class="feedback">
			<small role="status">{zh ? '暂时无法确认订阅状态。' : 'Subscription status is unconfirmed.'}</small>
			<button class="ba-control" disabled={busy} onclick={refresh}>
				{zh ? '核对订阅状态' : 'Check subscription status'}
			</button>
		</div>
	{/if}
	{#if failed}<small class="failure" role="alert">
			{zh
				? '订阅未更新，请核对当前状态后重试。'
				: 'Could not update subscription. Check its current status before retrying.'}
		</small>{/if}
{/if}

<style>
	.follow {
		font: inherit;
		color: var(--ink);
		display: flex;
		align-items: center;
		text-align: start;
		gap: 12px;
		padding: 12px;
		background: var(--surface);
		width: 100%;
		border: 1px solid var(--line);
		font-weight: 620;
		line-height: 1.4;
		overflow-wrap: anywhere;
	}
	.follow:hover {
		background: var(--paper);
	}
	.follow :global(svg) {
		flex: none;
	}
	.follow[aria-pressed='true'] :global(svg) {
		color: var(--blue);
	}
	.follow.compact {
		gap: 5px;
		width: auto;
		min-height: 32px;
		padding: 6px 9px;
		font-size: 0.81rem;
	}
	.follow small,
	.feedback,
	.failure {
		display: block;
		color: var(--muted);
		font-size: 0.77rem;
		font-weight: 450;
		margin-top: 3px;
	}
	.failure {
		color: var(--error);
	}
	.focus-help {
		display: none;
	}
	@media (max-width: 360px) {
		.follow.compact.narrow {
			width: 44px;
			min-height: 44px;
			flex: none;
			justify-content: center;
			padding-inline: 0;
		}
		.follow.narrow > span {
			display: none;
		}
		.follow.narrow:focus-visible + .focus-help {
			display: block;
			position: absolute;
			z-index: 1;
			inset-inline: 0;
			inset-block-start: calc(100% + 4px);
			padding: 6px 8px;
			background: var(--surface);
			color: var(--ink);
			border: 1px solid var(--line);
			font-size: 0.8125rem;
			pointer-events: none;
		}
	}
	@media (pointer: coarse) {
		.follow.compact,
		.feedback button {
			min-height: 44px;
		}
	}
</style>
