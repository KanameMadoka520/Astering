<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import type { McpConnection } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import { mcpQuery } from './mcp'
	import type { Revisions } from './precondition'
	let {
		session,
		zh,
		automation = false,
		selected,
		stamps,
		change,
		settings,
	}: {
		session: Session
		zh: boolean
		automation?: boolean
		selected: string[]
		stamps?: Revisions
		change: (ids: string[], source: McpConnection[]) => void
		settings: () => void
	} = $props()
	let expanded = $state(false)
	let trigger = $state<HTMLButtonElement>()
	const source = createQuery(() => mcpQuery(session, expanded || selected.length > 0))
	let missing = $derived(
		selected.filter((id) => !source.data?.connections?.some((c) => c.id === id && c.enabled && c.has_key)),
	)
	export function dismiss() {
		if (!expanded) return false
		expanded = false
		trigger?.focus({ preventScroll: true })
		return true
	}
</script>

<section class="ar-remote">
	<button class="action" bind:this={trigger} data-mcp-pick aria-expanded={expanded} onclick={() => (expanded = !expanded)}>
		{zh ? '外接工具' : 'External tools'} · MCP {selected.length ? '· ' + selected.length : ''}
	</button>
	{#if expanded}
		<small>
			{automation
				? zh
					? '仅对本计划生效。外部操作会把调用参数发送给选定的服务。'
					: 'For this schedule only. Tool arguments are sent to the selected service.'
				: zh
					? '仅给当前会话选择服务。外部操作会把调用参数发送给所选服务。'
					: 'Choose servers for this conversation. Tool arguments are sent to the selected service.'}
		</small>
		{#if source.isError}
			<button class="action" onclick={() => source.refetch()}>
				{zh ? '读取失败，重试' : 'Could not load. Retry'}
			</button>
		{:else if source.isPending}<small>{zh ? '正在读取连接…' : 'Loading connections…'}</small>
		{:else}
			{#each source.data?.connections ?? [] as c (c.id)}
				{const used = $derived(selected.includes(c.id!))}
				{const changed = $derived(
					used && stamps?.some(([id, revision]) => id === c.id && revision !== c.revision),
				)}
				<label class="ar-delegate">
					<input
						type="checkbox"
						checked={used}
						disabled={!used && (!c.enabled || !c.has_key)}
						onchange={(e) =>
							change(
								e.currentTarget.checked ? [...selected, c.id!] : selected.filter((s) => s !== c.id),
								source.data?.connections ?? [],
							)}
					/>
					<span>
						{c.name} · {!c.enabled || !c.has_key
							? zh
								? '未启用'
								: 'Disabled'
							: c.allow_write
								? zh
									? '允许写入'
									: 'Writes allowed'
								: localize('project.share.permission.read', zh
									? '只读'
									: 'Read only')}
					</span>
				</label>
				{#if changed}
					<small class="ar-warning" role="alert" data-changed-mcp>
						{zh
							? '连接已更改。请核对连接后取消勾选，再重新选择。'
							: 'Server settings changed. Review the server, then deselect and select it again.'}
					</small>
				{/if}
			{/each}
			{#if missing.length}<small role="alert">
					{zh ? '所选连接已失效。' : 'Selected servers unavailable.'}
				</small>{/if}
		{/if}
		{#if selected.length}<button class="action" onclick={() => change([], [])}>
				{zh ? '全部取消' : 'Clear selection'}
			</button>{/if}
		<button class="action" onclick={settings}>{zh ? '管理个人连接' : 'Manage servers'}</button>
	{/if}
</section>

<style>
	.ar-remote {
		display: grid;
		gap: 8px;
		overflow-wrap: anywhere;
		min-width: 0;
	}
</style>
