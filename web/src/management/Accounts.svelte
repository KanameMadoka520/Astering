<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { tick } from 'svelte'
	import { Failure } from '../core/session'
	import * as sdk from '@sdk/sdk.gen'
	import type {
		AccountManagementUser,
		AccountManagementResult,
		AccountUsageSnapshot,
		SystemUsageUsersData,
		InstanceUserUsage,
	} from '@sdk/types.gen'
	import { Boxes, Search, RotateCw, ScrollText, ChevronsUpDown } from '@lucide/svelte'
	import { sensitive, check, type PanelProps } from './access'
	import {
		stamp,
		bytes,
		roles,
		statusName,
		protectedText,
		actions,
		units,
		readFailure,
		type Operation,
	} from './model'
	import Action from './Action.svelte'
	import Events from './Events.svelte'
	import Pager from './Pager.svelte'
	let {
		session,
		lang,
		managed,
		checking,
		checkUsage,
		denied,
	}: Pick<PanelProps, 'session' | 'lang'> & {
		managed: boolean
		checking: boolean
		checkUsage: () => Promise<boolean>
		denied: () => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	type Filters = Required<NonNullable<SystemUsageUsersData['query']>>
	const defaults = (): Filters => ({
		page: 1,
		per_page: 20,
		q: '',
		status: 'all',
		role: 'all',
		anomaly: 'all',
		sort_by: 'id',
		order_by: 'asc',
	})
	let form = $state(defaults()),
		query = $state.raw(defaults())
	let selected = $state.raw<{ row: AccountManagementUser; action: Operation; trigger: HTMLButtonElement }>()
	let search = $state<HTMLInputElement>()
	let log = $state.raw<{ id: number; username: string } | null>()
	let result = $state.raw<AccountManagementResult>()
	let receipt = $state<HTMLParagraphElement>()
	let advanced = $state(false)
	let top = $state<HTMLDivElement>()
	let online = $state(true)
	let refreshing = $state(false)
	const users = createQuery(() => {
		const owner = session,
			q = query,
			admin = managed
		return {
			...sensitive,
			enabled: log === undefined,
			...(admin
				? {}
				: ({
						networkMode: 'online',
						refetchOnReconnect: 'always',
						refetchInterval: 60_000,
						refetchIntervalInBackground: false,
					} as const)),
			queryKey: ['management', 'users', owner.user.id, admin, q],
			queryFn: async ({ signal }): Promise<AccountUsageSnapshot> => {
				const opts = { client: owner.client, signal, query: q }
				const response = admin ? await sdk.systemAccountsList(opts) : await sdk.systemUsageUsers(opts)
				check(owner, signal)
				return response.data
			},
		}
	})
	$effect(() => {
		if (users.isError && users.error instanceof Failure && users.error.status === 403) denied()
	})
	let stats = $derived(users.data?.overview)
	let verifying = $derived(
		!managed && (checking || refreshing || users.isFetching || users.isPaused || !online),
	)
	async function refresh() {
		if (verifying || users.isFetching) return
		if (managed) {
			void users.refetch()
			return
		}
		refreshing = true
		try {
			if (await checkUsage()) await users.refetch({ cancelRefetch: false })
		} finally {
			refreshing = false
		}
	}
	async function close(refresh = false) {
		const trigger = selected?.trigger
		selected = undefined
		if (refresh) void users.refetch()
		await tick()
		if (trigger?.isConnected && !trigger.disabled) trigger.focus()
		else search?.focus()
		if (result) receipt?.scrollIntoView({ block: 'nearest', behavior: 'instant' })
	}
	let sort = $derived<[Filters['sort_by'], string][]>([
		['id', zh ? '账号 ID' : 'ID'],
		['username', zh ? '用户名' : 'Username'],
		['created', zh ? '注册时间' : 'Joined'],
		['projects_owned', zh ? '拥有项目' : 'Projects owned'],
		['projects_created_24h', zh ? '24 小时新项目' : 'New projects · 24h'],
		['projects_created_7d', zh ? '7 天新项目' : 'New projects · 7d'],
		['tasks_owned', zh ? '拥有任务' : 'Tasks owned'],
		['tasks_created', zh ? '创建任务' : 'Tasks created'],
		['file_bytes', zh ? '上传文件大小' : 'Upload size'],
		['ai_bytes', zh ? '阿罗娜用量' : 'AI storage'],
	])
	function go(page: number) {
		query = { ...query, page }
		window.requestAnimationFrame(() => top?.scrollIntoView({ block: 'start' }))
	}
	function filter() {
		advanced = false
		query = { ...form, q: form.q.trim(), page: 1 }
		result = undefined
	}
	function details(row: InstanceUserUsage) {
		return [
			[zh ? '已归档项目' : 'Archived', row.projects_archived],
			[zh ? '24 小时新项目' : 'New projects · 24h', row.projects_created_24h],
			[zh ? '7 天新项目' : 'New projects · 7d', row.projects_created_7d],
			[zh ? '创建的任务' : 'Tasks created', row.tasks_created],
			[
				zh ? '星图空间 / 记录' : 'Spaces / entries',
				row.compass_spaces_owned + ' / ' + row.compass_entries_owned,
			],
			[zh ? '文件原件' : 'Uploaded files', row.files_uploaded + ' · ' + bytes(row.file_bytes)],
			[zh ? '其中网盘' : 'On Drive', row.drive_files + ' · ' + bytes(row.drive_file_bytes)],
			[zh ? '其中回收站' : 'In trash', row.drive_trashed_files + ' · ' + bytes(row.drive_trashed_bytes)],
			[zh ? '对话记录' : 'Conversations', row.ai_conversations + ' · ' + bytes(row.ai_conversation_bytes)],
			[zh ? '对话附件' : 'Chat files', bytes(row.ai_attachment_bytes)],
			[zh ? '自动化' : 'Automations', bytes(row.ai_automation_bytes)],
			[zh ? '助手设置' : 'AI settings', bytes(row.ai_settings_bytes)],
		]
	}
</script>

<svelte:window bind:online />

{#if managed && log !== undefined}
	<Events {session} {lang} {denied} target={log} back={() => (log = undefined)} />
{:else}
	<div class="mg-stack">
		<div class="mg-line">
			<h2 class="mg-row"><Boxes size={18} />{zh ? '全站统计' : 'Site totals'}</h2>
			<div class="mg-actions">
				{#if managed}<button class="action" onclick={() => (log = null)}>
						<ScrollText size={15} />{zh ? '管理记录' : 'Administrative log'}
					</button>{/if}
				<button class="action" onclick={refresh} disabled={users.isFetching || verifying}>
					<RotateCw size={15} />{zh ? '刷新' : 'Refresh'}
				</button>
			</div>
		</div>
		{#if verifying}
			<p role="status">
				{online
					? zh
						? '正在核对用量…'
						: 'Checking usage…'
					: zh
						? '网络已断开。重新连接后可查看用量。'
						: 'Offline. Reconnect to view usage.'}
			</p>
		{:else if users.isError}
			<div class="mg-error mg-line">
				<p role="alert">{readFailure(users.error, zh)}</p>
				<button class="action" onclick={refresh} disabled={users.isFetching}>
					{localize('sharing.retry', zh ? '重试' : 'Retry')}
				</button>
			</div>
		{:else if stats}
			<dl class="mg-stats status-grid" aria-busy={users.isFetching}>
				{#each [[zh ? '账号 / 正常' : 'Accounts / active', stats.users + ' / ' + stats.active_users], [zh ? '需关注' : 'Flagged', stats.flagged_users], [zh ? '项目 / 任务' : 'Projects / tasks', stats.projects_owned + ' / ' + stats.tasks_owned], [zh ? '文件' : 'Uploads', bytes(stats.file_bytes)], [zh ? '阿罗娜' : 'AI', bytes(stats.ai_bytes)], [zh ? '账号总用量' : 'Tracked storage', bytes(stats.total_storage_bytes)]] as record}
					<div>
						<dt>{record[0]}</dt>
						<dd>{record[1]}</dd>
					</div>
				{/each}
			</dl>
			{#if !stats.snapshot_complete}<p class="mg-caution">
					{zh
						? '扫描未完成，已统计 ' + stats.scanned_users + ' 个账号，数值仅为下限。'
						: 'Scan incomplete. Values are lower bounds across ' +
							units(stats.scanned_users, 'account') +
							' scanned.'}
				</p>{/if}
			<details class="definitions">
				<summary>{zh ? '统计范围与预警规则' : 'Counting rules & alerts'} · {stamp(stats.as_of, zh)}</summary>
				<p>
					{zh
						? '每 30 秒内可复用上次统计。项目含归档，任务按当前项目所有者归属，已删除任务不计入。'
						: 'Totals may be cached for 30 seconds. Projects include archived ones. Tasks count toward the current project owner, excluding deleted tasks.'}
				</p>
				<p>
					{zh
						? '原件按上传人计一次，包含网盘和回收站。阿罗娜只统计已加密文件的大小。总用量不包含预览、数据库、备份和无主数据。'
						: 'Each original counts once toward its uploader, including Drive and trash. AI totals count encrypted files. Previews, databases, backups and orphaned data are excluded.'}
				</p>
				<p>
					{zh
						? '拥有项目 ≥ 1,000、24 小时新项目 ≥ 100 或 7 天新项目 ≥ 500 会标记为需关注。只作提示，绝不自动停用账号。'
						: 'Flags appear for 1,000+ owned projects, 100+ created in 24 hours or 500+ in 7 days. Flags never disable accounts.'}
				</p>
			</details>
		{/if}
		<form
			class={['mg-block filters', advanced && 'opened']}
			onsubmit={(e) => {
				e.preventDefault()
				filter()
			}}
		>
			<label>
				{zh ? '查找账号' : 'Find account'}<input
					type="search"
					bind:this={search}
					bind:value={form.q}
					placeholder={zh ? '用户名或姓名' : 'Username or name'}
					maxlength="250"
				/>
			</label>
			<label>
				{zh ? '登录状态' : 'Status'}<select bind:value={form.status}>
					<option value="all">{zh ? '全部' : 'All'}</option>
					{#each ['active', 'email_confirmation_required', 'disabled', 'account_locked'] as value, i}<option
							{value}
						>
							{statusName(i, zh)}
						</option>{/each}
				</select>
			</label>
			<label>
				{zh ? '角色' : 'Role'}<select bind:value={form.role}>
					<option value="all">{zh ? '全部角色' : 'All roles'}</option><option value="human">
						{zh ? '真人账号' : 'People'}
					</option><option value="bot">{zh ? '机器人' : 'Bots'}</option><option value="instance_admin">
						{zh ? '站点管理员' : 'Site admins'}
					</option><option value="usage_admin">{zh ? '用量管理员' : 'Usage admins'}</option>
				</select>
			</label>
			<label>
				{zh ? '排序依据' : 'Sort by'}<select bind:value={form.sort_by}>
					{#each sort as [value, label]}<option {value}>{label}</option>{/each}
				</select>
			</label>
			<label>
				{zh ? '排序方向' : 'Order'}<select bind:value={form.order_by}>
					<option value="desc">{zh ? '降序' : 'Descending'}</option><option value="asc">
						{zh ? '升序' : 'Ascending'}
					</option>
				</select>
			</label>
			<label>
				{zh ? '每页' : 'Per page'}<select bind:value={form.per_page}>
					{#each [10, 20, 50, 100] as value}<option {value}>{value}</option>{/each}
				</select>
			</label>
			<div class="mg-line full">
				<button
					type="button"
					class="action options"
					aria-expanded={advanced}
					onclick={() => (advanced = !advanced)}
				>
					{advanced ? (zh ? '收起' : 'Less') : zh ? '更多筛选' : 'Filters'}
				</button>
				<label class="mg-check">
					<input
						type="checkbox"
						checked={form.anomaly === 'flagged'}
						onchange={(e) => (form.anomaly = e.currentTarget.checked ? 'flagged' : 'all')}
					/>{zh ? '只看需关注' : 'Flagged only'}
				</label>
				<div class="mg-actions">
					<button
						type="button"
						class="action"
						onclick={() => {
							form = defaults()
							filter()
						}}
					>
						{zh ? '重置' : 'Reset'}
					</button>
					<button class="action primary"><Search size={16} />{zh ? '应用筛选' : 'Apply filters'}</button>
				</div>
			</div>
		</form>
		{#if result}<p class="mg-safe" role="status" bind:this={receipt}>
				{zh
					? '账号 #' +
						result.user_id +
						' 已处理，撤销 ' +
						result.revoked_sessions +
						' 个会话和 ' +
						result.revoked_api_tokens +
						' 个令牌。管理记录 #' +
						result.event_id
					: 'Updated account #' +
						result.user_id +
						'. Revoked ' +
						units(result.revoked_sessions, 'session') +
						' and ' +
						units(result.revoked_api_tokens, 'token') +
						'. Log #' +
						result.event_id}
			</p>{/if}
		<div bind:this={top} class="mg-stack results">
			{#if users.data && !users.isError && !users.isFetching && !verifying}
				<Pager {zh} page={query.page} total={users.data.total} pages={users.data.total_pages} {go} />
				<div class="mg-items">
					{#each users.data.items ?? [] as row (row.id)}
						{const flags = $derived(
							managed && 'can_change_status' in row ? (row as AccountManagementUser) : undefined,
						)}
						<article>
							<div class="entry">
								<div>
									<strong>{row.name || row.username}</strong> <span class="mg-count">#{row.id}</span>
									<p class="mg-muted">@{row.username} · {roles(row, zh)}</p>
								</div>
								<div class="mg-row">
									<span class={['mg-tag', row.status !== 0 && 'mg-warn']}>{statusName(row.status, zh)}</span>
									{#if row.deletion_scheduled}<span class="mg-tag mg-warn">
											{zh ? '待注销' : 'Deletion pending'}
										</span>{/if}
									{#if row.anomalies?.length}<span class="mg-tag mg-warn">
											{zh ? '需关注' : 'Flagged'}
										</span>{/if}
								</div>
								<div class="metrics">
									<div>
										<small>{localize('project.projects', zh ? '项目' : 'Projects')}</small>
										<div class="mg-count">{row.projects_owned}</div>
									</div>
									<div>
										<small>{localize('quickActions.tasks', zh ? '任务' : 'Tasks')}</small>
										<div class="mg-count">{row.tasks_owned}</div>
									</div>
									<div>
										<small>{zh ? '用量' : 'Storage'}</small>
										<div class="mg-count">
											{!row.ai_scan_complete ? '≥ ' : ''}{bytes(row.total_storage_bytes)}
										</div>
									</div>
								</div>
							</div>
							<div class="mg-line">
								<details class="record">
									<summary><ChevronsUpDown size={14} /> {zh ? '统计详情' : 'Usage details'}</summary>
									<p class="mg-muted">{zh ? '注册于' : 'Joined'} {stamp(row.created, zh)}</p>
									{#if !row.ai_scan_complete}<p>
											{zh
												? '阿罗娜数据尚未扫描完，当前用量为下限。'
												: 'AI scan incomplete. Current values are lower bounds.'}
										</p>{/if}
									<dl class="mg-stats">
										{#each details(row) as item}<div>
												<dt>{item[0]}</dt>
												<dd>{item[1]}</dd>
											</div>{/each}
									</dl>
									{#if row.anomalies?.length}<p class="mg-warn">
											{zh ? '预警' : 'Flags'} · {[
												row.projects_owned >= 1000 ? (zh ? '项目总量' : 'Total projects') : '',
												row.projects_created_24h >= 100 ? (zh ? '24 小时项目增量' : '24h project count') : '',
												row.projects_created_7d >= 500 ? (zh ? '7 天项目增量' : '7d project count') : '',
											]
												.filter(Boolean)
												.join(' · ')}
										</p>{/if}
								</details>
								{#if flags}
									<div class="mg-actions" role="group" aria-label={'@' + row.username}>
										<button class="action" onclick={() => (log = { id: row.id, username: row.username })}>
											{zh ? '查看记录' : 'History'}
										</button>
										{#each actions(flags, session.user.id) as action}
											<button
												class="action"
												disabled={checking}
												onclick={(e) => {
													result = undefined
													selected = { row: flags, action, trigger: e.currentTarget }
												}}
											>
												{action === 'disable'
													? zh
														? '停用'
														: 'Disable'
													: action === 'enable'
														? zh
															? '启用'
															: 'Enable'
														: zh
															? '撤销访问'
															: 'Revoke access'}
											</button>
										{/each}
									</div>
								{/if}
							</div>
							{#if flags}
								<p class="mg-muted">
									{zh
										? '会话 ' + flags.sessions + ' · 令牌 ' + flags.api_tokens + ' · 机器人 ' + flags.bots
										: [
												units(flags.sessions, 'session'),
												units(flags.api_tokens, 'token'),
												units(flags.bots, 'bot'),
											].join(' · ')}
									{protectedText(flags.protected_reason, zh)}
								</p>
							{/if}
						</article>
					{:else}
						<article>{zh ? '没有找到符合条件的账号。' : 'No accounts match your filters.'}</article>
					{/each}
				</div>
				{#if (users.data.items?.length ?? 0) > 6}<Pager
						{zh}
						page={query.page}
						total={users.data.total}
						pages={users.data.total_pages}
						{go}
					/>{/if}
			{:else if users.isPending || users.isFetching}<p role="status">
					{zh ? '正在读取账号与用量…' : 'Loading accounts and storage…'}
				</p>{/if}
		</div>
	</div>
{/if}
{#if selected}
	<Action
		{lang}
		{session}
		row={selected.row}
		action={selected.action}
		checking={checking || users.isFetching}
		{denied}
		{close}
		success={(data) => {
			result = data
			void close(true)
		}}
	/>
{/if}

<style>
	.filters {
		display: grid;
		grid-template-columns: minmax(200px, 1.65fr) repeat(5, minmax(0, 1fr));
		align-items: end;
		gap: 12px;
	}
	.filters .full {
		grid-column: 1/-1;
	}
	.results {
		scroll-margin-block-start: 12px;
	}
	.results article {
		display: grid;
		gap: 9px;
		grid-template-columns: minmax(0, 1fr);
	}
	.entry {
		display: grid;
		grid-template-columns: minmax(130px, 1fr) minmax(100px, 0.6fr) minmax(260px, 1.1fr);
		align-items: center;
		gap: 12px;
	}
	.metrics {
		display: grid;
		grid-template-columns: 1fr 1fr 1.4fr;
		gap: 12px;
		align-items: end;
	}
	.metrics > div {
		border-inline-start: 1px solid var(--line);
		padding-inline-start: 10px;
	}
	.options {
		display: none;
	}
	.status-grid > div:first-child {
		border-inline-start: 4px solid var(--ink);
	}
	.status-grid > div:last-child {
		border-inline-end: 4px solid var(--accent);
	}
	@container (min-width:362px) and (max-width:600px) {
		.status-grid.status-grid {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
	}
	.record[open] {
		width: 100%;
	}
	.record summary {
		list-style: none;
	}
	.record summary:hover {
		color: var(--blue);
	}
	.record dl {
		margin-block: 8px;
		font-size: 12px;
	}
	.definitions {
		font-size: 13px;
		color: var(--muted);
	}
	@container (min-width:671px) and (max-width:1060px) {
		.filters {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
	}
	@container (max-width:670px) {
		.entry {
			display: flex;
			flex-wrap: wrap;
			justify-content: space-between;
		}
		.metrics {
			width: 100%;
			gap: 3px;
		}
		.metrics > div {
			padding-inline-start: 6px;
		}
		.filters {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.filters:not(.opened) > label:not(:first-child),
		.filters:not(.opened) .mg-check {
			display: none;
		}
		.filters .options {
			display: inline-flex;
		}
		.filters > :first-child {
			grid-column: 1/-1;
		}
	}
</style>
