<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import type { AssistantOptions, Project } from '@sdk/types.gen'
	let { options: o, projects, zh }: { options: AssistantOptions; projects: Project[]; zh: boolean } = $props()
	let write = $derived(o.mode === 'write')
	let restricted = $derived(o.write_project_ids ?? [])
	let servers = $derived(o.mcp_server_ids?.length ?? 0)
	let modules = $derived([
		[zh ? '项目与任务' : 'Projects & tasks', o.tool_modules?.project_tasks ?? 'write'],
		[zh ? '笔记与协作' : 'Notes & collaboration', o.tool_modules?.notes ?? 'off'],
		[zh ? '星图' : 'Compass', o.tool_modules?.compass ?? 'off'],
	] as const)
	let policy = $derived({
		review: zh ? '逐项审核，每次修改前等待确认。' : 'Review each change before it runs.',
		smart: zh ? '智能审核，批量及敏感修改需确认。' : 'Smart review asks about batches and sensitive changes.',
		auto: zh ? '自动处理，敏感修改仍需确认。' : 'Automatic processing still asks about sensitive changes.',
		unattended: zh
			? '无人值守。授权范围内的修改可直接执行，无需逐次确认。'
			: 'Unattended. Permitted changes can run without individual approval.',
	})
</script>

<section class="scope" aria-label={zh ? '工具范围' : 'Tool access'}>
	<div class="limits">
		{#each modules as [name, mode]}
			<span>
				{name}
				<b class={{ writable: write && mode === 'write' }}>
					{mode === 'off'
						? zh
							? '关闭'
							: 'Off'
						: write && mode === 'write'
							? zh
								? '读写'
								: 'Write'
							: localize('project.share.permission.read', zh
								? '只读'
								: 'Read only')}
				</b>
			</span>
		{/each}
		<span>MCP <b>{servers}</b></span>
		<span>
			{zh ? '联网搜索' : 'Web search'}
			<b>
				{o.search_mode === 'required'
					? zh
						? '必须'
						: 'Required'
					: o.search_mode === 'off'
						? zh
							? '关闭'
							: 'Off'
						: zh
							? '自动'
							: 'Auto'}
			</b>
		</span>
	</div>
	{#if write}
		<p class={{ writable: o.approval === 'unattended' }}>
			{policy[o.approval ?? 'smart']}
			{#if o.allow_delete}
				{zh
					? '已开启任务和笔记删除工具，仍受模块和账户权限限制。'
					: 'Task and note deletion is enabled within module and account permissions.'}
			{/if}
		</p>
		{#if modules[0][1] === 'write'}
			<p>
				{#if restricted.length}
					{zh ? '仅可修改以下项目' : 'Writable projects'} ·
					{#each restricted as id, i}
						{#if i}
							·
						{/if}<bdi>{projects.find((p) => p.id === id)?.title ?? '#' + id}</bdi>
					{/each}
				{:else}
					{zh
						? '可修改你有权限写入的所有项目。上下文项目仅供参考。'
						: 'All projects you can edit are in scope. The context project is only a reference.'}
				{/if}
			</p>
		{/if}
	{/if}
	{#if servers}
		<p>
			{zh ? '工具参数会发往选中的外部服务。' : 'Tool arguments go to the selected external services.'}
			{#if write && restricted.length}
				{zh ? '限定项目时禁止 MCP 写入。' : 'Project restrictions block MCP writes.'}
			{:else if write}
				{zh ? '外部写入还需连接本身允许。' : 'External writes also require server permission.'}
			{/if}
		</p>
	{/if}
</section>

<style>
	.scope {
		display: grid;
		gap: 6px;
		font-size: 0.83rem;
		line-height: 1.55;
		color: var(--muted);
	}
	.limits {
		display: flex;
		flex-wrap: wrap;
		gap: 6px 16px;
		border-block: 1px solid var(--line);
		padding-block: 9px;
	}
	b {
		margin-inline-start: 4px;
		color: var(--ink);
	}
	.writable {
		font-weight: 680;
		color: var(--warn);
	}
	p {
		margin: 0;
	}
</style>
