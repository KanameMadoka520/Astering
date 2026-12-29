<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { RotateCw, CornerDownLeft, X } from '@lucide/svelte'
	import type { Item, Steering } from './steering.svelte'
	let {
		queue,
		zh,
		running,
		restore,
		disabled,
	}: {
		queue: Steering
		zh: boolean
		running?: string
		restore?: (item: Item) => void
		disabled: boolean
	} = $props()
	let first = $derived(queue.entries[0])
	let held = $derived(first && !['queued', 'sending'].includes(first.state))
	function label(phase: Item['state']) {
		switch (phase) {
			case 'queued':
				return zh ? '等待前一条' : 'Queued in order'
			case 'sending':
				return zh ? '正在送达' : 'Sending'
			case 'refused':
				return zh ? '原任务未接受这条补充' : 'The run declined this instruction'
			case 'stopped':
				return zh ? '原任务已停止接收，未转交新一轮' : 'Run ended. Not sent to another turn.'
			case 'lost_access':
				return zh ? '当前授权无法继续，请核对权限' : 'Check access before continuing'
			case 'unknown':
				return zh ? '未收到回执。可用原编号重试' : 'No receipt. Retry with the same ID.'
		}
	}
</script>

{#if first}
	<section class="ar-queue" aria-label={zh ? '待确认的补充指令' : 'Unconfirmed instructions'}>
		<div class="ar-queue-line" role="status">
			<strong>{queue.entries.length}</strong><span>
				{queue.full ? (zh ? '队列已满，请先核对' : 'Queue full. Check receipts.') : label(first.state)}
			</span>
			{#if !held}<q>{first.message.slice(0, 90)}</q>{/if}
		</div>
		{#if held}
			<div class="ar-held">
				{#each queue.entries as item, i (item.request_id)}
					<div class="ar-queue-line">
						{#if i}<small>{label(item.state)}</small>{/if}
						<q>{item.message}</q>
					</div>
					<div class="ar-queue-actions">
						{#if !i && item.state === 'unknown' && running === item.turn_id}
							<button
								type="button"
								class="action"
								{disabled}
								data-steer-retry
								onclick={() => queue.retry(item.request_id, running)}
							>
								<RotateCw size={14} />{localize('sharing.retry', zh ? '重试' : 'Retry')}
							</button>
						{/if}
						{#if restore && !['sending', 'unknown', 'lost_access'].includes(item.state) && item.message.length <= (running ? 64000 : 12000)}
							<button
								type="button"
								class="action"
								{disabled}
								data-steer-restore
								onclick={() => {
									if (!restore) return
									restore(item)
								}}
							>
								<CornerDownLeft size={14} />{zh ? '取回草稿' : 'Copy to draft'}
							</button>
						{/if}
						{#if item.state !== 'sending'}
							<button
								type="button"
								class="action"
								{disabled}
								data-steer-dismiss
								onclick={() => queue.remove(item.request_id)}
							>
								<X size={14} />{zh ? '移除' : 'Dismiss'}
							</button>
						{/if}
					</div>
				{/each}
				<small>
					{zh
						? '请核对记录。移除不会撤销已送达的内容，后续补充将按顺序继续。页面刷新后仅保留已送达的内容。'
						: 'Check receipts first. Dismissal resumes the queue without undoing accepted instructions. Only accepted items survive reload.'}
				</small>
			</div>
		{/if}
	</section>
{/if}

<style>
	.ar-queue {
		padding: 4px 8px;
		border-inline-start: 3px solid var(--ink);
		font-size: 0.84rem;
	}
	.ar-queue-line,
	.ar-queue-actions {
		display: flex;
		align-items: center;
		gap: 7px;
		min-width: 0;
	}
	.ar-queue-line span {
		overflow-wrap: anywhere;
	}
	.ar-queue-line strong {
		font-family: var(--mono);
	}
	.ar-queue-line q {
		flex: 1;
		white-space: nowrap;
		text-overflow: ellipsis;
		overflow: hidden;
		min-width: 0;
		color: var(--muted);
	}
	.ar-held {
		max-height: min(20dvh, 180px);
		overflow: auto;
		overscroll-behavior: contain;
	}
	.ar-held q {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		max-height: 5lh;
		overflow: auto;
	}
	.ar-queue-actions {
		gap: 3px;
		flex-wrap: wrap;
		margin: 4px 0;
	}
	.ar-queue-actions .action {
		padding-inline: 6px;
		font-size: 0.8rem;
	}
</style>
