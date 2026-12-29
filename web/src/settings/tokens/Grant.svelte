<script lang="ts">
	import { localize } from '../../i18n/messages.svelte'
	import { untrack } from 'svelte'
	import { Search, ShieldCheck } from '@lucide/svelte'
	import type { Lang } from '../../board/types'
	import type { Clock } from '../../views/schedule'
	import type { ApiTokenWritable } from '@sdk/types.gen'
	import { grant, mcpTemplates, access, type McpCatalog } from './mcp'
	import { hint, preset, templates, permissions, expiry, type Choice } from './model'
	let {
		lang,
		rows,
		mcp,
		suggested,
		titleHint,
		clock,
		review,
	}: {
		lang: Lang
		rows: Choice[]
		mcp?: McpCatalog
		suggested: string
		titleHint: string
		clock: Clock
		review: (draft: ApiTokenWritable) => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let durations = $derived([
		{ value: '30', label: localize('user.settings.apiTokens.30d', zh ? '30 天' : '30 days') },
		{ value: '60', label: localize('user.settings.apiTokens.60d', zh ? '60 天' : '60 days') },
		{ value: '90', label: localize('user.settings.apiTokens.90d', zh ? '90 天' : '90 days') },
	])
	const initial = untrack(() =>
		mcp ? { selected: grant('typed', mcp.presets, rows), unknown: 0 } : hint(suggested, rows),
	)
	let title = $state(untrack(() => titleHint.slice(0, 255)))
	let selected = $state(initial.selected),
		search = $state(''),
		days = $state('30'),
		problem = $state(false)
	let custom = $state(untrack(() => clock.local(expiry(clock, '30', '')).slice(0, 16)))
	let term = $derived(search.trim().toLowerCase())
	let groups = $derived.by(() => {
		const by = new Map<string, Choice[]>()
		for (const row of rows) {
			if (term && !(row.method + ' ' + row.path + ' ' + row.key).toLowerCase().includes(term)) continue
			const values = by.get(row.group) ?? []
			values.push(row)
			by.set(row.group, values)
		}
		return [...by]
	})
	let labels = $derived({
		readOnly: localize('user.settings.apiTokens.presets.readOnly', zh ? '只读' : 'Read only'),
		tasks: localize('user.settings.apiTokens.presets.tasks', zh ? '任务管理' : 'Manage tasks'),
		projects: localize('user.settings.apiTokens.presets.projects', zh ? '项目管理' : 'Manage projects'),
		feed: zh ? '通知订阅' : 'Feed only',
		fullAccess: localize('user.settings.apiTokens.presets.fullAccess', zh ? '全部权限' : 'All access'),
		none: zh ? '清除' : 'Clear',
	})
	let writes = $derived(
		rows.filter((r) => r.key !== access && selected.includes(r.key) && !['GET', 'HEAD'].includes(r.method))
			.length,
	)
	function toggle(items: Choice[], checked: boolean) {
		const values = new Set(selected)
		for (const row of items)
			if (checked) values.add(row.key)
			else values.delete(row.key)
		if (mcp) values.add(access)
		selected = [...values]
	}
	function submit() {
		const expires_at = expiry(clock, days, custom)
		problem = !expires_at
		if (expires_at && title.trim() && selected.length)
			review({ title: title.trim(), expires_at, permissions: permissions(rows, selected) })
	}
</script>

<form
	onsubmit={(e) => {
		e.preventDefault()
		submit()
	}}
>
	<div class="fields">
		<label>
			{localize('user.settings.apiTokens.attributes.title', zh ? '令牌名称' : 'Token title')}<input
				maxlength={255}
				required
				bind:value={title}
				autocomplete="off"
				placeholder={zh ? '例如 个人阅读器' : 'Personal feed reader'}
			/>
		</label>
		<label>
			{zh ? '有效期' : 'Expires in'}
			<select bind:value={days} onchange={() => (problem = false)}>
				{#each durations as duration}<option value={duration.value}>{duration.label}</option>{/each}<option
					value="custom"
				>
					{zh ? '自定义时间' : 'Custom date'}
				</option>
			</select>
		</label>
	</div>
	{#if days === 'custom'}<label>
			{localize('user.settings.apiTokens.attributes.expiresAt', zh ? '到期时间' : 'Expiry date')} · {clock.zone}<input
				type="datetime-local"
				required
				bind:value={custom}
				oninput={() => (problem = false)}
			/>
		</label>{/if}
	{#if problem}<p role="alert">
			{zh ? '请选择唯一且晚于现在的到期时间。' : 'Choose a unique future expiry time.'}
		</p>{/if}
	{#if suggested}<p class="note">
			{zh ? '权限来自打开此页的链接，请逐项核对。' : 'A link preselected these permissions. Review each one.'}
			{#if initial.unknown}{zh ? '忽略了不受支持的请求项。' : 'Unsupported scopes were ignored.'}{/if}
		</p>{/if}
	<h3>
		{localize('user.settings.apiTokens.attributes.permissions', zh ? '选择权限' : 'Select permissions')}
	</h3>
	<p>
		{zh
			? '每个预设会替换当前选择。令牌仍受账户的实际项目权限约束。'
			: 'Presets replace the current selection. Account access still applies.'}
	</p>
	<div class="templates">
		{#if mcp}
			{#each mcpTemplates as key, i}<button
					type="button"
					class="action frame"
					onclick={() => mcp && (selected = grant(key, mcp.presets, rows))}
				>
					{zh
						? ['只读', '常用工具', '全部可用权限', '仅连接'][i]
						: ['Read only', 'Common tools', 'Full access', 'Connection only'][i]}
				</button>{/each}
		{:else}
			{#each templates as key}<button
					type="button"
					class="action frame"
					onclick={() => (selected = preset(key, rows))}
				>
					{labels[key]}
				</button>{/each}{/if}
	</div>
	{#if mcp}
		<p class="note">
			{zh
				? '已保留 MCP 接入权限。要调用具体工具，还需要对应的操作权限。请逐项核对。'
				: 'MCP access is required. Review the additional permissions for each action.'}
		</p>{/if}
	<label class="find">
		<Search size={16} /><input
			aria-label={zh ? '筛选权限' : 'Filter permissions'}
			placeholder={zh ? '输入操作、分组或路径' : 'Action, group or route'}
			type="search"
			bind:value={search}
		/>
	</label>
	<div class="scopes">
		{#each groups as [group, items] (group)}
			{const count = $derived(items.filter((i) => selected.includes(i.key)).length)}
			<details open={!!term || initial.selected.some((key) => key.startsWith(group + ':'))}>
				<summary>{group}<strong>{count} / {items.length}</strong></summary>
				<label class="permission all">
					<input
						type="checkbox"
						disabled={!!mcp && items.every((r) => r.key === access)}
						checked={count === items.length}
						indeterminate={count > 0 && count < items.length}
						onchange={(e) => toggle(items, e.currentTarget.checked)}
					/>
					{zh ? '选择本组显示的全部操作' : 'All visible scopes in this group'}
				</label>
				{#each items as item (item.key)}
					<label class="permission">
						<input
							type="checkbox"
							value={item.key}
							aria-label={item.key}
							disabled={!!mcp && item.key === access}
							checked={selected.includes(item.key)}
							onchange={(e) => toggle([item], e.currentTarget.checked)}
						/>
						<span>{item.name}<code><b>{item.method}</b> {item.path}</code></span>
					</label>
				{/each}
			</details>
		{:else}<p>{zh ? '没有匹配的权限。' : 'No scopes match.'}</p>{/each}
	</div>
	<footer>
		<span>
			{zh
				? '已选 ' + selected.length + ' 项，含 ' + writes + ' 个写入操作'
				: selected.length + ' selected, ' + writes + ' write actions'}
		</span>
		<button class="action solid" disabled={!title.trim() || !selected.length}>
			<ShieldCheck size={16} />{zh ? '核对授权' : 'Review permissions'}
		</button>
	</footer>
</form>

<style>
	form {
		display: grid;
		min-width: 0;
		gap: 12px;
	}
	h3,
	p {
		margin: 0;
	}
	.fields {
		display: grid;
		grid-template-columns: 1fr 0.65fr;
		gap: 8px;
	}
	.templates,
	.find,
	footer {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	.find {
		flex-wrap: nowrap;
	}
	.templates button {
		font-size: 0.84rem;
		padding: 6px 10px;
	}
	.permission {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 8px;
		min-height: 44px;
		cursor: pointer;
		border-bottom: 1px solid var(--line);
		margin: 0;
	}
	.permission:hover,
	.note {
		background: var(--paper);
	}
	.permission.all {
		font-weight: 620;
	}
	input[type='checkbox'] {
		width: 17px;
		height: 17px;
		flex: none;
		accent-color: var(--blue);
	}
	.scopes {
		max-height: min(26rem, 43dvh);
		overflow: auto;
		border: 1px solid var(--line);
		overscroll-behavior: contain;
	}
	summary {
		font-family: monospace;
		font-size: 0.95rem;
		background: var(--paper);
		padding: 10px;
		border-bottom: 1px solid var(--line);
		cursor: pointer;
	}
	summary strong {
		float: right;
	}
	code {
		display: block;
		color: var(--muted);
		font-size: 0.77rem;
	}
	footer {
		position: sticky;
		bottom: 0;
		background: var(--surface);
		padding-block: 8px;
		border-top: 2px solid var(--ink);
		justify-content: space-between;
	}
	@media (max-width: 450px) {
		.fields {
			grid-template-columns: 1fr;
		}
	}
</style>
