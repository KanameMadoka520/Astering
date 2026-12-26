<script lang="ts">
	import { Bell, BellRing } from '@lucide/svelte'
	import type { Subscription } from '@sdk/types.gen'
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
	}: { session: Session; lang: Lang; kind: Kind; id: number; subscription?: Subscription | null } = $props()
	let busy = $state(false),
		failed = $state(false)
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
	async function toggle() {
		if (busy || session.guest) return
		busy = true
		failed = false
		try {
			await follow(session, kind, id, on)
		} catch {
			failed = true
		} finally {
			busy = false
		}
	}
</script>

{#if !session.guest}
	<button
		class={['follow', { compact: kind === 'task' }]}
		disabled={busy}
		aria-label={title}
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
</style>
