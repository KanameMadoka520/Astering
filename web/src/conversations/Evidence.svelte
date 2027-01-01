<script lang="ts">
	import {
		BookOpen,
		Images,
		ArrowUpRight,
		ListOrdered,
		FileImage,
		FileText,
		Compass,
		Users,
	} from '@lucide/svelte'
	import type { Navigation } from '../core/navigation.svelte'
	import type { RunResult } from '@sdk/types.gen'
	import { panelFor } from './companion'
	import type { Session } from '../core/session'
	import { localize } from '../i18n/messages.svelte'
	import WellnessSummary from './WellnessSummary.svelte'
	import { evidence } from './evidence'
	let { session, nav, run, zh }: { session: Session; nav: Navigation; run: RunResult; zh: boolean } = $props()
	let current = $derived(evidence(run))
	import { orderLink, type Level } from './receipts'
	function label(level: Level) {
		return zh
			? { none: '无', read: '可查看', write: '可编辑', admin: '可管理' }[level]
			: { none: 'None', read: 'Read', write: 'Edit', admin: 'Admin' }[level]
	}
	const edits = {
		wellness: {
			created: ['打卡已保存', 'Log saved'],
			updated: ['打卡已更新', 'Log updated'],
			deleted: ['打卡已删除', 'Log deleted'],
		},
		note: {
			created: ['已创建笔记', 'Note created'],
			updated: ['已更新笔记', 'Note updated'],
			deleted: ['已删除笔记', 'Note deleted'],
		},
		compass: {
			created: ['已创建星图内容', 'Compass content created'],
			updated: ['已更新星图内容', 'Compass content updated'],
			restored: ['已恢复星图版本', 'Compass revision restored'],
		},
	}
	function open(e: MouseEvent & { currentTarget: HTMLAnchorElement }) {
		if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.button !== 0) return
		e.preventDefault()
		const href = e.currentTarget.href
		nav.go(href)
		if (nav.url.href === href && nav.current.name === 'wellness') panelFor(session)?.minimize()
	}
</script>

{#each current.questions as item}
	<div class="ar-clarified">
		<span>{item.question}</span><strong>{zh ? '你的答复' : 'Your answer'}</strong>
		{item.answer}
	</div>
{/each}
{#each current.reviews as item}
	<section class="ar-clarified" data-receipt="wellness-review">
		<a href={'/wellness?tab=reviews&review_id=' + item.id} onclick={open}>
			<BookOpen size={16} />{zh ? '查看原复盘' : 'Open saved review'} · {item.from}
			{#if item.until !== item.from}
				– {item.until}{/if}
			<ArrowUpRight size={14} />
		</a>
	</section>
{/each}
{#each current.entries as item}
	<section class="ar-clarified" data-receipt={item.kind}>
		{#if item.kind === 'image'}
			<a href={'/tasks/' + item.task} onclick={open}>
				<Images size={16} /><bdi>{item.label}</bdi><ArrowUpRight size={14} />
			</a>
			{#if item.change === 'removed'}
				{zh
					? '图片已从正文移除，附件和网盘原件仍保留。'
					: 'Removed from the description. The attachment and Drive file remain.'}
			{:else if item.change === 'inserted'}
				{zh
					? '图片已附加到任务。删除这段对话不会移除任务图片。'
					: 'Attached to the task. Deleting the chat keeps the task image.'}
			{:else if item.change === 'replaced'}
				{zh
					? '已替换正文图片，原图仍在任务附件里。'
					: 'Image replaced. The original remains in task attachments.'}
			{:else if item.change === 'moved'}
				{zh ? '已移动正文图片，附件保持不变。' : 'Image moved. Attachments are unchanged.'}
			{:else}
				{zh ? '已更新图片说明，附件保持不变。' : 'Image details updated. Attachments are unchanged.'}
			{/if}
		{:else if item.kind === 'files'}
			<a href={'/tasks/' + item.task} onclick={open}>
				<FileText size={16} />{localize('aronaFiles.openTask', zh ? '查看任务附件' : 'Open task attachments')}
				· #{item.task}<ArrowUpRight size={14} />
			</a>
			<ul>
				{#each item.rows as row (row.id)}
					<li>
						<bdi>{row.name}</bdi> · {row.inserted
							? localize('aronaFiles.attached', zh ? '已附加' : 'Attached')
							: localize('aronaFiles.alreadyAttached', zh ? '已在任务中' : 'Already on task')}
					</li>
				{/each}
			</ul>
		{:else if item.kind === 'order'}
			<strong>{zh ? '已保存任务顺序' : 'Task order saved'} · {item.count}</strong>
			<span>
				{zh
					? '按优先级或日期排序时，看不到手动调整的顺序。'
					: 'Priority and date sorting can hide manual ordering.'}
			</span>
			<a href={orderLink(nav, item)} onclick={open}>
				<ListOrdered size={16} />{zh ? '查看手动顺序' : 'See manual order'} · #{item.view}<ArrowUpRight
					size={14}
				/>
			</a>
		{:else if item.kind === 'grant'}
			<strong><bdi>@{item.user}</bdi></strong>
			<div class="ar-access">
				<span>{zh ? '直接权限' : 'Direct grant'} · {label(item.direct)}</span>
				<span>{zh ? '实际权限' : 'Effective access'} · {label(item.effective)}</span>
			</div>
			{#if item.direct === 'none' && item.effective !== 'none'}
				<span>{zh ? '仍可通过团队或上级项目访问。' : 'Team or inherited access still applies.'}</span>
			{/if}
			<a href={'/projects/' + item.project + '/settings/share'} onclick={open}>
				<Users size={16} />{zh ? '查看项目权限' : 'Check access'} · #{item.project}<ArrowUpRight size={14} />
			</a>
		{:else if item.kind === 'wellness'}
			<strong>{edits.wellness[item.change][zh ? 0 : 1]}</strong>
			{#each item.logs as log}
				<WellnessSummary {log} {zh} />
			{/each}
			<a href={'/wellness?' + (item.sleep ? 'tab=sleep&' : '') + 'day=' + item.logs[0].day} onclick={open}>
				<BookOpen size={16} />{zh ? '查看当天记录' : 'View this day'}<ArrowUpRight size={14} />
			</a>
		{:else if item.kind === 'note'}
			<strong>{edits.note[item.change][zh ? 0 : 1]} · {zh ? '版本' : 'Revision'} {item.revision}</strong>
			{#if item.change === 'deleted'}
				<span>#{item.id}</span>
			{:else}
				<a href={'/notes/' + item.id} onclick={open}>
					<FileText size={16} /><bdi>{item.title}</bdi><ArrowUpRight size={14} />
				</a>
			{/if}
		{:else if item.kind === 'compass'}
			<strong>{edits.compass[item.change][zh ? 0 : 1]} · {zh ? '版本' : 'Revision'} {item.revision}</strong>
			<a href={'/compass/' + (item.scope === 'space' ? 'spaces/' : 'entries/') + item.id} onclick={open}>
				<Compass size={16} /><bdi>{item.title}</bdi><ArrowUpRight size={14} />
			</a>
		{:else}
			{#if item.kind === 'clear'}
				<strong>
					{zh
						? '已移除项目背景，原文件仍在网盘。'
						: 'Project background removed. The original remains in Drive.'}
				</strong>
			{:else}
				<strong>
					{item.file.reused
						? zh
							? '已复用网盘文件'
							: 'Reused Drive file'
						: zh
							? '已存到网盘'
							: 'Saved to Drive'}
				</strong>
				<a href={'/drive?file=' + item.file.id} onclick={open}>
					<FileImage size={16} /><bdi>{item.file.name}</bdi> · #{item.file.id}<ArrowUpRight size={14} />
				</a>
			{/if}
			{#if item.kind !== 'save'}
				<a href={'/projects/' + item.project + '/settings/background'} onclick={open}>
					<Images size={16} />{zh ? '查看项目背景' : 'Check project background'} · #{item.project}<ArrowUpRight
						size={14}
					/>
				</a>
			{/if}
		{/if}
	</section>
{/each}

<style>
	.ar-clarified {
		margin-block: 8px;
		padding: 8px 11px;
		background: var(--paper);
		font-size: 0.875rem;
		line-height: 1.55;
		border-left: 3px solid var(--blue);
		overflow-wrap: anywhere;
		white-space: pre-wrap;
	}
	[data-receipt] {
		white-space: normal;
	}
	.ar-access {
		display: flex;
		flex-wrap: wrap;
		column-gap: 1rem;
	}
	span,
	a {
		display: block;
		margin-bottom: 4px;
	}
	a {
		display: flex;
		align-items: center;
		gap: 6px;
		color: var(--blue);
		min-height: 36px;
	}
	a :global(svg) {
		flex: none;
	}
	@media (pointer: coarse) {
		a {
			min-height: 44px;
		}
	}
	bdi {
		min-width: 0;
		overflow-wrap: anywhere;
	}
</style>
