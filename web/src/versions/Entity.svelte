<script lang="ts">
	import { cameraHint } from '../core/cameraPhoto'
	import { createQuery } from '@tanstack/svelte-query'
	import { entity } from './service'
	import { knownField, formatValue, fieldName } from './labels'
	import type { Context, Entity } from './model'
	import { positive } from '../drive/model'
	import { zoneFor } from '../history/dates'
	import Content from './Content.svelte'
	import Issue from '../shell/Issue.svelte'
	import Attachment from './Attachment.svelte'
	let {
		path,
		session,
		lang,
		changes,
	}: Pick<Context, 'session' | 'lang'> & { path: Entity; changes?: string[] | null } = $props()
	let zh = $derived(lang === 'zh-CN'),
		zone = $derived(zoneFor(session.user.settings?.timezone))
	const result = createQuery(() => entity(session, path))
	let current = $derived(result.data?.current_content)
	let saved = $derived(result.data?.content)
	let all = $state(false)
	let filterable = $derived(!!current && !!saved && !!changes?.length)
	let allowed = $derived(
		[...new Set([...Object.keys(current ?? {}), ...Object.keys(saved ?? {})])].filter(knownField),
	)
	const prose = (key: string) => ['content', 'body', 'description'].includes(key)
	let visibleFields = $derived(!all && filterable ? allowed.filter((k) => changes?.includes(k)) : allowed)
	let keys = $derived([...visibleFields.filter((key) => !prose(key)), ...visibleFields.filter(prose)])
	let sides = $derived([
		{ label: zh ? '当前内容' : 'Current', item: current, saved: false },
		{ label: zh ? '保存的内容' : 'Snapshot', item: saved, saved: true },
	])
</script>

{#snippet value(key: string, field: unknown, fromSnapshot: boolean)}
	{#if prose(key) && typeof field === 'string' && field}
		<Content {session} scope={path} html={field} saved={fromSnapshot} {zh} />
	{:else}{formatValue(field, key, path.kind, lang, zone)}{/if}
{/snippet}

{#if result.isError}<Issue {lang} error={result.error} retry={() => result.refetch()} />
{:else if result.isPending}<p role="status">{zh ? '正在比较内容…' : 'Comparing content…'}</p>
{:else}
	<div class="comparison">
		{#if filterable}
			<button class="action frame" aria-pressed={all} onclick={() => (all = !all)}>
				{all ? (zh ? '仅显示差异' : 'Only changes') : zh ? '查看全部字段' : 'All fields'}
			</button>
			{#if changes?.some((k) => !knownField(k))}<p class="hint">
					{zh
						? '有些变化属于内部设置，未显示在字段列表中。'
						: 'Some changed internal settings are not shown.'}
				</p>{/if}
		{/if}
		{#if current && saved}
			<dl class="pairs">
				{#each keys as key (key)}
					<div class="pair">
						<dt>{fieldName(key, path.kind, zh)}</dt>
						{#each sides as side}
							<dd>
								<span class="side-label">{side.label}</span>
								{@render value(key, side.item?.[key], side.saved)}
							</dd>
						{/each}
					</div>
				{/each}
			</dl>
		{:else}
			<div class="sides">
				{#each sides as side}
					<section>
						<h4>{side.label}</h4>
						{#if side.item}
							<dl>
								{#each keys as key (key)}
									<dt>{fieldName(key, path.kind, zh)}</dt>
									<dd>{@render value(key, side.item[key], side.saved)}</dd>
								{/each}
							</dl>
						{:else}<p class="hint">{zh ? '此处不存在该内容。' : 'This item is absent.'}</p>{/if}
					</section>
				{/each}
			</div>
		{/if}
		{#if path.kind === 'attachment' && positive(saved?.file_id)}
			{const filename = $derived(String(saved.name || saved.file_name || '#' + saved.file_id))}
			<Attachment
				{session}
				scope={path}
				id={saved.file_id}
				name={filename}
				image={String(saved.mime).startsWith('image/') || cameraHint(String(saved.mime ?? ''), filename)}
				{zh}
			/>
		{/if}
	</div>
{/if}

<style>
	.comparison {
		padding: 10px 0;
		overflow-wrap: anywhere;
		container: comparison / inline-size;
	}
	.pairs {
		margin-block: 10px;
	}
	.pair {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		align-items: start;
		gap: 4px 10px;
		padding-block: 8px;
		border-block-start: 1px solid var(--line);
	}
	.pair dt {
		grid-column: 1/-1;
		margin: 0;
		font-weight: 650;
	}
	.pair dd {
		min-width: 0;
		padding: 8px 12px;
		background: var(--paper);
	}
	.side-label {
		display: block;
		margin-block-end: 4px;
		color: var(--muted);
		font-size: 0.77rem;
	}
	.sides {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(240px, 100%), 1fr));
		gap: 10px;
		margin-block: 10px;
	}
	section {
		min-width: 0;
		background: var(--paper);
		padding: 12px;
	}
	section + section {
		box-shadow: inset 0 2px var(--blue);
	}
	h4 {
		margin: 0 0 8px;
	}
	dl {
		margin: 0;
	}
	dt {
		font-size: 0.77rem;
		color: var(--muted);
		margin: 8px 0 1px;
	}
	dd {
		margin: 0;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		line-height: 1.55;
	}
	@container comparison (max-width: 31rem) {
		.pair {
			grid-template-columns: minmax(0, 1fr);
		}
	}
</style>
