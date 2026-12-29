<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { ArrowUpRight } from '@lucide/svelte'
	import { references } from '../drive/service'
	import { size, formatDate } from '../drive/model'
	import Usage from './Usage.svelte'
	import { link, type Item, type Context } from './model'
	let { nav, session, lang, zone, row }: Context & { zone: string; row: Item } = $props()
	let zh = $derived(lang === 'zh-CN')
	let destination = $derived(link(row))
	let file = $derived(row.kind === 'file' && row.in_drive ? row.file_id : 0)
	const usage = createQuery(() => {
		const id = file
		return {
			queryKey: ['storage', 'detail', id, row.revision],
			enabled: id > 0,
			gcTime: 0,
			retry: false,
			queryFn: ({ signal }) => references(session, id, signal),
		}
	})
</script>

<div class="more">
	{#if row.kind === 'file'}
		<div class="facts">
			<b>{row.mime || '—'}</b>
			<span>{formatDate(row.created, lang, zone, true)}</span>
			<span>{zh ? '原件' : 'Original'} · {size(row.size)}</span>
			<span>{zh ? '缩略图' : 'Previews'} · {size(row.preview_bytes)}</span>
		</div>
		{#if !row.storage_complete}<p>
				{zh
					? '原件或缩略图的实际占用尚未完整核实。'
					: 'Actual file or thumbnail size could not be fully verified.'}
			</p>{/if}
		{#if !row.in_drive}
			<p>
				{zh
					? '这个原件由应用管理。这里仅可清理已有缩略图。'
					: 'Managed outside Drive. Only thumbnails can be cleaned here.'}
			</p>
		{:else if usage.isError}
			<button onclick={() => usage.refetch()}>
				{zh ? '使用位置读取失败，重试' : 'Could not read references. Retry'}
			</button>
		{:else if usage.data}
			<b>{zh ? '使用位置' : 'Used in'} · {usage.data.length}</b>
			{#if usage.data.length}<Usage {nav} {lang} rows={usage.data} />
				<small>
					{zh
						? '先在相关位置解除引用，再清理原件。这里不会自动删除关联内容。'
						: 'Remove references at their source before cleaning the original. No linked content is removed automatically.'}
				</small>{/if}
		{:else}<p role="status">{zh ? '正在核对引用…' : 'Checking references…'}</p>{/if}
	{:else}
		<div class="facts">
			<b>{localize('task.attachment.title', zh ? '附件' : 'Attachments')} · {row.attachment_count}</b>
			<span>{formatDate(row.updated, lang, zone, true)}</span>
			<span>{zh ? '记录占用' : 'Chat data'} · {size(row.bytes)}</span>
		</div>
		{#if row.shared_attachments}<p>
				{zh
					? '附件有独立引用，删除会话不会释放所有附件占用。'
					: 'Attachments are referenced elsewhere. Deleting the chat may not free attachment storage.'}
			</p>{/if}
		<p>
			{zh
				? '只删除会话记录，网盘原件和任务附件均保留。'
				: 'Deletes chat history only. Drive originals and task attachments stay.'}
		</p>
	{/if}
	{#if destination}
		<div>
			<button class="action frame" onclick={() => destination && nav.go(destination)}>
				{row.kind === 'file'
					? zh
						? '到网盘查看'
						: 'Open Drive'
					: zh
						? '查看会话'
						: 'Open chat'}<ArrowUpRight size={14} />
			</button>
		</div>
	{/if}
</div>

<style>
	.more {
		padding: 10px 12px 15px clamp(12px, 4cqw, 65px);
		font-size: 0.87rem;
		background: var(--paper);
		line-height: 1.55;
		border-top: 1px dashed var(--line);
		display: grid;
		gap: 6px;
		overflow-wrap: anywhere;
	}
	.facts {
		display: flex;
		flex-wrap: wrap;
		gap: 6px 12px;
		font-size: 0.81rem;
		color: var(--muted);
	}
	small,
	p {
		margin: 0;
		font-size: 0.85rem;
	}
	button {
		color: var(--blue);
	}
</style>
