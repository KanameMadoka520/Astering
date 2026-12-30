<script lang="ts">
	import { reserveLauncher } from '../conversations/launcher'
	import { tracking } from '../time/gate'
	import { onMount, untrack } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { Save, Undo2, Plus, X, ExternalLink, RefreshCw } from '@lucide/svelte'
	import type { UserGeneralSettings } from '@sdk/types.gen'
	import { Failure } from '../core/session'
	import {
		type Context,
		normalize,
		draftChanges,
		reconcileSettings,
		resources,
		validate,
		themes,
		views,
		relations,
		formats,
	} from './model'
	import { accountTheme } from './preferred'
	import CloudSync from './CloudSync.svelte'
	import { isLocale, labelLanguage, languages, locales } from '../i18n/locales'
	import { localize, messages } from '../i18n/messages.svelte'
	import { zones, writeSettings, readSettings, message } from './service'
	let {
		session,
		lang,
		nav,
		projects,
		language,
		theme,
		appearance,
		initial,
	}: Context & { initial: UserGeneralSettings } = $props()
	let zh = $derived(lang === 'zh-CN')
	const skyHelp = $props.id()
	const tracker = tracking()
	const regional = createQuery(() => zones(session))
	let base = $state.raw(untrack(() => normalize(initial, messages.choice, theme)))
	let draft = $state(untrack(() => normalize(initial, messages.choice, theme)))
	let f = $derived(draft.frontend_settings)
	let patch = $derived(draftChanges(base, draft))
	let dirty = $derived(Object.keys(patch).length > 0)
	let problem = $derived(validate(draft, zh))
	let writable = $derived(
		projects.filter((p) => p.id && p.id > 0 && !p.is_archived && (p.max_permission ?? 0) >= 1),
	)
	let filters = $derived(projects.filter((p) => p.id && p.id < 0))
	let links = $derived(resources(initial.extra_settings_links, location.origin))
	let busy = $state(false),
		issue = $state(''),
		saved = $state(false),
		receipt = $state<'saved' | 'uncertain'>()
	let needsRefresh = $derived(!!receipt)
	let seen = untrack(() => initial)
	$effect(() => {
		if (initial === seen || busy || needsRefresh) return
		seen = initial
		untrack(() => {
			const fresh = normalize(seen, messages.choice, accountTheme({ settings: seen }, theme))
			if (!Object.keys(draftChanges(base, fresh)).length) return
			const update = reconcileSettings(base, $state.snapshot(draft), fresh, true)
			base = fresh
			draft = structuredClone(update.form)
			saved = false
			if (update.conflict) issue = localize('preferenceSync.editConflict', zh
				? '另一台设备也改了同一项，已保留你在这里的编辑。请核对后保存，或重置为云端版本。'
				: 'Another device changed the same setting. Review your edits before saving or reset to the synced version.')
		})
	})
	let labels = $derived([
		zh ? '首个视图' : 'First view',
		localize('project.list.title', zh ? '列表' : 'List'),
		localize('project.gantt.title', zh ? '甘特图' : 'Gantt'),
		localize('project.table.title', zh ? '表格' : 'Table'),
		localize('project.kanban.title', zh ? '看板' : 'Board'),
	])
	const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
	let weekdays = $derived(days.map((day, i) =>
		localize('user.settings.general.weekStart' + day, zh ? '周' + '日一二三四五六'[i] : day)
	))
	let kinds = $derived(
		zh
			? ['子任务', '上级任务', '相关', '重复', '阻塞', '被阻塞', '先于', '后于', '复制自', '复制到']
			: [
					'Subtask',
					'Parent',
					'Related',
					'Duplicate',
					'Blocking',
					'Blocked',
					'Precedes',
					'Follows',
					'Copied from',
					'Copied to',
				],
	)
	let dates = $derived(
		zh
			? [
					'相对时间',
					'月-日-年',
					'日-月-年',
					'年-月-日',
					'月/日/年',
					'日/月/年',
					'年/月/日',
					'日 月 年',
					'星期 日 月 年',
				]
			: [
					'Relative',
					'MM-DD-YYYY',
					'DD-MM-YYYY',
					'YYYY-MM-DD',
					'MM/DD/YYYY',
					'DD/MM/YYYY',
					'YYYY/MM/DD',
					'Day month year',
					'Weekday day month year',
				],
	)
	let accents = $derived([
		localize('user.settings.appearance.colorScheme.system', zh ? '跟随系统' : 'System'),
		localize('user.settings.appearance.colorScheme.light', zh ? '月之亮面' : 'Light Side of the Moon'),
		localize('user.settings.appearance.colorScheme.dark', zh ? '月之暗面' : 'Dark Side of the Moon'),
		localize('user.settings.appearance.colorScheme.starlight', zh ? '星辰' : 'Starlight'),
	])
	const life = new AbortController()
	onMount(() => {
		const off = nav.guard(
			(physical) =>
				!busy &&
				(receipt === 'saved' ||
					!dirty ||
					(!physical &&
						window.confirm(zh ? '放弃尚未保存的个人设置？' : 'Discard unsaved personal settings?'))),
		)
		return () => {
			off()
			life.abort()
		}
	})
	function reset() {
		draft = structuredClone(base)
		issue = ''
		saved = false
	}
	async function save() {
		if (busy || (!needsRefresh && (!dirty || problem))) return
		const checking = needsRefresh
		busy = true
		saved = false
		issue = ''
		try {
			if (!needsRefresh) {
				await writeSettings(session, $state.snapshot(patch), life.signal)
				receipt = 'saved'
			}
			const result = await readSettings(session, base.timezone !== draft.timezone, life.signal)
			if (life.signal.aborted) return
			const color = accountTheme(session.user, theme)
			if (base.language !== result.language && isLocale(result.language)) language(result.language)
			if (color !== theme) appearance(color)
			const fresh = normalize(result, messages.choice, color)
			if (receipt === 'uncertain') {
				const recovered = reconcileSettings(base, $state.snapshot(draft), fresh)
				base = fresh
				draft = structuredClone(recovered.form)
				if (recovered.conflict)
					issue = zh
						? '已读取当前设置。其他设备已更新的字段保留其最新值。'
						: 'Settings reloaded. Values changed on another device were kept.'
				else if (Object.keys(draftChanges(base, draft)).length)
					issue = zh
						? '已读取当前设置，保留了未保存的编辑。请核对后再保存。'
						: 'Settings reloaded. Review your remaining edits before saving.'
				else saved = true
			} else {
				base = fresh
				draft = structuredClone(base)
				saved = true
			}
			receipt = undefined
		} catch (e) {
			if (!life.signal.aborted) {
				if (
					!receipt &&
					(e instanceof TypeError ||
						(e instanceof Failure && (e.status === 0 || e.status === 408 || e.status >= 500)))
				)
					receipt = 'uncertain'
				if (receipt === 'saved')
					issue = zh
						? '更改已保存。重新读取设置以查看当前值。'
						: 'Changes were saved. Reload settings to see the current values.'
				else if (receipt === 'uncertain')
					issue = checking
						? zh
							? '未能读取当前设置。请重试。'
							: 'Could not read the current settings. Try again.'
						: zh
							? '未收到保存回执。请先重新读取当前设置。'
							: 'Save unconfirmed. Read the current settings before continuing.'
				else issue = message(e, zh)
			}
		} finally {
			busy = false
		}
	}
	function changeReminder(i: number, value: string) {
		const n = Number(value)
		f.quick_add_default_reminders[i] = {
			relative_period: value && Number.isFinite(n) ? Math.round(n * 60) : NaN,
		}
	}
</script>

<div class="account-general">
	<CloudSync {session} {zh} />
	<fieldset disabled={busy || needsRefresh}>
		<section>
			<h3>{zh ? '个人资料' : 'Profile'}</h3>
			<div class="grid">
				<label>
					{localize('user.settings.general.name', zh ? '显示名称' : 'Display name')}<input
						type="text"
						autocomplete="name"
						disabled={!session.user.is_local_user}
						bind:value={draft.name}
						placeholder={session.user.username}
					/>
				</label>
				<label>
					{localize('user.settings.general.defaultProject', zh ? '默认项目' : 'Default project')}<select bind:value={draft.default_project_id}>
						<option value={0}>{zh ? '未指定' : 'None'}</option>
						{#if draft.default_project_id && !writable.some((p) => p.id === draft.default_project_id)}<option
								value={draft.default_project_id}
								disabled
							>
								#{draft.default_project_id} · {zh ? '不可用' : 'Unavailable'}
							</option>{/if}
						{#each writable as project}<option value={project.id}>{project.title}</option>{/each}
					</select>
				</label>
			</div>
			{#if !session.user.is_local_user}<p>
					{zh ? '显示名称由登录服务管理。' : 'Your identity provider manages this name.'}
				</p>{/if}
			<label class="check">
				<input type="checkbox" bind:checked={draft.discoverable_by_name} />{zh
					? '允许其他用户按姓名查找我'
					: 'Let others find me by name'}
			</label>
			<label class="check">
				<input type="checkbox" bind:checked={draft.discoverable_by_email} />{zh
					? '允许其他用户按完整邮箱地址查找我'
					: 'Let others find me by full email address'}
			</label>
			<p>
				{zh
					? '这两项设置不影响别人按用户名查找你。'
					: 'These settings do not hide your username from people who search for it.'}
			</p>
		</section>
		<section>
			<h3>{zh ? '界面与时间' : 'Display and time'}</h3>
			<div class="grid">
				<label>
					{localize('user.settings.general.language', zh ? '显示语言' : 'Language')}<select bind:value={draft.language}>
						{#if !isLocale(draft.language)}<option value={draft.language}>
								{draft.language}
							</option>{/if}
						{#each locales as code}
							<option lang={labelLanguage(code)} value={code} dir="auto">{languages[code]}</option>
						{/each}
					</select>
				</label>
				<label>
					{localize('user.settings.appearance.title', zh ? '主题' : 'Theme')}<select
						bind:value={f.color_schema}
						aria-label={localize('user.settings.appearance.title', zh ? '主题' : 'Theme')}
						aria-describedby={f.color_schema === 'starlight' ? skyHelp : undefined}
					>
						{#each themes as key, i}<option value={key === 'stars' ? 'starlight' : key}>
								{accents[i]}
							</option>{/each}
					</select>
					{#if f.color_schema === 'starlight'}
						<small id={skyHelp}>
							{zh
								? '深色天空和静止的星光。项目和星图的自定义背景仍优先显示。'
								: 'A dark sky with quiet, static stars. Your project and Compass backgrounds stay in front.'}
						</small>
					{/if}
				</label>
				<label>
					{localize('user.settings.general.timezone', zh ? '时区' : 'Time zone')}
					<select bind:value={draft.timezone} disabled={regional.isPending}>
						{#if !regional.data?.includes(draft.timezone)}<option value={draft.timezone}>
								{draft.timezone}
							</option>{/if}
						{#each regional.data ?? [] as zone}<option value={zone}>{zone}</option>{/each}
					</select>
				</label>
				<label>
					{localize('user.settings.general.weekStart', zh ? '每周第一天' : 'Week starts on')}<select bind:value={draft.week_start}>
						{#each weekdays as name, i}<option
								value={i}
							>
								{name}
							</option>{/each}
					</select>
				</label>
			</div>
			{#if regional.isError}<button class="action" onclick={() => regional.refetch()}>
					{zh ? '重新读取时区' : 'Reload time zones'}
				</button>{/if}
		</section>
		<section>
			<h3>{zh ? '任务与邮件提醒' : 'Tasks and reminders'}</h3>
			<div class="grid">
				<label>
					{localize('user.settings.general.defaultView', zh ? '默认视图' : 'Default view')}<select bind:value={f.default_view}>
						{#each views as view, i}<option value={view}>{labels[i]}</option>{/each}
					</select>
				</label>
				<label>
					{localize('user.settings.general.minimumPriority', zh ? '最低优先级' : 'Minimum priority')}<select bind:value={f.minimum_priority}>
						{#each zh ? ['低', '中', '高', '紧急', '立即处理'] : ['Low', 'Medium', 'High', 'Urgent', 'Do now'] as name, i}<option
								value={i + 1}
							>
								{name}
							</option>{/each}
					</select>
				</label>
				<label>
					{localize('user.settings.general.defaultDueTime', zh ? '默认截止时刻' : 'Default due time')}<input type="time" bind:value={f.default_due_time} />
				</label>
				{#if filters.length || f.filter_id_used_on_overview}
					<label>
						{zh ? '工作台筛选' : 'Dashboard filter'}<select bind:value={f.filter_id_used_on_overview}>
							<option value={0}>{zh ? '不筛选' : 'None'}</option>
							{#if f.filter_id_used_on_overview && !filters.some((p) => p.id === f.filter_id_used_on_overview)}<option
									value={f.filter_id_used_on_overview}
									disabled
								>
									#{f.filter_id_used_on_overview}
								</option>{/if}
							{#each filters as filter}<option value={filter.id}>{filter.title}</option>{/each}
						</select>
					</label>
				{/if}
			</div>
			<label class="check">
				<input type="checkbox" bind:checked={draft.email_reminders_enabled} />{zh
					? '接收任务提醒邮件'
					: 'Email task reminders'}
			</label>
			<label class="check">
				<input type="checkbox" bind:checked={draft.overdue_tasks_reminders_enabled} />{zh
					? '每天汇总逾期任务'
					: 'Daily overdue summary'}
			</label>
			{#if draft.overdue_tasks_reminders_enabled}<label>
					{zh ? '逾期邮件时间' : 'Summary time'}<input
						type="time"
						bind:value={draft.overdue_tasks_reminders_time}
					/>
				</label>{/if}
			<p>
				{zh
					? '邮件送达取决于服务器发信和提醒任务是否启用。'
					: 'Delivery depends on server mail and reminder scheduling.'}
			</p>
		</section>
		<section>
			<details>
				<summary>{zh ? '高级显示与快速添加' : 'Advanced display and quick entry'}</summary>
				<div class="grid">
					<label>
						{localize('user.settings.general.dateDisplay', zh ? '日期格式' : 'Dates')}<select bind:value={f.date_display}>
							{#each formats as k, i}<option value={k}>{dates[i]}</option>{/each}
						</select>
					</label>
					<label>
						{localize('user.settings.general.timeFormat', zh ? '时间格式' : 'Time')}<select bind:value={f.time_format}>
							<option value="24h">24 h</option><option value="12h">12 h</option>
						</select>
					</label>
					{#if tracker?.enabled()}<label>
							{zh ? '默认计时起点' : 'Time tracking start'}<input
								type="time"
								bind:value={f.time_tracking_default_start}
							/>
						</label>{/if}
					<label>
						{zh ? '背景亮度 (%)' : 'Background brightness (%)'}<input
							type="number"
							min="0"
							max="100"
							step="1"
							placeholder={zh ? '默认' : 'Default'}
							bind:value={f.background_brightness}
						/>
					</label>
					<label>
						{zh ? '关联任务类型' : 'Default relation'}<select bind:value={f.default_task_relation_type}>
							{#each relations as r, i}<option value={r}>{kinds[i]}</option>{/each}
						</select>
					</label>
					<label>
						{zh ? '评论排序' : 'Comment order'}<select bind:value={f.comment_sort_order}>
							<option value="asc">{zh ? '最早在前' : 'Oldest first'}</option><option value="desc">
								{zh ? '最新在前' : 'Newest first'}
							</option>
						</select>
					</label>
				</div>
				<label class="check">
					<input type="checkbox" bind:checked={f.show_last_viewed} />{zh
						? '显示最近查看'
						: 'Show recently viewed'}
				</label>
				<label class="check">
					<input type="checkbox" bind:checked={f.play_sound_when_done} />{zh
						? '完成任务时播放提示音'
						: 'Play a sound after completion'}
				</label>
				<label class="check">
					<input type="checkbox" bind:checked={f.allow_icon_changes} />{zh
						? '允许更新站点图标'
						: 'Allow site icon changes'}
				</label>
				<label class="check">
					<input type="checkbox" bind:checked={f.always_show_bucket_task_count} />{zh
						? '始终显示看板分组任务数'
						: 'Always show board column counts'}
				</label>
				<label>
					{zh ? '快速添加语法' : 'Quick entry syntax'}<select bind:value={f.quick_add_magic_mode}>
						<option value="disabled">{zh ? '关闭' : 'Off'}</option>
						<option value="vikunja">
							Astering · *{zh ? '标签' : 'label'} +{zh ? '项目' : 'project'} @{zh ? '成员' : 'user'}
						</option>
						<option value="todoist">
							Todoist · @{zh ? '标签' : 'label'} #{zh ? '项目' : 'project'} +{zh ? '成员' : 'user'}
						</option>
					</select>
				</label>
				{#if f.quick_add_magic_mode !== 'disabled'}
					<p>
						{zh
							? '在看板、列表、表格或甘特图里新建任务，用空格分隔标题和条件。识别后可先核对，也能按原文添加。'
							: 'Separate titles and fields with spaces when adding tasks from a board, list, table or Gantt chart. Review the parsed fields or keep your original text.'}
					</p>
					<p>
						{zh ? '例如' : 'Example'}
						<code>
							{zh ? '整理资料 明天 下午3点 !3' : 'Review notes tomorrow at 3 pm !3'}
							{f.quick_add_magic_mode === 'todoist' ? '@' : '*'}{zh ? '研究' : 'Research'}
						</code>
					</p>
					<p>
						{zh
							? '默认提醒相对截止时刻的分钟数，提前填负数，延后填正数。'
							: 'Reminder minutes relative to due time. Negative means before, positive means after.'}
					</p>
					{#each f.quick_add_default_reminders as r, i}
						<div class="reminder">
							<input
								type="number"
								step="any"
								aria-label={(zh ? '提醒分钟 ' : 'Reminder minutes ') + (i + 1)}
								value={Number.isFinite(r.relative_period) ? r.relative_period / 60 : ''}
								onchange={(e) => changeReminder(i, e.currentTarget.value)}
							/>
							<button
								class="icon-key"
								aria-label={zh ? '移除提醒' : 'Remove reminder'}
								onclick={() => f.quick_add_default_reminders.splice(i, 1)}
							>
								<X size={17} />
							</button>
						</div>
					{/each}
					<button
						class="action"
						onclick={() => f.quick_add_default_reminders.push({ relative_period: -15 * 60 })}
					>
						<Plus size={16} />{zh ? '添加默认提醒' : 'Add reminder'}
					</button>
				{/if}
			</details>
		</section>
		{#if links.length}
			<section>
				{#each links as link}<a href={link.href} target="_blank" rel="noopener noreferrer">
						{link.text}
						<ExternalLink size={16} />
					</a>{/each}
			</section>
		{/if}
	</fieldset>
	<div class="commit" {@attach reserveLauncher}>
		<div aria-live="polite">
			{#if issue || problem}<span class="issue">{issue || problem}</span>
			{:else if busy}{needsRefresh
					? zh
						? '正在读取设置…'
						: 'Reading settings…'
					: localize('misc.saving', zh
						? '正在保存…'
						: 'Saving…')}
			{:else if dirty}{zh ? '更改尚未保存' : 'Unsaved changes'}
			{:else if saved}{localize('user.settings.general.savedSuccess', zh ? '更改已保存。' : 'Changes saved.')}{/if}
		</div>
		<button class="action" disabled={busy || needsRefresh || !dirty} onclick={reset}>
			<Undo2 size={16} />{zh ? '撤销' : 'Reset'}
		</button>
		<button class="action solid" disabled={busy || (!needsRefresh && (!dirty || !!problem))} onclick={save}>
			{#if needsRefresh}<RefreshCw size={16} />{zh ? '重新读取设置' : 'Reload settings'}
			{:else}<Save size={16} />{localize('misc.save', zh ? '保存设置' : 'Save')}{/if}
		</button>
	</div>
</div>

<style>
	.reminder {
		display: flex;
		align-items: center;
		margin-bottom: 8px;
		gap: 8px;
	}
	.commit {
		display: flex;
		gap: 6px;
		align-items: center;
		justify-content: flex-end;
		position: sticky;
		bottom: 0;
		background: var(--surface);
		border-top: 1px solid var(--ink);
		padding: 10px;
		flex-wrap: wrap;
	}
	.commit div {
		flex: 1 1 4rem;
		font-size: 0.81rem;
		line-height: 1.55;
	}
</style>
