<script lang="ts">
	import { Plus, X, CalendarDays, Layers3, Type, Code2 } from '@lucide/svelte'
	import type { Project } from '@sdk/types.gen'
	import type { Lang } from '../board/types'
	import { steps, sourcesWithRules, bytes, type Result, type Draft } from './model'
	let {
		lang,
		projects,
		step,
		preview,
		draft = $bindable(),
		ontemplate,
		onpreview,
	}: {
		lang: Lang
		projects: Project[]
		step: (typeof steps)[number]
		preview?: Result
		draft: Draft
		ontemplate: () => void
		onpreview: () => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let pick = $state(0),
		search = $state(''),
		limit = $state(30)
	let claimed = $derived(new Set(draft.projects.map((r) => r.id)))
	let catalogue = $derived(new Map(projects.map((p) => [p.id, p.title])))
	let available = $derived(projects.filter((p) => p.id && p.id > 0 && !p.is_archived && !claimed.has(p.id)))
	let days = $derived(
		zh ? ['日', '一', '二', '三', '四', '五', '六'] : ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'],
	)
	let overrides = $derived(new Map(draft.tasks.map((t) => [t.id, t])))
	let all = $derived(sourcesWithRules(preview?.sources ?? [], draft))
	let matches = $derived.by(() => {
		const q = search.toLocaleLowerCase().trim()
		return q
			? all.filter((t) =>
					[t.title, t.id, catalogue.get(t.project_id), overrides.get(t.id)?.alias].some((x) =>
						String(x ?? '')
							.toLocaleLowerCase()
							.includes(q),
					),
				)
			: all
	})
	let text = $state<HTMLTextAreaElement>()
	const tokens = ['{{schedule}}', '{{availability}}', '{{projects}}']
	function add() {
		if (!available.some((p) => p.id === pick) || claimed.size >= 20) return
		draft.projects.push({ id: pick, mode: 'busy', alias: '' })
		pick = 0
	}
	function change(id: number, patch: { alias?: string; hidden?: boolean }) {
		const row = overrides.get(id) ?? { id, alias: '', hidden: false }
		const item = { ...row, ...patch }
		if (!item.hidden && !item.alias) {
			draft.tasks = draft.tasks.filter((t) => t.id !== id)
			return
		}
		if (overrides.has(id)) Object.assign(row, item)
		else if (draft.tasks.length < 500) draft.tasks.push(item)
	}
	function insert(token: string) {
		if (!text) return
		text.setRangeText(token, text.selectionStart, text.selectionEnd, 'end')
		draft.content = text.value
		text.focus()
	}
</script>

{#if step === 'profile'}
	<h2><CalendarDays size={19} />{zh ? '主页与联系时间' : 'Profile and contact hours'}</h2>
	<label>
		{zh ? '页面网址' : 'Page address'}
		<span class="url">
			<span>/p/</span><input
				aria-label={zh ? '页面网址' : 'Page address'}
				type="text"
				bind:value={draft.slug}
				maxlength="48"
				autocomplete="off"
				placeholder="my-page"
				autocapitalize="off"
				spellcheck="false"
			/>
		</span>
	</label>
	<label>
		{zh ? '页面标题' : 'Page title'}<input
			bind:value={draft.title}
			placeholder={zh ? '我的日程' : 'My schedule'}
			maxlength="100"
		/>
	</label>
	<label>
		{zh ? '自我介绍' : 'Introduction'}<textarea rows="3" bind:value={draft.intro} maxlength="500"></textarea>
	</label>
	<label>
		{zh ? '展示天数' : 'Days to show'}<input
			type="number"
			bind:value={draft.days}
			min="1"
			max="31"
			step="1"
		/>
	</label>
	<div class="pair">
		<label>
			{zh ? '开始时间' : 'From'}<select bind:value={draft.start_hour}>
				{#each Array(24) as _, h}<option value={h}>{String(h).padStart(2, '0')}:00</option>{/each}
			</select>
		</label>
		<label>
			{zh ? '结束时间' : 'Until'}<select bind:value={draft.end_hour}>
				{#each Array(24) as _, h}<option value={h + 1}>{String(h + 1).padStart(2, '0')}:00</option>{/each}
			</select>
		</label>
	</div>
	<div class="week" role="group" aria-label={zh ? '可联系日' : 'Contact days'}>
		{#each [1, 2, 3, 4, 5, 6, 0] as day}
			<label class="day">
				<input
					type="checkbox"
					bind:group={draft.weekdays}
					value={day}
					aria-label={(zh ? '周' : '') + days[day]}
				/><span>{days[day]}</span>
			</label>
		{/each}
	</div>
	<p aria-live="polite">
		{#if draft.weekdays.length === 0}
			{zh
				? '未选择可联系日，公开页不会显示空闲时段。已选项目仍按各自的公开规则展示。'
				: 'No contact days selected. Free times stay hidden. Your project visibility rules still apply.'}
		{:else}
			{zh
				? '按北京时间（UTC+8）计算。忙碌时段会占用可联系时间，单个截止点不占用时段。'
				: 'Shanghai time (UTC+8). Busy intervals reduce availability. A single deadline does not block a time slot.'}
		{/if}
	</p>
{:else if step === 'projects'}
	<h2>
		<Layers3 size={19} />{zh ? '公开哪些项目' : 'Projects to share'}<span class="digits">
			{draft.projects.length}/20
		</span>
	</h2>
	<p>
		{zh
			? '未添加的项目默认保密。项目原名始终隐藏，别名留空会显示“私人项目”。'
			: 'Unlisted projects stay private. Original project names always stay hidden. A blank alias shows “Private project”.'}
	</p>
	<div class="bar">
		<select aria-label={zh ? '选择项目' : 'Select project'} bind:value={pick}>
			<option value={0}>{zh ? '选择项目' : 'Select project'}</option>
			{#each available as project}<option value={project.id}>{project.title}</option>{/each}
		</select>
		<button class="action solid" onclick={add} disabled={!pick || claimed.size >= 20}>
			<Plus size={16} />{zh ? '添加' : 'Add'}
		</button>
	</div>
	{#each draft.projects as row (row.id)}
		<section>
			<div class="caption">
				<strong>{catalogue.get(row.id) ?? '#' + row.id}</strong>
				<button
					class="icon-key"
					aria-label={zh ? '移除项目规则' : 'Remove rule'}
					onclick={() => (draft.projects = draft.projects.filter((r) => r.id !== row.id))}
				>
					<X size={17} />
				</button>
			</div>
			<label>
				{zh ? '公开别名' : 'Project alias'}<input
					bind:value={row.alias}
					placeholder={zh ? '私人项目' : 'Private project'}
					maxlength="100"
				/>
			</label>
			<label>
				{zh ? '可见范围' : 'Visibility'}
				<select bind:value={row.mode}>
					<option value="busy">{zh ? '仅显示忙闲' : 'Busy times only'}</option>
					<option value="titles">{zh ? '公开任务标题' : 'Show task titles'}</option>
					<option value="hidden">{zh ? '完全隐藏，不计入忙闲' : 'Hide and exclude from availability'}</option>
				</select>
			</label>
			{#if row.mode === 'titles'}<p class="warn">
					{zh
						? '未单独改名或隐藏的任务会公开原始标题，以后新增的任务也会公开。'
						: 'Task titles, including new ones, will be public unless hidden or renamed.'}
				</p>{/if}
		</section>
	{/each}
{:else if step === 'tasks'}
	<h2>
		<Type size={19} />{zh ? '单独调整任务' : 'Task exceptions'}<span class="digits">
			{draft.tasks.length}/500
		</span>
	</h2>
	<p>
		{zh
			? '原始标题只有你能看到。即使项目仅展示忙闲，填写任务别名后也会公开该别名。隐藏任务将同时排除它占用的时间。'
			: 'Originals here are private. Task aliases override busy-only names. Hidden tasks also stop blocking public contact hours.'}
	</p>
	{#if !preview}
		<p>{zh ? '预览一次即可读取当前日程范围内的任务。' : 'Preview to load tasks for this period.'}</p>
		<button class="action solid" onclick={onpreview}>{zh ? '生成预览' : 'Generate preview'}</button>
	{/if}
	{#if all.length}
		<label>
			{zh ? '筛选任务' : 'Filter tasks'}<input
				type="search"
				bind:value={search}
				oninput={() => (limit = 30)}
			/>
		</label>
		<p>{matches.length} {zh ? '项' : 'results'}</p>
		{#each matches.slice(0, limit) as task (task.id)}
			{const override = $derived(overrides.get(task.id))}
			<section role="group" aria-label={task.title || '#' + task.id}>
				<strong>{task.title || '#' + task.id}</strong>
				<small>
					{task.project_id
						? catalogue.get(task.project_id)
						: zh
							? '保存的规则 · 不在本次预览中'
							: 'Saved rule · outside preview'}
				</small>
				<label>
					{zh ? '任务别名' : 'Task alias'}<input
						maxlength="200"
						value={override?.alias ?? ''}
						placeholder={zh ? '留空遵循项目规则' : 'Use project rule when blank'}
						disabled={!override && draft.tasks.length >= 500}
						oninput={(e) => change(task.id, { alias: e.currentTarget.value })}
					/>
				</label>
				<label class="check">
					<input
						type="checkbox"
						checked={override?.hidden ?? false}
						disabled={!override && draft.tasks.length >= 500}
						onchange={(e) => change(task.id, { hidden: e.currentTarget.checked })}
					/>{zh ? '完全隐藏' : 'Hide completely'}
				</label>
				{#if override}<button
						class="action"
						onclick={() => (draft.tasks = draft.tasks.filter((t) => t.id !== task.id))}
					>
						{zh ? '恢复项目规则' : 'Reset to project rule'}
					</button>{/if}
			</section>
		{/each}
		{#if matches.length > limit}<button class="action" onclick={() => (limit += 30)}>
				{zh ? '查看更多' : 'Show more'}
			</button>{/if}
	{:else if preview}<p>{zh ? '当前预览没有可调整的任务。' : 'No tasks in the current preview.'}</p>{/if}
{:else}
	<h2><Code2 size={19} />{zh ? '自定义正文' : 'Custom body'}</h2>
	<label class="check">
		<input type="checkbox" bind:checked={draft.custom_layout} />{zh
			? '隐藏默认日程，仅展示自定义正文'
			: 'Use custom body only'}
	</label>
	<p class="warn">
		{zh
			? '隐藏默认日程只影响排版。JSON 仍会提供所有允许公开的数据。你写入正文的内容会原样公开。'
			: 'Hiding the default schedule changes only the layout. JSON still contains permitted data, including your original custom source.'}
	</p>
	<div class="bar">
		<select aria-label={zh ? '正文格式' : 'Format'} bind:value={draft.format}>
			<option value="markdown">Markdown</option><option value="html">HTML + CSS</option>
		</select>
		<button class="action" onclick={ontemplate}>{zh ? '插入模板' : 'Template'}</button>
	</div>
	<div class="tokens">
		{#each tokens as token}<button class="action" onclick={() => insert(token)}>{token}</button>{/each}
	</div>
	<label>
		{zh ? '正文' : 'Page body'}<textarea
			class="source"
			bind:this={text}
			bind:value={draft.content}
			rows="12"
			spellcheck="false"></textarea>
	</label>
	<small>{bytes(draft.content).toLocaleString(lang)} / 80,000 B</small>
	<p>
		{zh
			? '点击占位符插入日程、空闲时段或项目别名。支持静态 HTML、CSS 与嵌入图片。脚本和表单会被移除。外链图片需访客允许，仅限支持跨域的 HTTPS 图片。'
			: 'Insert events, availability or project aliases with the tokens. Static HTML, CSS and embedded images are supported. Scripts and forms are removed. HTTPS images require viewer consent and CORS.'}
	</p>
{/if}

<style>
	h2,
	.bar,
	.caption,
	.tokens,
	.check {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	h2 {
		margin: 0 0 16px;
		font: 760 1.07rem/1.35 var(--display);
	}
	h2 span {
		margin-left: auto;
		font-size: 0.73rem;
		color: var(--muted);
	}
	label {
		display: grid;
		gap: 6px;
		margin-block: 12px;
		font-size: 0.84rem;
		font-weight: 650;
	}
	input,
	textarea,
	select {
		width: 100%;
		max-width: 100%;
		min-height: 40px;
		padding: 8px 10px;
		border: 1px solid var(--line);
		border-radius: 0;
		background: var(--surface);
		font-size: 0.92rem;
		font-weight: 450;
	}
	textarea {
		resize: vertical;
		line-height: 1.55;
	}
	input[type='checkbox'] {
		width: 17px;
		height: 17px;
		min-height: 0;
		accent-color: var(--ink);
		flex: none;
	}
	.url {
		display: flex;
		align-items: center;
		background: var(--paper);
	}
	.url span {
		padding: 9px;
		font: 500 0.84rem var(--mono);
	}
	.pair {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 10px;
	}
	.pair label {
		margin-top: 0;
	}
	.week {
		display: grid;
		grid-template-columns: repeat(7, minmax(0, 1fr));
		gap: 4px;
	}
	.day {
		margin: 0;
		position: relative;
		cursor: pointer;
	}
	.day span {
		display: grid;
		place-items: center;
		min-height: 42px;
		border: 1px solid var(--line);
	}
	.day input {
		position: absolute;
		opacity: 0;
	}
	.day input:checked + span {
		background: var(--ink);
		color: var(--surface);
		border-bottom: 4px solid var(--accent);
	}
	.day input:focus-visible + span {
		outline: 2px solid var(--blue);
		outline-offset: 1px;
	}
	p,
	small {
		font-size: 0.83rem;
		color: var(--muted);
		line-height: 1.65;
		margin-block: 8px;
	}
	.warn {
		color: var(--warn);
	}
	.bar {
		margin-block: 14px;
	}
	.bar button {
		flex: none;
	}
	section {
		border-top: 2px solid var(--ink);
		padding-block: 10px 6px;
	}
	.caption {
		justify-content: space-between;
	}
	strong,
	small {
		display: block;
		overflow-wrap: anywhere;
	}
	.tokens {
		gap: 4px;
		flex-wrap: wrap;
	}
	.tokens button {
		padding: 5px 7px;
		font: 500 0.71rem var(--mono);
		color: var(--blue);
		background: var(--paper);
	}
	.source {
		font-family: var(--mono), var(--font);
		font-size: 0.82rem;
	}
	@media (pointer: coarse) {
		input,
		textarea,
		select,
		.source {
			font-size: 1rem;
			min-height: 44px;
		}
	}
</style>
