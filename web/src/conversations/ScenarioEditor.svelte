<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import DisplaySettings from './DisplaySettings.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { ArrowRight, Plus, RotateCw, SlidersHorizontal, Star, Trash2, X } from '@lucide/svelte'
	import { onDestroy, onMount, tick, untrack } from 'svelte'
	import type { AssistantPreferences, AssistantOptions, AssistantProfile } from '@sdk/types.gen'
	import { Failure, type Session } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import { projectIndex } from '../core/projects'
	import { settings } from './api'
	import { defaultChatProfile, models, unsupported } from './live'
	import { modal } from './model-settings'
	import { edit, normalize, replace, templateList, without, type Scenario } from './preferences'
	import { persist, readPreferences } from './profile-io'
	import Prompt from './Prompt.svelte'
	import './profiles.css'
	let {
		session,
		zh,
		nav,
		active,
		automation = false,
		onapply,
		onclose,
	}: {
		session: Session
		zh: boolean
		nav: Navigation
		active?: AssistantProfile
		automation?: boolean
		onapply?: (profile: AssistantProfile, temporary: boolean, revision: number) => void
		onclose: () => void
	} = $props()
	const services = createQuery(() => settings(session))
	const projects = createQuery(() => projectIndex(session))
	const life = new AbortController()
	const signal = life.signal
	let prefs = $state.raw<AssistantPreferences>()
	let selected = $state('')
	let draft = $state<Scenario>(edit({}))
	let templateBaseline = $state(''),
		openingBaseline = $state('')
	let error = $state(''),
		status = $state(''),
		query = $state('')
	let loading = $state(false),
		saving = $state(false),
		retry = $state(false),
		removing = $state(false)
	let area = $state<HTMLElement>()
	let busy = $derived(saving || loading)
	let serialized = $derived(JSON.stringify(draft))
	let changed = $derived(!!templateBaseline && templateBaseline !== serialized)
	let edited = $derived(!!openingBaseline && openingBaseline !== serialized)
	let scenarios = $derived(templateList(prefs ?? {}, zh))
	let custom = $derived(selected.startsWith('custom-') && scenarios.some((x) => x.id === selected))
	let valid = $derived(normalize(draft, automation))
	$effect(() => {
		const latest = services.data?.preferences
		if (!prefs || !latest || busy || retry || (latest.revision ?? 0) <= (prefs.revision ?? 0)) return
		if (edited || changed || removing) {
			retry = true
			return
		}
		prefs = latest
		untrack(() => choose(find(selected)))
	})
	let current = $derived(prefs?.default_profile || defaultChatProfile)
	let writer = $derived(draft.options.mode === 'write')
	let list = $derived(models(services.data))
	let projectList = $derived((projects.data ?? []).filter((p) => p.id && p.id > 0 && !p.is_archived))
	let visible = $derived(
		projectList.filter(
			(p) =>
				!query || [p.title, p.identifier, p.id].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
		),
	)
	let selectedProjects = $derived(new Set(draft.options.write_project_ids))
	let orphans = $derived.by(() => {
		const ids = new Set(projectList.map((p) => p.id))
		return [...selectedProjects].filter((id) => !ids.has(id))
	})
	let missingModel = $derived(
		!!draft.options.connection_id && !list.some((m) => m.id === draft.options.connection_id),
	)
	let canSearch = $derived(
		!!list.find((m) => m.id === (draft.options.connection_id || services.data?.assistant))?.search,
	)
	let needsSearch = $derived(draft.options.search_mode === 'required' && !canSearch)
	let saveable = $derived(!needsSearch && !!valid && !busy && !retry && !!draft.name.trim() && !missingModel)
	let full = $derived((prefs?.profiles?.length ?? 0) >= 20)
	let labels = $derived([
		['project_tasks', zh ? '项目与任务' : 'Projects & tasks'],
		['notes', localize('toolModules.notes', zh ? '笔记与协作' : 'Notes & collaboration')],
		['compass', zh ? '星图' : 'Compass'],
		['wellness', zh ? '休养生息' : 'Wellness'],
	] as const)
	let budgets = $derived([
		['max_rounds', zh ? '请求轮数' : 'Requests', 1, 40],
		['max_operations', zh ? '工具次数' : 'Operations', 1, 100],
		['timeout_seconds', zh ? '时限（秒）' : 'Timeout (s)', 1, 600],
		['token_budget', zh ? 'Token 软上限' : 'Token budget', 0, 1000000],
	] as const)
	const find = (id: string) => scenarios.find((item) => item.id === id) ?? scenarios[0]!
	function choose(source: AssistantProfile, customized?: AssistantProfile) {
		selected = source.id || defaultChatProfile
		draft = edit(customized ?? source)
		templateBaseline = JSON.stringify(edit(source))
		openingBaseline = JSON.stringify(draft)
		query = error = status = ''
		removing = false
		if (area) area.scrollTop = 0
	}
	function confirm() {
		return (
			!busy && (!edited || window.confirm(zh ? '放弃尚未应用的模板改动吗？' : 'Discard unapplied changes?'))
		)
	}
	function select(e: Event & { currentTarget: HTMLSelectElement }) {
		if (confirm()) choose(find(e.currentTarget.value))
		else e.currentTarget.value = selected
	}
	function close() {
		if (confirm()) {
			openingBaseline = ''
			onclose()
		}
	}
	async function load(reset = false) {
		if (busy || (reset && !confirm())) return
		loading = true
		error = status = ''
		try {
			const data = await readPreferences(session, signal)
			signal.throwIfAborted()
			prefs = data
			const next = find(reset ? selected : active?.id || current)
			choose(next, reset || active?.id !== next.id ? undefined : active)
			retry = false
		} catch {
			if (!signal.aborted) {
				error = zh ? '无法读取模板，请稍后重试。' : 'Could not load scenarios. Try again.'
				retry = true
			}
		} finally {
			loading = false
		}
	}
	async function commit(action: 'create' | 'update' | 'default' | 'remove') {
		if (busy || !prefs || retry) return
		const id = action === 'create' ? 'custom-' + crypto.randomUUID() : selected
		const next =
			action === 'default'
				? { ...prefs, default_profile: id }
				: action === 'remove'
					? without(prefs, id)
					: replace(prefs, id, draft)
		if (!next) return
		saving = true
		error = status = ''
		try {
			const data = await persist(session, next, signal)
			signal.throwIfAborted()
			prefs = data
			choose(find(action === 'remove' ? data.default_profile || defaultChatProfile : id))
			status =
				action === 'remove'
					? zh
						? '已删除模板。'
						: 'Scenario removed.'
					: action === 'default'
						? zh
							? '已更新默认模板。'
							: 'Default updated.'
						: zh
							? '已保存，语音控制也可选择此模板。'
							: 'Saved. Also available in voice control.'
		} catch (e) {
			if (signal.aborted) return
			retry = e instanceof Failure && e.status === 409
			error = retry
				? zh
					? '另一页面刚更新了模板。请保留所需内容，再重新读取。'
					: 'Preferences changed elsewhere. Keep a copy of your edits before reloading.'
				: zh
					? '保存未确认，当前编辑已保留。'
					: 'Save not confirmed. Your edits are still here.'
		} finally {
			saving = false
		}
	}
	function apply() {
		if (!onapply || !valid || missingModel || busy || retry || unsupported(valid, canSearch)) return
		onapply(
			{
				id: selected,
				name: changed ? (zh ? '本次设置' : 'Custom') : find(selected).name,
				options: $state.snapshot(valid),
			},
			changed,
			prefs?.revision ?? 0,
		)
		onclose()
	}
	function toggle(id: number, checked: boolean) {
		const next = new Set(selectedProjects)
		if (checked) next.add(id)
		else next.delete(id)
		draft.options.write_project_ids = [...next]
	}
	async function erase() {
		removing = true
		await tick()
		area?.querySelector<HTMLButtonElement>('[data-confirm-remove]')?.focus()
	}
	onMount(() => {
		void load()
		return nav.guard((leaving) => (leaving ? !edited && !busy : confirm()))
	})
	onDestroy(() => life.abort())
</script>

<dialog
	class="ar-scenarios"
	aria-label={zh ? '场景与偏好' : 'Scenarios and preferences'}
	{@attach modal}
	oncancel={(e) => {
		e.preventDefault()
		close()
	}}
>
	<header>
		<SlidersHorizontal size={19} /><strong>{zh ? '场景与偏好' : 'Scenarios and preferences'}</strong>
		<button
			class="icon-key"
			aria-label={localize('misc.close', zh ? '关闭' : 'Close')}
			disabled={busy}
			onclick={close}
		>
			<X size={20} />
		</button>
	</header>
	<div class="ap-editor" bind:this={area}>
		{#if !automation}<DisplaySettings {session} {zh} />{/if}
		{#if loading}<p role="status">{zh ? '正在读取模板…' : 'Loading scenarios…'}</p>{/if}
		{#if prefs}
			<div class="ap-select">
				<label>
					{zh ? '场景模板' : 'Scenario'}
					<select value={selected} disabled={busy} onchange={select} data-scenario>
						{#each scenarios as profile (profile.id)}
							<option value={profile.id}>{profile.id === current ? '★ ' : ''}{profile.name}</option>
						{/each}
					</select>
				</label>
				<button
					class="action"
					disabled={changed ||
						busy ||
						retry ||
						selected === current ||
						!!missingModel ||
						!valid ||
						unsupported(draft.options, canSearch)}
					onclick={() => commit('default')}
					data-default
				>
					<Star size={15} fill={selected === current ? 'currentColor' : 'none'} />{selected === current
						? zh
							? '当前默认'
							: 'Default'
						: zh
							? '设为默认'
							: 'Make default'}
				</button>
			</div>
			{#if !changed && selected === defaultChatProfile}
				<p class="ap-hint" data-full-scope>
					{zh
						? automation
							? '自动执行账号有权操作的项目、任务、笔记和星图，可删除。MCP 连接需要单独选择。'
							: '可直接读写和删除你有权操作的项目、任务、笔记、星图及休养生息记录。MCP 连接需要单独选择。'
						: automation
							? 'Can edit or delete accessible projects, tasks, notes and Compass entries without review. Pick MCP connections separately.'
							: 'Can edit or delete accessible projects, tasks, notes, Compass and wellness entries without review. Pick MCP connections separately.'}
				</p>
			{:else if !changed && selected === 'chat'}
				<p class="ap-hint">
					{zh
						? '只处理对话和你发送的附件，不读取工作区，不联网搜索。'
						: 'Use only the conversation and attachments you send. No workspace tools or web search.'}
				</p>
			{/if}
			<fieldset disabled={busy}>
				<legend>01　{zh ? '模型与执行方式' : 'Model & execution'}</legend>
				<label>
					{zh ? '使用模型' : 'Model'}
					<select bind:value={draft.options.connection_id} data-profile-model>
						<option value="">{zh ? '跟随阿罗娜默认连接' : 'Follow Arona default'}</option>
						{#if missingModel}<option disabled value={draft.options.connection_id}>
								{zh ? '连接已不可用' : 'Unavailable connection'}
							</option>{/if}
						{#each list as m (m.id)}<option value={m.id}>
								{[m.name, m.model !== m.name ? m.model : '', m.shared].filter(Boolean).join(' · ')}
							</option>{/each}
					</select>
				</label>
				<div class="ap-choice" role="group" aria-label={zh ? '操作权限' : 'Permission'}>
					<button
						aria-pressed={!writer}
						onclick={() => {
							draft.options.mode = 'read'
							draft.options.allow_delete = false
						}}
					>
						{zh ? '只读与建议' : 'Read only'}
					</button>
					<button aria-pressed={writer} onclick={() => (draft.options.mode = 'write')}>
						{zh ? '允许修改' : 'Allow changes'}
					</button>
				</div>
				{#if writer}
					<label>
						{zh ? '修改前的审核' : 'Review policy'}
						<select bind:value={draft.options.approval}>
							<option value="review">{zh ? '每次修改前确认' : 'Approve every change'}</option>
							<option value="smart">
								{zh ? '批量、笔记、删除和通知需确认' : 'Review batches, notes, deletion and notification'}
							</option>
							<option value="auto">
								{zh ? '笔记、删除和通知仍需确认' : 'Review notes, deletion and notification'}
							</option>
							<option value="unattended">{zh ? '无需逐项确认' : 'No individual reviews'}</option>
						</select>
					</label>
					<label class="ap-check">
						<input type="checkbox" bind:checked={draft.options.allow_delete} />{zh
							? '允许使用删除工具'
							: 'Allow deletion tools'}
					</label>
					{#if draft.options.approval === 'unattended'}<p class="ap-warn">
							{zh
								? '此模板允许的操作会直接执行。仍受账户与项目权限限制。'
								: 'Allowed actions run immediately within account and project permissions.'}
						</p>{/if}
				{:else}<small>
						{zh
							? '只读模式下，各模块最多可查询，不会修改数据。'
							: 'Read-only mode prevents all changes, regardless of module settings.'}
					</small>{/if}
			</fieldset>
			<fieldset disabled={busy}>
				<legend>02　{zh ? '工具与数据范围' : 'Tools & scope'}</legend>
				{#each labels.filter(([key]) => !automation || key !== 'wellness') as [field, name] (field)}
					<label class="ap-module">
						{name}
						<select bind:value={draft.options.tool_modules[field]} data-module={field}>
							<option value="off">{zh ? '关闭' : 'Off'}</option>
							<option value="read">{zh ? '仅查看' : 'Read'}</option>
							<option value="write">
								{writer ? (zh ? '读写' : 'Read & write') : zh ? '跟随只读模式' : 'Inherit read only'}
							</option>
						</select>
					</label>
					{#if field === 'notes' && draft.options.tool_modules.notes !== 'off'}
						<small>
							{localize(
								'toolModules.notesHelp',
								zh
									? '可查看你有权阅读的笔记及原始转录。编辑者和所有者能修改正文，删除整篇仅限所有者。阿罗娜不能邀请成员。'
									: 'Includes your notes, notes shared with you and their transcripts. Only owners and editors can make changes. Only owners can delete a note. Arona cannot invite members.',
							)}
						</small>
					{/if}
				{/each}
				{#if automation}
					<small>
						{zh
							? '计划任务不会使用模板中的休养生息权限。'
							: 'Schedules cannot use a scenario’s Wellness access.'}
					</small>
				{:else}
					<small>
						{zh
							? '休养生息仅限你的饮食、饮水、睡眠和复盘。读写可新增和修改打卡，删除还需单独授权。好友和分享设置不受影响。'
							: 'Wellness covers your meals, water, sleep and reviews. Write access adds and edits logs. Deletion needs separate permission. Friends and sharing settings stay unchanged.'}
					</small>
					{#if writer && draft.options.tool_modules.wellness === 'write'}
						<small>
							{draft.options.approval === 'unattended'
								? zh
									? '打卡会直接保存，沿用当前分享范围。'
									: 'Logs are saved immediately with your current sharing settings.'
								: zh
									? '每次打卡变更都需确认，保存后沿用当前分享范围。'
									: 'Review each log change before saving. Your sharing settings apply.'}
						</small>
					{/if}
				{/if}
				<label>
					{zh ? '当前项目（提供上下文）' : 'Context project'}
					<select bind:value={draft.options.project_id}>
						<option value={0}>{zh ? '不指定项目' : 'No project selected'}</option>
						{#if draft.options.project_id && !projectList.some((p) => p.id === draft.options.project_id)}
							<option value={draft.options.project_id} disabled>
								#{draft.options.project_id} · {zh ? '不可用' : 'Unavailable'}
							</option>
						{/if}
						{#each projectList as p (p.id)}<option value={p.id}>{p.title} · #{p.id}</option>{/each}
					</select>
				</label>
				{#if projects.isError}<p class="ap-warn">
						{zh ? '项目列表加载失败。' : 'Could not load projects.'}<button
							class="action"
							onclick={() => projects.refetch()}
						>
							{localize('sharing.retry', zh ? '重试' : 'Retry')}
						</button>
					</p>{/if}
				{#if writer && draft.options.tool_modules.project_tasks === 'write'}
					<label class="ap-check">
						<input type="checkbox" bind:checked={draft.restrict} data-restrict />{zh
							? '仅允许修改指定项目'
							: 'Restrict changes to selected projects'}
					</label>
					{#if draft.restrict}
						<input
							type="search"
							bind:value={query}
							aria-label={zh ? '查找项目' : 'Find a project'}
							placeholder={zh ? '输入项目名称或编号' : 'Project title or ID'}
						/>
						<div class="ap-projects">
							{#each orphans as id (id)}<label class="ap-check">
									<input type="checkbox" checked onchange={() => toggle(id, false)} />#{id} · {zh
										? '不可用'
										: 'Unavailable'}
								</label>{/each}
							{#each visible as p (p.id)}
								<label class="ap-check">
									<input
										type="checkbox"
										checked={selectedProjects.has(p.id!)}
										disabled={selectedProjects.size >= 50 && !selectedProjects.has(p.id!)}
										onchange={(e) => toggle(p.id!, e.currentTarget.checked)}
									/>{p.title} · #{p.id}
								</label>
							{/each}
						</div>
						<small>
							{selectedProjects.size}/50 · {zh
								? '至少选择一个。跨项目写入和新建项目也会被限制。'
								: 'Choose at least one. Cross-project changes and new projects are restricted.'}
						</small>
					{:else}
						<small>
							{zh
								? '上下文项目不限制修改范围。默认遵循账户现有权限。'
								: 'The context project does not limit changes. Existing account permissions apply.'}
						</small>
					{/if}
				{/if}
			</fieldset>
			<fieldset disabled={busy}>
				<legend>03　{zh ? '运行参数' : 'Limits per segment'}</legend>
				<div class="ap-grid">
					{#each budgets as [field, name, low, high]}
						<label>
							{name}<input
								type="number"
								step="1"
								min={low}
								max={high}
								bind:value={draft.options[field]}
								data-budget={field}
							/><small>{low} – {high.toLocaleString()}</small>
						</label>
					{/each}
				</div>
				<small>
					{zh
						? '按服务商用量在请求之间检查，单次请求可能超出。0 表示不设 Token 软上限。'
						: 'Checked between requests using provider-reported usage. A request may exceed the budget. Zero disables it.'}
				</small>
				<label class="ap-check">
					<input type="checkbox" bind:checked={draft.options.stop_at_segment_limit} />{zh
						? '到达分段上限时暂停'
						: 'Pause at segment limits'}
				</label>
				<label>
					{zh ? '联网搜索' : 'Web search'}
					<select bind:value={draft.options.search_mode}>
						<option value="off">{zh ? '关闭' : 'Off'}</option>
						<option value="auto">{zh ? '跟随可用能力' : 'When supported'}</option>
						<option value="required" disabled={!canSearch}>
							{zh ? '必须先联网搜索' : 'Require search before answering'}
						</option>
					</select>
				</label>
				<small>
					{canSearch
						? zh
							? '模型会向服务商提供搜索词。涉及隐私时请关闭联网。'
							: 'Queries go to the provider. Disable search for private requests.'
						: zh
							? '所选连接未配置联网搜索。'
							: 'Web search is not configured for this connection.'}
				</small>
				<label class="ap-check">
					<input type="checkbox" bind:checked={draft.options.enable_subagents} />
					{zh ? '允许子代理并行调查（实验）' : 'Allow parallel subagents (experimental)'}
				</label>
				<small>
					{zh
						? '可额外发起 1 到 4 项只读调查。只会使用本模板允许的模块，不能继续分派。可能增加模型用量。'
						: 'Can request one to four additional read-only investigations. Children inherit allowed modules, cannot delegate and may increase model usage.'}
				</small>
				{#if draft.options.mcp_server_ids.length}<small>
						{zh
							? '不使用旧模板中的 MCP 连接，保存时也不会带上它们。请在当前对话中勾选。'
							: 'MCP selections from older profiles are ignored and omitted when saving. Select connections in the chat.'}
					</small>{/if}
				{#if valid}<Prompt {session} {zh} options={valid} />{/if}
			</fieldset>
			<fieldset disabled={busy}>
				<legend>04　{zh ? '个人模板' : 'Personal scenarios'} · {prefs.profiles?.length ?? 0}/20</legend>
				<label>
					{zh ? '模板名称' : 'Scenario name'}<input
						type="text"
						maxlength="80"
						placeholder={zh ? '例如：周报整理' : 'Weekly review'}
						bind:value={draft.name}
						data-profile-name
					/>
				</label>
				<div class="ap-row">
					{#if custom}
						<button
							class="action solid"
							disabled={!saveable || !changed}
							onclick={() => commit('update')}
							data-update
						>
							{zh ? '更新模板' : 'Update'}
						</button>
					{/if}
					<button class="action" disabled={!saveable || full} onclick={() => commit('create')} data-create>
						<Plus size={16} />{custom ? (zh ? '另存为' : 'Save copy') : zh ? '保存为新模板' : 'Save as new'}
					</button>
					{#if custom}<button class="action" onclick={erase} disabled={retry} data-remove>
							<Trash2 size={16} />{zh ? '删除' : 'Remove'}
						</button>{/if}
				</div>
				{#if removing}
					<p class="ap-warn">
						{zh
							? '从所有设备删除这个模板？已发送的消息不受影响。'
							: 'Remove this scenario on all devices? Sent messages are unaffected.'}
					</p>
					<div class="ap-row">
						<button class="action" onclick={() => (removing = false)}>
							{localize('misc.cancel', zh ? '取消' : 'Cancel')}
						</button>
						<button
							class="action solid"
							data-confirm-remove
							disabled={retry}
							onclick={() => commit('remove')}
						>
							{zh ? '确认删除' : 'Confirm removal'}
						</button>
					</div>
				{/if}
			</fieldset>
		{/if}
	</div>
	<footer>
		{#if error}<p role="alert">{error}</p>
		{:else if retry && prefs}<p role="alert">
				{localize(
					'preferenceSync.modelConflict',
					zh
						? '另一台设备更新了模板。已保留当前编辑，请先复制需要的内容，再重新读取。'
						: 'Scenarios changed on another device. Your edits are still here. Copy what you need before reloading.',
				)}
			</p>
		{:else if status}<p role="status">{status}</p>
		{:else if !valid}<p role="alert">
				{zh ? '请检查参数范围和项目选择。' : 'Check limits and selected projects.'}
			</p>
		{:else if missingModel}<p role="alert">{zh ? '请选择可用的模型。' : 'Choose an available model.'}</p>
		{:else if needsSearch}<p role="alert">
				{zh
					? '请选择支持搜索的模型或更改联网策略。'
					: 'Choose a search-enabled model or change the search policy.'}
			</p>
		{:else if edited}<p>{zh ? '临时调整尚未保存。' : 'Changes have not been saved.'}</p>{/if}
		<div class="ap-row">
			{#if retry}<button class="action" disabled={busy} onclick={() => load(true)}>
					<RotateCw size={15} />{zh ? '重新读取' : 'Reload'}
				</button>{/if}
			<button class="action" disabled={busy} onclick={close}>
				{localize('misc.close', zh ? '关闭' : 'Close')}
			</button>
			{#if onapply}<button
					class="action primary"
					data-apply
					disabled={busy ||
						retry ||
						!prefs ||
						!valid ||
						missingModel ||
						unsupported(draft.options, canSearch)}
					onclick={apply}
				>
					{automation
						? zh
							? '用于此计划'
							: 'Apply to schedule'
						: zh
							? '用于当前对话'
							: 'Use for this chat'}<ArrowRight size={15} />
				</button>{/if}
		</div>
	</footer>
</dialog>
