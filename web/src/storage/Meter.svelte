<script lang="ts">
	import { ArrowUpRight, ChevronDown, ChevronRight, LockKeyhole } from '@lucide/svelte'
	import type { StorageSummary } from '@sdk/types.gen'
	import { size, formatDate } from '../drive/model'
	import { percent, ratio } from '../instruments/metric'
	import { category, groups, isolate, type Context, type Filter } from './model'
	let {
		nav,
		lang,
		zone,
		summary,
		choose,
	}: Pick<Context, 'lang' | 'nav'> & {
		zone: string
		summary: StorageSummary
		choose: (filter: Filter) => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let rows = $derived.by(() => {
		let offset = 0
		return [...(summary.categories ?? [])]
			.sort((a, b) => b.bytes - a.bytes)
			.map((item) => {
				const name = category(item, zh)
				const share = ratio(item.bytes, summary.total_bytes)
				const width = Math.min(share ?? 0, 100)
				const shade = groups[item.id]?.[2] || '#7c8085'
				const segment = {
					item,
					name,
					width,
					share: percent(share),
					start: offset,
					shade,
					jump: item.cleanable ? isolate(item.id) : undefined,
				}
				offset += width
				return segment
			})
	})
	let present = $derived(
		rows.filter(
			(r) => r.item.bytes || (r.item.count > 0 && !['automations', 'settings'].includes(r.item.id)),
		),
	)
	let all = $state(false)
	let expanded = $state(false)
	const breakdown = $props.id()
	let details = $derived([
		[zh ? '文件原件（含回收站）' : 'Originals incl. trash', summary.original_file_bytes],
		[zh ? '缩略图' : 'Thumbnails', summary.preview_bytes],
		[zh ? '会话记录' : 'Chats', summary.conversation_bytes],
		[zh ? '独立附件' : 'Independent attachments', summary.independent_attachment_bytes],
		[
			zh ? '加密设置与自动化' : 'Encrypted settings and automations',
			summary.settings_bytes + summary.automation_bytes,
		],
	] as const)
	let logical = $derived([
		[
			zh ? '标题与正文' : 'Titles and content',
			Math.max(0, summary.note_text_bytes - summary.note_transcript_bytes - summary.note_organization_bytes),
		],
		[zh ? '转录文字' : 'Transcripts', summary.note_transcript_bytes],
		[zh ? '整理检查点与预览' : 'Checkpoints and previews', summary.note_organization_bytes],
	] as const)
</script>

<div class="meter">
	<div class="instrument">
		<small class="digits">{formatDate(summary.as_of, lang, zone, true)} · {zone}</small>
		<div class="disk">
			<svg
				viewBox="-80 -80 160 160"
				role="img"
				aria-label={zh
					? `${summary.file_count} 个文件`
					: `${summary.file_count} ${summary.file_count === 1 ? 'file' : 'files'}`}
			>
				<g transform="rotate(-90)">
					<circle r="71" pathLength="120" stroke="currentColor" stroke-width="4" stroke-dasharray=".22 .78" />
					<circle r="55" stroke="var(--line)" stroke-width="19" />
					{#each rows as row (row.item.id)}
						{#if row.width > 0}
							<circle
								r="55"
								pathLength="100"
								stroke-width="19"
								stroke={row.shade}
								stroke-dasharray={row.width + ' 100'}
								stroke-dashoffset={-row.start}
							/>
						{/if}
					{/each}
					<circle r="39" stroke-width="1" stroke="currentColor" />
					<path d="M-78 0h8M70 0h8M0-78v8M0 70v8" stroke="currentColor" stroke-width="2" />
					<path d="M70 -5L64 0L70 5Z" fill="currentColor" />
				</g>
				<g fill="currentColor" text-anchor="middle">
					<text
						y="1"
						font-size={summary.file_count > 999 ? 20 : 26}
						font-family="monospace"
						font-weight="700"
					>
						{summary.file_count > 99999 ? '100k' : summary.file_count}
					</text>
					<text y="21" font-size="16">{zh ? '个文件' : summary.file_count === 1 ? 'file' : 'files'}</text>
				</g>
			</svg>
			<div>
				<strong>{summary.complete ? '' : '≥ '}{size(summary.total_bytes)}</strong>
				<div>{zh ? '个人文件与应用数据' : 'Personal files and app data'}</div>
				<p>{zh ? '回收站仍占用' : 'Trash still uses'} <b>{size(summary.trash_bytes)}</b></p>
				<button class="quick" onclick={() => choose(isolate('trash')!)}>
					{zh ? '检查回收站' : 'Inspect trash'}<ChevronRight size={14} />
				</button>
			</div>
		</div>
		{#if !summary.complete}<span class="warning">
				{zh ? '清点不完整，以上为已核实的最低用量。' : 'Scan incomplete. The total is a lower bound.'}
			</span>{/if}
	</div>
	<div class={['split', { expanded }]}>
		<button
			class="toggle"
			aria-expanded={expanded}
			aria-controls={breakdown}
			onclick={() => (expanded = !expanded)}
		>
			{zh ? '占用明细' : 'Breakdown'}<ChevronDown size={16} />
		</button>
		<div id={breakdown} class="breakdown">
			<div class="head">
				<b>{zh ? '占用明细' : 'Breakdown'}</b>
				<span>{zh ? '占已清点用量' : 'Share of measured usage'}</span>
				{#if present.length !== rows.length}
					<button aria-pressed={all} onclick={() => (all = !all)}>
						{all ? (zh ? '隐藏空类' : 'Hide empty') : zh ? '显示全部' : 'Show all'}
					</button>{/if}
			</div>
			<div class="keys">
				{#each all ? rows : present as row (row.item.id)}
					<button
						class="key"
						data-part={row.item.id}
						disabled={!row.jump}
						onclick={() => row.jump && choose(row.jump)}
					>
						<i style:background={row.shade}></i>
						<span>{row.name}</span>
						<span class="readings"><b>{size(row.item.bytes)}</b><small>{row.share}</small></span>
						{#if row.jump}<ArrowUpRight size={13} />{:else}<LockKeyhole size={12} />{/if}
					</button>
				{:else}
					<p>{zh ? '当前还没有文件。' : 'No files yet.'}</p>
				{/each}
			</div>
			<details>
				<summary>
					{zh ? '笔记文字单列' : 'Notes listed separately'} · {size(summary.note_text_bytes)} &nbsp; / &nbsp; {zh
						? '统计说明'
						: 'How totals work'}
				</summary>
				<p>
					{zh
						? '网盘原件只计一次，移入回收站后仍然占用空间。缩略图按磁盘实际长度单独计入。带锁的项目由应用管理。总量不含数据库、备份及服务器文件。'
						: 'Drive originals count once, including trash. Disk thumbnails count separately. Locked categories are managed by the app. Database, backups and server files are excluded.'}
				</p>
				<dl>
					<dt>{zh ? '已清点的原件' : 'Original files counted'}</dt>
					<dd>{summary.file_count.toLocaleString(lang)}</dd>
					{#each details as pair}<dt>{pair[0]}</dt>
						<dd>{size(pair[1])}</dd>{/each}
				</dl>
				<p>
					{summary.note_count}
					{zh
						? '篇笔记的文本按数据库中的 UTF-8 字节估算，不计入文件总量。删除文字不会立即释放等量硬盘空间。'
						: 'notes measured as UTF-8 database bytes, excluded from the total. Removing text may not immediately release disk space.'}
				</p>
				<dl>
					{#each logical as pair}<dt>{pair[0]}</dt>
						<dd>{size(pair[1])}</dd>{/each}
				</dl>
				<button class="action frame" onclick={() => nav.go('/notes')}>
					{zh ? '管理笔记' : 'Manage notes'}<ArrowUpRight size={14} />
				</button>
			</details>
		</div>
	</div>
</div>

<style>
	.meter {
		display: grid;
		grid-template-columns: minmax(310px, 0.8fr) minmax(0, 1.4fr);
		background: var(--surface);
		border: 1px solid var(--line);
		border-top: 2px solid var(--ink);
	}
	.split,
	.instrument {
		padding: 14px clamp(13px, 1.6cqw, 26px);
		min-width: 0;
	}
	.instrument {
		background-image: radial-gradient(var(--line) 0.67px, transparent 1px);
		background-size: 15px 15px;
		border-right: 1px solid var(--line);
	}
	small {
		font-size: 0.68rem;
		letter-spacing: 0.065em;
		color: var(--muted);
	}
	.disk {
		display: grid;
		align-items: center;
		gap: 12px;
		grid-template-columns: min(38%, 175px) auto;
		padding-top: 8px;
		line-height: 1.55;
		font-size: 0.86rem;
	}
	.disk svg {
		width: 100%;
		fill: none;
	}
	.disk strong {
		display: block;
		font: 800 clamp(1.45rem, 2.38cqw, 2.9rem)/1.3 var(--display);
		letter-spacing: -0.03em;
	}
	.disk p {
		margin: 8px 0 0;
	}
	.quick {
		display: inline-flex;
		align-items: center;
		padding: 6px 0;
		color: var(--blue);
		font-weight: 680;
		min-height: 36px;
	}
	.head,
	.key,
	.readings {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.toggle {
		display: none;
	}
	.head {
		flex-wrap: wrap;
	}
	.head span {
		font-size: 0.79rem;
		color: var(--muted);
	}
	.head button {
		margin-inline-start: auto;
		font-size: 0.78rem;
		color: var(--blue);
		padding-block: 5px;
	}
	.keys {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(18rem, 100%), 1fr));
		gap: 0 20px;
		margin-top: 8px;
	}
	.key {
		width: 100%;
		border-top: 1px solid var(--line);
		padding: 9px 3px;
		text-align: left;
		font-size: 0.84rem;
		min-height: 39px;
	}
	.key:disabled {
		opacity: 1;
		cursor: default;
	}
	.key:not(:disabled):hover {
		background: var(--paper);
	}
	.key i {
		width: 10px;
		height: 10px;
		display: block;
		flex: none;
	}
	.key > span:first-of-type {
		flex: 1;
	}
	.readings {
		justify-content: flex-end;
		flex-wrap: wrap;
		gap: 4px 10px;
	}
	.readings small {
		min-width: 6ch;
		font: 500 0.72rem var(--mono);
		text-align: right;
		letter-spacing: 0;
	}
	.key b,
	dd {
		font: 690 0.8rem var(--mono);
		letter-spacing: -0.025em;
	}
	.key :global(svg) {
		color: var(--muted);
	}
	details {
		font-size: 0.81rem;
		line-height: 1.65;
	}
	summary {
		color: var(--muted);
		cursor: pointer;
		padding: 9px 0 0;
	}
	dl {
		display: grid;
		grid-template-columns: 1fr auto;
		align-items: center;
		padding-left: 9px;
		border-left: 3px solid var(--line);
	}
	dd {
		text-align: right;
	}
	.warning {
		font-size: 0.81rem;
		color: var(--warn);
	}
	@container storage (max-width:680px) or (width < 42rem) {
		.meter {
			grid-template-columns: 1fr;
		}
		.instrument {
			border-right: none;
			border-bottom: 1px solid var(--line);
		}
		.disk {
			grid-template-columns: min(34%, 134px) auto;
		}
		.disk strong {
			font-size: clamp(1.38rem, 5.6cqw, 2rem);
		}
	}
	@media (pointer: coarse) {
		.head button,
		.key,
		.quick,
		summary {
			min-height: 44px;
		}
	}
	@container storage (max-width:680px) {
		.split {
			padding-block: 0;
		}
		.toggle {
			display: flex;
			align-items: center;
			justify-content: space-between;
			min-height: 44px;
			width: 100%;
			font-size: 0.9rem;
			font-weight: 680;
		}
		.toggle[aria-expanded='true'] :global(svg) {
			transform: rotate(180deg);
		}
		.split:not(.expanded) .breakdown,
		.head b {
			display: none;
		}
		.breakdown {
			padding-bottom: 12px;
		}
		.keys {
			margin-top: 0;
		}
		.head button,
		.key,
		.quick,
		summary {
			min-height: 44px;
		}
		.instrument {
			padding: 8px 10px 2px;
		}
		.disk {
			gap: 8px;
			padding-top: 1px;
			grid-template-columns: min(33%, 104px) minmax(0, 1fr);
		}
		.disk p {
			margin: 1px 0 0;
		}
	}
	@container storage (width < 23rem) {
		.key {
			display: grid;
			grid-template-columns: 10px 1fr 14px;
			gap: 4px 6px;
		}
		.readings {
			grid-column: 2/-1;
			grid-row: 2;
			justify-content: space-between;
		}
		.key :global(svg) {
			grid-column: 3;
			grid-row: 1;
		}
	}
</style>
