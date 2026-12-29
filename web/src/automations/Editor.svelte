<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import Deferred from '../shell/Deferred.svelte'
	import { openView } from '../core/viewLoader'
	import { onMount, untrack } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import type { Automation, AutomationSpecWritable, Project } from '@sdk/types.gen'
	import type { Lang } from '../board/types'
	import { Failure, type Session } from '../core/session'
	import { creationKey, creationTimeRemaining, startCreationWindow } from '../core/creation'
	import type { Navigation } from '../core/navigation.svelte'
	import { settings } from '../conversations/api'
	import { edit } from '../conversations/preferences'
	import { mcpQuery } from '../conversations/mcp'
	import McpPicker from '../conversations/McpPicker.svelte'
	import Modal from '../drive/Modal.svelte'
	import { resolveCalendarWallTime, calendarTimeLabel } from '../calendar/calendar'
	import {
		choices,
		draft,
		spec,
		kinds,
		week,
		day,
		frequency,
		stamp,
		estimate,
		makeRule,
		validZone,
		describe,
	} from './model'
	import Scope from './Scope.svelte'
	import * as api from './api'
	import { scheduleCreation, type UnconfirmedCreation } from './creation'
	let {
		row,
		lang,
		session,
		nav,
		projects,
		cancel,
		openExisting,
		saved,
	}: {
		row: Automation
		lang: Lang
		session: Session
		nav: Navigation
		projects: Project[]
		cancel: () => void
		openExisting: (r: Automation) => void
		saved: (r: Automation) => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	const owner = untrack(() => session)
	const life = new AbortController()
	const recoveries = scheduleCreation(owner)
	const start = untrack(() => draft(row, owner.user.settings?.timezone))
	const original = JSON.stringify(start)
	const previous = untrack(() => (row.id ? undefined : recoveries.get('pending')))
	let recovery = $derived(row.id ? undefined : recoveries.get('pending'))
	let d = $state(previous ? structuredClone(previous.draft) : start)
	let pending = $state(false),
		profiles = $state(false),
		message = $state('')
	let changed = $derived(original !== JSON.stringify(d))
	let o = $derived(d.scenario.options)
	let agent = $derived(d.kind === 'agent')
	let body = $derived(spec(d, row))
	let review = $state.raw<{ rows: Automation[]; total: number }>()
	let separate = $state(false)
	let retryExpired = $state(false)
	let sameSubmission = $derived(!!body && JSON.stringify(body) === recovery?.payload)
	let canRetry = $derived(!!recovery?.key && !recovery.stop && !retryExpired && sameSubmission)
	let now = $state(Date.now())
	let rule = $derived(makeRule(d, row))
	let next = $derived(d.enabled && rule ? estimate(rule, d.zone, now) : undefined)
	let resolved = $derived(d.schedule === 'once' ? resolveCalendarWallTime(d.when, d.zone) : undefined)
	const config = createQuery(() => ({ ...settings(session), enabled: agent }))
	const services = createQuery(() => mcpQuery(session, agent && !!o.mcp_server_ids.length))
	let models = $derived(choices(config.data))
	let model = $derived(models.find((m) => m.id === (o.connection_id || config.data?.assistant)))
	let missing = $derived(
		o.mcp_server_ids.some(
			(id) => !services.data?.connections?.some((c) => c.id === id && c.enabled && c.has_key),
		),
	)
	let expired = $derived(
		d.enabled &&
			!!rule?.at &&
			Date.parse(rule.at) <= now &&
			!(row.last_run_at && row.schedule?.at === rule.at),
	)
	let context = $derived(projects.find((p) => p.id === o.project_id))
	let blocked = $derived(
		agent &&
			d.enabled &&
			(!model?.allowed ||
				missing ||
				(o.search_mode === 'required' && !model.search) ||
				(!!o.project_id && !context)),
	)
	const zones =
		typeof Intl.supportedValuesOf === 'function'
			? Intl.supportedValuesOf('timeZone')
			: ['Asia/Shanghai', 'Europe/London', 'America/New_York']
	$effect(() => {
		if (recovery) recovery.draft = $state.snapshot(d)
	})
	$effect(() => {
		const attempt = recovery
		if (!attempt?.key) return
		const remaining = creationTimeRemaining(attempt.window)
		retryExpired = remaining <= 0
		if (remaining > 0) {
			const timer = setTimeout(() => (retryExpired = true), remaining)
			return () => clearTimeout(timer)
		}
	})
	function active() {
		return owner === session && !owner.signal.aborted && !life.signal.aborted
	}
	function leave(doc = false) {
		if (!active()) return true
		if (recovery) return !pending && !doc
		return (
			!pending &&
			(!changed ||
				(!doc && window.confirm(zh ? '放弃尚未保存的计划改动？' : 'Discard unsaved schedule changes?')))
		)
	}
	onMount(() => {
		const release = nav.guard(leave)
		const timer = setInterval(() => (now = Date.now()), 30000)
		return () => {
			life.abort()
			release()
			clearInterval(timer)
		}
	})
	async function submit() {
		now = Date.now()
		if (!body || blocked || pending || !active()) return
		const old = recovery
		const replay = old && !separate
		if (replay ? !canRetry : expired) return
		const payload = JSON.stringify(body)
		let sent: UnconfirmedCreation | undefined
		pending = true
		message = ''
		try {
			if (!row.id) {
				if (replay) {
					const supported = await api.creationReceipts(owner, true)
					if (!active() || recoveries.get('pending') !== old) return
					if (!supported) {
						recoveries.set('pending', { ...old, stop: 'unsupported' })
						return
					}
					if (creationTimeRemaining(old.window) <= 0) {
						retryExpired = true
						return
					}
					sent = old
				} else {
					const supported = await api.creationReceipts(owner, false).catch(() => false)
					now = Date.now()
					if (!active() || expired || blocked) return
					sent = {
						key: supported ? creationKey() : undefined,
						window: startCreationWindow(),
						payload,
						title: body.title ?? d.title.trim(),
						draft: $state.snapshot(d),
					}
				}
			}
			const submitted = sent ? (JSON.parse(sent.payload) as AutomationSpecWritable) : body
			const item = sent?.key
				? await api.createWithReceipt(owner, submitted, sent.key)
				: await api.save(owner, submitted, row)
			if (!active()) return
			if (sent) recoveries.delete('pending')
			pending = false
			saved(item)
		} catch (e) {
			if (!active()) return
			const status = e instanceof Failure ? e.status : 0
			const changed = e instanceof Failure && status === 409 && e.detail === 'automation_creation_changed'
			const ambiguous = !status || status === 408 || status === 429 || status >= 500
			if (sent?.key && (status === 404 || status === 405)) {
				void api.refreshCreationCapabilities(owner)
				if (replay) recoveries.set('pending', { ...sent, stop: 'unsupported' })
				else {
					message = zh
						? '当前服务未接受保存请求，草稿已保留。请重新保存。'
						: 'This server did not accept the save. Your draft is still here. Save again to continue.'
				}
			} else if (sent && (ambiguous || changed)) {
				recoveries.set('pending', changed ? { ...sent, stop: 'changed' } : sent)
				review = undefined
				separate = false
			} else message = api.error(e, zh)
		} finally {
			pending = false
		}
	}
	async function checkSchedules() {
		const attempt = recovery
		if (!attempt || pending || !active()) return
		pending = true
		message = ''
		review = undefined
		separate = false
		try {
			const signal = AbortSignal.any([owner.signal, life.signal])
			const result = await api.list(owner, 1, attempt.title).queryFn({ signal })
			if (active() && recoveries.get('pending') === attempt)
				review = { rows: result.items ?? [], total: result.total ?? 0 }
		} catch {
			if (active())
				message = zh ? '未能读取计划列表，草稿已保留。' : 'Could not load schedules. Your draft is still here.'
		} finally {
			pending = false
		}
	}
	function prepareSeparate() {
		if (!recovery || !review || pending) return
		separate = window.confirm(
			zh
				? '原计划可能已保存。确认准备另建一份计划？'
				: 'The original may have been saved. Prepare a separate schedule?',
		)
	}
	function closeReviewed() {
		if (!review || pending || !active()) return
		if (!window.confirm(zh ? '确认关闭并丢弃这份草稿？' : 'Close and discard this draft?')) return
		recoveries.delete('pending')
		cancel()
	}
</script>

<Modal
	title={row.id ? (zh ? '编辑计划' : 'Edit schedule') : zh ? '新建计划' : 'New schedule'}
	kicker="AT / PROGRAM"
	{lang}
	close={() => {
		if (leave()) cancel()
	}}
	locked={pending}
	wide
>
	<fieldset disabled={pending}>
		<div class="type">
			<button aria-pressed={!agent} onclick={() => (d.kind = 'reminder')} data-reminder>
				{zh ? '站内提醒' : 'Reminder'}
			</button>
			<button aria-pressed={agent} onclick={() => (d.kind = 'agent')} data-agent>
				{zh ? '阿罗娜执行' : 'Arona task'}
			</button>
		</div>
		<label class="field">
			{zh ? '计划名称' : 'Schedule name'}<input
				data-title
				maxlength="120"
				bind:value={d.title}
				placeholder={zh ? '例如，周五例会' : 'e.g. Friday check-in'}
			/>
		</label>
		<label class="field">
			{agent
				? zh
					? '要交给阿罗娜的指令'
					: 'Instructions for Arona'
				: zh
					? '提醒内容 · 不调用模型'
					: 'Reminder · no model usage'}<textarea data-prompt rows="3" maxlength="12000" bind:value={d.prompt}
			></textarea>
		</label>
		<div class="pair">
			<label class="field">
				{zh ? '重复方式' : 'Frequency'}<select data-kind bind:value={d.schedule}>
					{#each kinds as k}<option value={k}>{frequency(k, zh)}</option>{/each}
				</select>
			</label>
			<label class="field">
				{zh ? '计划时区' : 'Time zone'}<input
					data-zone
					list="plan-zones"
					bind:value={d.zone}
					aria-invalid={!validZone(d.zone)}
					onblur={() => (d.zone = d.zone.trim())}
					maxlength="80"
				/>
			</label>
			<datalist id="plan-zones">
				<option value="UTC"></option>{#each zones as z}<option value={z}></option>{/each}
			</datalist>
		</div>
		{#if d.schedule === 'once'}
			<label class="field">
				{zh ? '当地日期和时间' : 'Local date & time'}<input
					data-once
					type="datetime-local"
					bind:value={d.when}
				/>
			</label>
			{#if resolved?.kind === 'ambiguous'}
				<label class="field">
					{zh ? '当地时间重复出现，选择执行时刻' : 'This local time occurs twice'}<select bind:value={d.fold}>
						{#each resolved.instants as instant, i}<option value={i}>
								{i + 1} · {calendarTimeLabel(instant, d.zone, 'en-GB', false, true)}
							</option>{/each}
					</select>
				</label>
			{/if}
		{:else if d.schedule === 'interval'}
			<label class="field">
				{zh ? '间隔分钟数 · 1 至 525600' : 'Interval in minutes · 1–525600'}<input
					type="number"
					min="1"
					max="525600"
					bind:value={d.interval}
				/>
			</label>
		{:else}
			<div class="pair">
				{#if d.schedule === 'yearly'}<label class="field">
						{zh ? '月份' : 'Month'}<input type="number" min="1" max="12" bind:value={d.month} />
					</label>{/if}
				{#if d.schedule === 'monthly' || d.schedule === 'yearly'}<label class="field">
						{zh ? '几号' : 'Day'}<input type="number" min="1" max="31" bind:value={d.day} />
					</label>{/if}
				<label class="field">
					{zh ? '当地时间' : 'Local time'}<input type="time" data-time bind:value={d.time} />
				</label>
			</div>
			{#if d.schedule === 'weekly'}
				<div class="week" role="group" aria-label={zh ? '每周执行日' : 'Days of the week'}>
					{#each week as n}<button
							aria-pressed={d.days.includes(n)}
							data-day={n}
							onclick={() => (d.days = d.days.includes(n) ? d.days.filter((v) => v !== n) : [...d.days, n])}
						>
							{day(n, zh)}
						</button>{/each}
				</div>
			{/if}
			{#if ['monthly', 'yearly'].includes(d.schedule) && d.day >= 29}<small class="hint">
					{zh ? '当月不存在这个日期时跳过。' : 'Months without this day are skipped.'}
				</small>{/if}
		{/if}
		{#if !validZone(d.zone)}
			<p class="notice critical" role="alert">
				{zh ? '请选择有效的时区，例如 Asia/Shanghai。' : 'Choose a valid time zone, such as Asia/Shanghai.'}
			</p>
		{:else if expired || resolved?.kind === 'invalid'}
			<p class="notice critical" role="alert">
				{zh ? '请指定该时区内有效的未来时间。' : 'Choose a valid future time in this zone.'}
			</p>
		{:else if d.schedule === 'weekly' && !d.days.length}
			<p class="notice critical" role="alert">
				{zh ? '请至少选择一周中的一天。' : 'Choose at least one day of the week.'}
			</p>
		{:else if rule}
			<div class="preview" role="status">
				<span>{describe({ schedule: rule, timezone: d.zone }, zh)} · {d.zone}</span>
				{#if !d.enabled}
					<strong>{zh ? '仅保存计划，暂停定时执行。' : 'Save paused without scheduling a run.'}</strong>
				{:else if next}
					<strong>
						{zh ? '预计下次执行' : 'Estimated next run'}
						<time datetime={next}>{stamp(next, d.zone, zh, true)}</time>
					</strong>
					<small>
						{zh ? '以保存后服务器显示的时间为准。' : 'The server confirms the time after saving.'}
					</small>
				{:else}
					<strong>{zh ? '本次计划已结束。' : 'This schedule has ended.'}</strong>
				{/if}
			</div>
		{/if}
		{#if agent}
			<hr />
			<label class="field">
				{zh ? '模型连接' : 'Model connection'}<select bind:value={o.connection_id}>
					<option value="">
						{zh ? '跟随阿罗娜默认连接' : 'Follow Arona default'} · {models.find(
							(m) => m.id === config.data?.assistant,
						)?.name ?? '—'}
					</option>
					{#if o.connection_id && !model}<option value={o.connection_id} disabled>
							{zh ? '已不可用' : 'Unavailable'}
						</option>{/if}
					{#each models as m}<option value={m.id} disabled={!m.allowed}>
							{m.name}{m.shared ? ' · ' + m.shared : ''}{m.allowed
								? ''
								: zh
									? ' · 禁止自动化'
									: ' · Chat only'}
						</option>{/each}
				</select>
			</label>
			{#if config.isPending}<p class="hint">{zh ? '加载模型连接…' : 'Loading connections…'}</p>
			{:else if config.isError}
				<p class="notice critical" role="alert">
					{zh ? '模型连接读取失败。' : 'Could not load model connections.'}
					<button class="action" onclick={() => config.refetch()}>{localize('sharing.retry', zh ? '重试' : 'Retry')}</button>
				</p>
			{:else if !model?.allowed}<p class="notice">
					{zh
						? '请先在模型设置中添加连接，或请共享者允许自动化。你也可以先暂停计划再保存。'
						: 'Add a model or request automation access. You can save the schedule paused.'}
					<button class="action frame" onclick={() => nav.go('/user/settings/ai')}>
						{zh ? '模型设置' : 'Models'}
					</button>
				</p>{/if}
			<div class="scope">
				<button class="action frame" onclick={() => (profiles = true)}>
					{zh ? '选择或调整场景模板' : 'Choose or edit a scenario'}
				</button>
				<b>{o.mode === 'write' ? (zh ? '可修改' : 'Can write') : localize('project.share.permission.read', zh ? '只读' : 'Read only')}</b>
			</div>
			<Scope options={o} {projects} {zh} />
			<label class="field">
				{zh ? '上下文项目 · 仅作参考' : 'Context project · reference only'}<select bind:value={o.project_id}>
					<option value={0}>
						{zh ? '无指定项目' : 'No specific project'}
					</option>{#if o.project_id && !context}<option value={o.project_id} disabled>
							#{o.project_id} · {zh ? '不可用' : 'Unavailable'}
						</option>{/if}{#each projects as p}<option value={p.id}>{p.title}</option>{/each}
				</select>
			</label>
			<McpPicker
				{zh}
				{session}
				automation
				selected={o.mcp_server_ids}
				change={(ids) => (o.mcp_server_ids = ids)}
				settings={() => nav.go('/user/settings/ai')}
			/>
			{#if missing && !services.isPending}
				<p class="notice critical" role="alert">
					{zh
						? '所选 MCP 连接不可用，请检查外接工具或暂停计划。'
						: 'Check unavailable MCP servers or save this schedule paused.'}
				</p>
			{/if}
			{#if o.project_id && !context}
				<p class="notice critical" role="alert">
					{zh
						? '上下文项目不可用，请重新选择或暂停计划。'
						: 'Select an available context project or save paused.'}
				</p>
			{/if}
			{#if o.search_mode === 'required' && !model?.search}<p class="hint critical">
					{zh ? '模板要求联网，请选择支持搜索的模型。' : 'This scenario requires a model with web search.'}
				</p>{/if}
			<label class="field">
				{zh ? '总执行上限（秒） · 60 到 86400' : 'Total runtime (s) · 60–86400'}<input
					type="number"
					min="60"
					max="86400"
					bind:value={d.runtime}
				/>
			</label>
			<div class="pair">
				<label class="check">
					<input type="checkbox" bind:checked={d.success} />{zh ? '执行成功时通知' : 'Notify on success'}
				</label><label class="check">
					<input type="checkbox" bind:checked={d.failure} />{zh ? '出错时通知' : 'Notify on failure'}
				</label>
			</div>
		{/if}
		<label class="check">
			<input data-enabled type="checkbox" bind:checked={d.enabled} />{zh
				? '启用定时执行'
				: 'Enable scheduled runs'}
		</label>
	</fieldset>
	{#if recovery}
		<section class="creation-check" aria-label={zh ? '计划保存核对' : 'Schedule save check'}>
			<p class="notice critical" role="status">
				{#if separate}
					{zh
						? '将另建一份计划。原计划仍可能已保存。'
						: 'You are preparing a separate schedule. The original may already exist.'}
				{:else if recovery.stop === 'changed'}
					{zh
						? '原计划可能已修改或删除。请先核对计划列表。'
						: 'The original schedule may have changed or been deleted. Check the schedules first.'}
				{:else if retryExpired || !recovery.key || recovery.stop === 'unsupported'}
					{zh
						? '无法安全重试原计划。请先核对计划列表。'
						: 'A safe retry is unavailable. Check the schedules first.'}
				{:else if !sameSubmission}
					{zh
						? '草稿已改动。请核对原计划，或还原原提交的内容后再重试。'
						: 'The draft has changed. Check the schedules or restore the submitted values to retry.'}
				{:else}
					{zh
						? '没有收到保存确认。可重试同一计划，草稿会保留。'
						: 'No save confirmation. You can retry the same schedule. Your draft is still here.'}
				{/if}
			</p>
			<button class="action frame" disabled={pending} onclick={checkSchedules}>
				{zh ? '核对计划列表' : 'Check schedules'}
			</button>
			{#if review}
				<p class="hint">
					{zh ? '按原计划名称查询' : 'Search for the original schedule name'}
					<strong>{recovery.title}</strong>
					<span class="digits">{review.rows.length}/{review.total}</span>
				</p>
				{#each review.rows as item (item.id)}
					<button class="action frame" disabled={pending} onclick={() => openExisting(item)}>
						{zh ? '打开' : 'Open'} {item.title} · {describe(item, zh)}
					</button>
				{/each}
				{#if !review.rows.length}
					<p class="hint">
						{zh
							? '当前没有匹配项，原提交仍可能在处理。'
							: 'There are no current matches. The original request may still be processing.'}
					</p>
				{/if}
				<div class="pair">
					<button class="action frame" disabled={pending || separate} onclick={prepareSeparate}>
						{zh ? '准备另建一份' : 'Prepare a separate schedule'}
					</button>
					<button class="action frame" disabled={pending} onclick={closeReviewed}>
						{zh ? '关闭并丢弃草稿' : 'Close and discard draft'}
					</button>
				</div>
			{/if}
		</section>
	{/if}
	{#snippet footer()}
		{#if message}<p role="alert" class="critical">{message}</p>
		{:else if d.title.trim() && d.prompt.trim() && !body}<p class="hint critical">
				{zh ? '请核对日期、时区及执行范围。' : 'Check date, zone and permissions.'}
			</p>{/if}
		<button
			class="action frame"
			disabled={pending}
			onclick={() => {
				if (leave()) cancel()
			}}
		>
			{recovery ? (zh ? '关闭并保留草稿' : 'Close and keep draft') : localize('misc.cancel', zh ? '取消' : 'Cancel')}
		</button>
		<button
			class="action highlight"
			data-save
			disabled={pending || !body || blocked || (recovery && !separate ? !canRetry : expired)}
			onclick={submit}
		>
			{pending
				? zh
					? '正在处理…'
					: 'Working…'
				: separate
					? zh
						? '另建一份计划'
						: 'Create a separate schedule'
					: recovery
						? zh
							? '重试同一计划'
							: 'Retry same schedule'
						: zh
							? '保存计划'
							: 'Save schedule'}
		</button>
	{/snippet}
</Modal>
{#if profiles}
	<Deferred
		{lang}
		title={zh ? '场景与偏好' : 'Scenarios and preferences'}
		load={() =>
			openView('conversations/ScenarioEditor', () => import('../conversations/ScenarioEditor.svelte'))}
		close={() => (profiles = false)}
	>
		{#snippet children(dialog)}<dialog.default
				{session}
				{zh}
				{nav}
				automation
				active={{ id: 'ask', options: { ...o, mcp_server_ids: [] } }}
				onapply={(p) => {
					const ids = [...o.mcp_server_ids]
					d.scenario = edit(p)
					d.scenario.options.mcp_server_ids = ids
				}}
				onclose={() => (profiles = false)}
			/>{/snippet}
	</Deferred>
{/if}

<style>
	fieldset {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 12px;
		border: 0;
		padding: 0;
		margin: 0;
		min-width: 0;
	}
	textarea {
		width: 100%;
		font: inherit;
		font-weight: 450;
		line-height: 1.55;
		border: 1px solid var(--line);
		padding: 10px;
		color: var(--ink);
		background: var(--surface);
		min-height: 84px;
		resize: vertical;
	}
	.pair {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(150px, 100%), 1fr));
		gap: 10px;
	}
	.scope {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	.creation-check {
		display: grid;
		gap: 8px;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.creation-check button {
		white-space: normal;
	}
	.preview {
		display: grid;
		gap: 4px;
		padding: 10px 12px;
		background: var(--paper);
		border-inline-start: 3px solid var(--blue);
		line-height: 1.5;
	}
	.preview span,
	.preview small {
		color: var(--muted);
		font-size: 0.81rem;
	}
	.preview time {
		font-variant-numeric: tabular-nums;
	}
	.type,
	.week {
		display: grid;
		grid-auto-flow: column;
		grid-auto-columns: minmax(0, 1fr);
		gap: 3px;
	}
	.type button,
	.week button {
		min-height: 40px;
		padding: 4px 0;
		background: var(--paper);
		font-weight: 600;
	}
	button[aria-pressed='true'] {
		background: var(--ink);
		color: var(--surface);
		box-shadow: inset 0 -3px var(--accent);
	}
	hr {
		margin: 0;
		border: 0;
		border-top: 1px dashed var(--line);
	}
	@media (max-width: 540px) {
		.type button,
		.week button {
			min-height: 44px;
		}
		.pair {
			grid-template-columns: minmax(0, 1fr);
		}
		@media (width < 24rem) {
			.week {
				grid-auto-flow: row;
				grid-template-columns: repeat(4, minmax(0, 1fr));
			}
		}
		textarea {
			font-size: 1rem;
		}
		.week {
			gap: 1px;
			font-size: 0.77rem;
		}
	}
</style>
