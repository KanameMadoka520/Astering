<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onDestroy, tick } from 'svelte'
	import { ArrowRight, FileSpreadsheet, RefreshCw } from '@lucide/svelte'
	import type { DetectionResult, PreviewResult } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import { size } from '../drive/model'
	import { draft, config, fields, formats, type CsvDraft } from './model'
	import { inspect, preview, type Start } from './service'
	let {
		session,
		zh,
		begin,
		lock,
		changed,
	}: {
		session: Session
		zh: boolean
		begin: (action: Start, count: number) => void
		lock: (value: boolean) => void
		changed: (value: boolean) => void
	} = $props()
	let setup = $state<HTMLElement>(),
		review = $state<HTMLElement>(),
		selection = $state<HTMLElement>()
	function jump(target?: HTMLElement) {
		target?.focus({ preventScroll: true })
		target?.scrollIntoView({ block: 'start' })
	}
	let file = $state.raw<File>(),
		detected = $state.raw<DetectionResult>(),
		plan = $state<CsvDraft>()
	let previewed = $state.raw<{ key: string; data: PreviewResult }>()
	let busy = $state<'detect' | 'preview'>(),
		problem = $state('')
	let controller = $state.raw<AbortController>(),
		node = $state<HTMLInputElement>()
	let search = $state(''),
		page = $state(1),
		example = $state(0)
	let text = $derived(plan ? config(plan) : '')
	let sample = $derived(previewed && text && text === previewed.key ? previewed.data : undefined)
	let mapping = $derived(plan?.mapping ?? [])
	let shown = $derived.by(() => {
		const term = search.trim().toLowerCase()
		if (!term) return mapping
		return mapping.filter((item) => item.column_name.toLowerCase().includes(term))
	})
	const limit = 24
	let rows = $derived(shown.slice((page - 1) * limit, page * limit))
	let skipped = $derived(mapping.filter((row) => row.attribute === 'ignore').length)
	let unknownDate = $derived(plan && !formats.some(([value]) => value === plan?.date_format))
	let first = $derived(detected?.preview_rows?.[example])
	let count = $derived(sample?.total_rows ?? 0)
	onDestroy(() => controller?.abort())
	function reset() {
		if (node) node.value = ''
		file = detected = previewed = plan = undefined
		page = 1
		example = 0
		search = problem = ''
		changed(false)
	}
	async function run(next: File, action: 'detect' | 'preview') {
		if (busy || !next.size || (action === 'preview' && !text)) return
		const key = text
		const c = new AbortController()
		controller = c
		problem = ''
		busy = action
		lock(true)
		try {
			if (action === 'detect') {
				const found = await inspect(session, next, c.signal)
				if (c.signal.aborted) return
				detected = found
				plan = draft(found)
				page = 1
				example = 0
			} else {
				const data = await preview(session, next, key, c.signal)
				if (!c.signal.aborted) previewed = { key, data }
			}
		} catch {
			if (!c.signal.aborted)
				problem =
					action === 'detect'
						? zh
							? '无法读取文件。请检查文件大小、编码和 CSV 表头。'
							: 'Could not read the file. Check its size, encoding and header.'
						: zh
							? '预览失败。请检查列对应关系、分隔符和日期格式。'
							: 'Preview failed. Check column mapping, delimiter and dates.'
		} finally {
			busy = controller = undefined
			lock(false)
		}
	}
	async function refresh() {
		if (!file || busy) return
		await run(file, 'preview')
		await tick()
		jump(problem ? selection : review)
	}
	async function choose(next?: File) {
		if (!next || busy) return
		reset()
		if (!next.size) {
			problem = zh ? '所选文件为空。' : 'The selected file is empty.'
			return
		}
		file = next
		changed(true)
		await run(next, 'detect')
		if (!detected) return
		await tick()
		jump(setup)
		if (text) await run(next, 'preview')
	}
	function exampleText(i: number) {
		const value = first?.[i] ?? ''
		return value.length > 160 ? value.slice(0, 160) + '…' : value || '—'
	}
</script>

<section class="csv" bind:this={selection} tabindex="-1">
	<div class="group spread">
		<h2 class="group"><FileSpreadsheet size={19} />{localize('migrate.csv.selectFile', zh ? '选择 CSV 文件' : 'Select CSV file')}</h2>
		<input
			type="file"
			accept=".csv,text/csv,text/plain"
			hidden
			bind:this={node}
			onchange={(e) => void choose(e.currentTarget.files?.[0])}
		/>
		<button class="action frame" disabled={!!busy} onclick={() => node?.click()}>
			{file ? (zh ? '更换文件' : 'Choose another file') : zh ? '选择文件' : 'Select file'}
		</button>
	</div>
	<p class="hint">
		{zh
			? '选好后会上传到本站进行识别和预览，确认前不会创建任务。第一行请保留列名。'
			: 'Selection uploads the file here for detection and preview. No task is created before confirmation. Keep column names in the first row.'}
	</p>
	{#if file}
		<div class="group spread">
			<strong>{file.name} · {size(file.size)}</strong>
			<button class="action frame" disabled={!!busy} onclick={reset}>
				{zh ? '移除文件' : 'Remove file'}
			</button>
		</div>
	{/if}
	{#if busy}
		<div class="group spread">
			<p role="status">
				{busy === 'detect'
					? zh
						? '正在上传并识别表头…'
						: 'Uploading and reading column names…'
					: zh
						? '正在上传并生成预览…'
						: 'Uploading and generating a preview…'}
			</p>
			<button class="action frame" onclick={() => controller?.abort()}>{localize('misc.cancel', zh ? '取消' : 'Cancel')}</button>
		</div>
		<progress aria-label={zh ? '准备导入' : 'Prepare import'}></progress>
	{:else if file && !plan}<button class="action frame" onclick={() => file && run(file, 'detect')}>
			{zh ? '重新识别' : 'Retry detection'}
		</button>{/if}
	{#if problem}<p class="issue" role="alert">{problem}</p>{/if}
</section>
{#if plan && detected && file}
	<section class="csv" bind:this={setup} tabindex="-1">
		<div class="group spread">
			<h2>{zh ? '核对列与任务字段' : 'Match columns to task fields'}</h2>
			<span class="digits">{mapping.length - skipped} / {mapping.length} · {zh ? '已使用' : 'mapped'}</span>
		</div>
		{#if sample}
			<div class="group">
				<button class="action frame" disabled={!!busy} onclick={() => jump(review)}>
					{zh ? '查看任务预览' : 'View task preview'} · {count}<ArrowRight size={16} />
				</button>
			</div>
		{:else if previewed && !sample && text}
			<div>
				<button class="action frame" disabled={!!busy} onclick={refresh}>
					{zh ? '按新设置预览' : 'Preview changes'}
				</button>
			</div>
		{/if}
		<div class="cfg">
			<label class="field">
				{localize('migrate.csv.delimiter', zh ? '分隔符' : 'Delimiter')}
				<select bind:value={plan.delimiter} disabled={!!busy}>
					<option value=",">{zh ? '逗号' : 'Comma'} ,</option>
					<option value=";">{zh ? '分号' : 'Semicolon'} ;</option>
					<option value={'\t'}>Tab</option>
					<option value="|">{zh ? '竖线' : 'Pipe'} |</option>
				</select>
			</label>
			<label class="field">
				{zh ? '引号' : 'Quote'}
				<select bind:value={plan.quote_char} disabled={!!busy}>
					<option value={'"'}>{zh ? '双引号' : 'Double quote'} "</option><option value={"'"}>
						{zh ? '单引号' : 'Single quote'} '
					</option>
				</select>
			</label>
			<label class="field">
				{zh ? '日期格式示例' : 'Date format example'}
				<select bind:value={plan.date_format} disabled={!!busy}>
					{#if unknownDate}<option value={plan.date_format}>{plan.date_format}</option>{/if}
					{#each formats as [pattern, label]}<option value={pattern}>{label}</option>{/each}
				</select>
			</label>
			<label class="field">
				{zh ? '跳过开头的数据行' : 'Skip initial data rows'}<input
					type="number"
					bind:value={plan.skip_rows}
					step="1"
					min="0"
					disabled={!!busy}
				/>
			</label>
		</div>
		{#if mapping.length > 8 || (detected.preview_rows?.length ?? 0) > 1}
			<div class="cfg">
				{#if mapping.length > 8}<label class="field">
						{zh ? '查找列' : 'Find column'}<input
							type="search"
							bind:value={search}
							oninput={() => (page = 1)}
						/>
					</label>{/if}
				{#if (detected.preview_rows?.length ?? 0) > 1}
					<label class="field">
						{zh ? '显示样本' : 'Sample row'}
						<select bind:value={example}>
							{#each detected.preview_rows ?? [] as _, i}<option value={i}>#{i + 1}</option>{/each}
						</select>
					</label>{/if}
			</div>{/if}
		<div class="columns">
			{#each rows as row (row.column_index)}
				<label>
					<strong><b class="digits">{row.column_index + 1}</b> {row.column_name || '—'}</strong>
					<span>{exampleText(row.column_index)}</span>
					<select
						aria-label={'#' + (row.column_index + 1) + ' ' + row.column_name}
						bind:value={row.attribute}
						disabled={!!busy}
					>
						{#each Object.entries(fields) as [key, names]}<option value={key}>
								{names[zh ? 0 : 1]}
							</option>{/each}
					</select>
				</label>
			{:else}<p>{zh ? '未找到匹配列。' : 'No columns match.'}</p>{/each}
		</div>
		{#if shown.length > limit}
			<div class="group spread">
				<button class="action frame" disabled={page <= 1} onclick={() => page--}>
					{localize('misc.previous', zh ? '上一页' : 'Previous')}
				</button><span>{page} / {Math.ceil(shown.length / limit)}</span>
				<button class="action frame" disabled={page * limit >= shown.length} onclick={() => page++}>
					{localize('misc.next', zh ? '下一页' : 'Next')}
				</button>
			</div>
		{/if}
		{#if !text}<p class="notice">
				{zh
					? '至少选择一列作为标题，并检查跳过行数。'
					: 'Map at least one title column and check skipped rows.'}
			</p>
		{:else if previewed && !sample}<p class="notice">
				{zh ? '设置已改变。请重新预览后再导入。' : 'Settings changed. Refresh the preview before importing.'}
			</p>{/if}
		<button class="action frame" disabled={!text || !!busy} onclick={refresh}>
			<RefreshCw size={16} />{zh ? '重新预览' : 'Refresh preview'}
		</button>
	</section>
	{#if sample}
		<section class="csv" bind:this={review} tabindex="-1">
			<div class="group spread">
				<h2>{zh ? '任务预览' : 'Task preview'} · {sample.tasks?.length ?? 0} / {count}</h2>
				<button
					class="action solid"
					disabled={!!busy || !count || !sample.tasks?.length}
					onclick={() => file && begin({ kind: 'csv', config: text, file }, count)}
				>
					{zh ? '核对导入' : 'Review import'}<ArrowRight size={16} />
				</button>
			</div>
			<p class="hint">
				{zh
					? '按当前设置解析的前几行。请重点检查日期、目标项目和标题。'
					: 'Sample rows with current settings. Check the dates, project and task titles.'}
			</p>
			<div>
				<button class="action frame" onclick={() => jump(setup)}>
					{zh ? '返回列设置' : 'Back to columns'}
				</button>
			</div>
			{#each sample.tasks ?? [] as task}
				<article>
					<div>
						<strong>{task.title || (zh ? '无标题' : 'Untitled')}</strong>
						{#if task.description}<p class="hint">{task.description}</p>{/if}
						<div class="group">
							{#if task.project}<span class="chip">{task.project}</span>{/if}
							{#if task.done}<span class="chip">{zh ? '已完成' : 'Done'}</span>{/if}
							{#if task.priority}<span class="chip">{localize('task.attributes.priority', zh ? '优先级' : 'Priority')} {task.priority}</span>{/if}
							{#each task.labels ?? [] as label}<span class="chip">{label}</span>{/each}
						</div>
					</div>
					<div>
						{#if task.start_date}<p class="hint">{zh ? '开始' : 'Start'} · {task.start_date}</p>{/if}
						{#if task.end_date}<p class="hint">{zh ? '结束' : 'End'} · {task.end_date}</p>{/if}
						{#if task.due_date}<p class="hint">{zh ? '截止' : 'Due'} · {task.due_date}</p>{/if}
					</div>
				</article>
			{:else}<p>
					{zh
						? '没有可导入的行。请检查所选文件和跳过行数。'
						: 'No rows to import. Check the file and skipped rows.'}
				</p>{/each}
		</section>
	{/if}
{/if}

<style>
	.csv {
		scroll-margin-block-start: 12px;
	}
	.csv:focus:not(:focus-visible) {
		outline: none;
	}
	.cfg select {
		max-width: 100%;
	}

	.cfg {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(150px, 100%), 1fr));
		gap: 10px;
	}
	.columns label {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(0, 1.35fr) minmax(130px, 0.7fr);
		gap: 10px;
		align-items: center;
		padding: 7px 0;
		border-top: 1px solid var(--line);
		font-size: 0.875rem;
		overflow-wrap: anywhere;
	}
	.columns span {
		font-size: 0.81rem;
		color: var(--muted);
	}
	.columns .digits {
		min-width: 2ch;
		display: inline-block;
	}
	select {
		min-width: 0;
	}
	article .group {
		margin-top: 7px;
	}
	@media (max-width: 550px) {
		.columns label {
			grid-template-columns: minmax(0, 1fr) minmax(105px, 0.73fr);
			gap: 3px 8px;
			padding: 10px 0;
		}
		.columns select {
			grid-column: 2;
			grid-row: 1/3;
		}
		.columns span {
			grid-row: 2;
		}
		article > div {
			min-width: 0;
		}
	}
</style>
