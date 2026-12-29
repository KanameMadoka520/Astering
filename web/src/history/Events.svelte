<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { Archive, ArchiveRestore, ArrowUpRight, CircleCheck, RotateCcw, History } from '@lucide/svelte'
	import type { ProjectHistoryItem } from '@sdk/types.gen'
	import type { Lang } from '../board/types'

	let {
		items,
		unknown,
		lang,
		zone,
		link,
		go,
	}: {
		items: ProjectHistoryItem[]
		unknown: boolean
		lang: Lang
		zone: string
		link: (id: number) => string
		go: (event: MouseEvent, url: string) => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	const marks = { completed: CircleCheck, archived: Archive, reopened: RotateCcw, unarchived: ArchiveRestore }
	let labels = $derived({
		completed: zh ? '完成项目' : 'Completed',
		archived: zh ? '归档' : 'Archived',
		reopened: zh ? '重新打开' : 'Reopened',
		unarchived: zh ? '取消归档' : 'Unarchived',
	})
	let fmt = $derived(
		new Intl.DateTimeFormat(lang, {
			timeZone: zone,
			dateStyle: 'medium',
			timeStyle: 'short',
			hourCycle: 'h23',
		}),
	)
	function stamp(value?: string) {
		const n = Date.parse(value ?? '')
		return n > 0 ? fmt.format(n) : undefined
	}
</script>

<ol>
	{#each items as item (item.id)}
		{const kind = $derived(item.kind as keyof typeof marks)}
		{const Icon = $derived(Object.hasOwn(marks, kind) ? marks[kind] : History)}
		{const created = $derived(stamp(item.created))}
		{const recorded = $derived(unknown ? undefined : stamp(item.occurred_at))}
		{const url = $derived(link(item.project_id!))}
		<li data-history-row={'event-' + item.id} data-history-project={item.project_id}>
			<div class="when">
				<i><Icon size={18} /></i>
				<div>
					<strong>{Object.hasOwn(labels, kind) ? labels[kind] : item.kind}</strong><time>
						{recorded ?? (zh ? '日期未知' : 'Unknown date')}
					</time>
				</div>
			</div>
			<div class="record">
				<a href={url} onclick={(e) => go(e, url)}>{item.title}<ArrowUpRight size={15} /></a>
				{#if created}<small>{zh ? '创建项目' : 'Project created'} · {created}</small>{/if}
			</div>
			<span>
				{zh ? '目前' : 'Now'} ·
				{#if item.is_completed}{zh ? '已完成' : 'Complete'}{/if}
				{#if item.is_archived}{localize('project.archived', zh ? '已归档' : 'Archived')}{/if}
				{#if !item.is_completed && !item.is_archived}{zh ? '进行中' : 'Active'}{/if}
			</span>
		</li>
	{/each}
</ol>

<style>
	ol {
		list-style: none;
		padding: 0;
		margin: 0;
	}
	li {
		display: grid;
		grid-template-columns: clamp(196px, 24%, 330px) minmax(0, 1fr) auto;
		align-items: center;
		gap: 8px 26px;
		padding: 18px 4px;
		position: relative;
		overflow-wrap: anywhere;
		border-bottom: 1px solid var(--line);
	}
	li:before {
		content: '';
		position: absolute;
		inset: 0 auto 0 23px;
		border-left: 1px solid var(--muted);
	}
	li:first-child:before {
		top: 50%;
	}
	li:last-child:before {
		bottom: 50%;
	}
	.when {
		display: flex;
		align-items: center;
		gap: 14px;
		font-size: 0.925rem;
	}
	.when i {
		width: 38px;
		height: 38px;
		display: grid;
		place-items: center;
		flex: none;
		position: relative;
		background: var(--ink);
		color: var(--surface);
	}
	a {
		font-size: 1.04rem;
		font-weight: 720;
		text-decoration: none;
	}
	a:hover {
		text-decoration: underline;
	}
	time,
	span,
	small {
		display: block;
		color: var(--muted);
		font-size: 0.8125rem;
		margin-top: 3px;
	}
	@container history (max-width:760px) {
		li {
			grid-template-columns: minmax(0, 1fr);
			gap: 10px;
		}
		.record,
		span {
			margin-inline-start: 52px;
		}
		li:before {
			inset: 0 auto 0 23px;
		}
		li:first-child:before {
			top: 35px;
		}
		li:last-child:before {
			bottom: calc(100% - 35px);
		}
	}
</style>
