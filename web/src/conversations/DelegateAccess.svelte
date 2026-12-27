<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import type { Session } from '../core/session'
	import { canRead, noChildren, type ChildAccess, type ChildGrant, type SourceImage } from './delegation'
	import type { Revisions } from './precondition'
	import { mcpQuery } from './mcp'
	let {
		session,
		zh,
		vision,
		images,
		stamps,
		stamp,
		grant,
		disabled,
		stale,
		drafts,
		change,
	}: {
		session: Session
		zh: boolean
		vision: boolean
		images: Map<string, SourceImage>
		stamps: Revisions
		stamp: string
		grant?: ChildGrant
		disabled: boolean
		stale: boolean
		drafts: string[]
		change: (grant?: ChildGrant) => void
	} = $props()
	const servers = createQuery(() => mcpQuery(session, stamps.length > 0))
	let scope = $derived(grant?.scope ?? noChildren())
	let all = $derived(new Set([...drafts, ...scope.image_ids]).size)
	let options = $derived((servers.data?.connections ?? []).filter((c) => stamps.some(([id]) => c.id === id)))
	let cap = $state(12)
	let query = $state('')
	let matches = $derived(
		[...images.values()].filter(
			({ file }) => file.name?.toLowerCase().includes(query.trim().toLowerCase()) || !query.trim(),
		),
	)
	function select(type: keyof ChildAccess, id: string, checked: boolean) {
		if (disabled || stale) return
		const next = {
			...scope,
			[type]: checked ? [...new Set([...scope[type], id])] : scope[type].filter((value) => value !== id),
		}
		change(next.image_ids.length || next.mcp_server_ids.length ? { stamp, scope: next } : undefined)
	}
</script>

<section class="ar-access" data-child-access>
	<p>
		{zh
			? '最多 4 个子代理，共用本轮模型。它们只能读取你已开启的模块，不能写入或继续委派。可按本轮设置联网搜索。'
			: 'Up to four subagents use this model. They may read enabled modules and use search per this turn’s settings. They cannot write or delegate.'}
	</p>
	{#if stale}
		<p class="ar-warning" role="alert">
			{zh
				? '模型、授权或图片已变化。请先清除本轮选择，再按需授权。'
				: 'Model, permissions or images changed. Clear the selection and grant access again.'}
		</p>
	{:else}
		<p>
			{zh ? '本轮额外授权' : 'Extra access this turn'} · MCP × {scope.mcp_server_ids.length} · {zh
				? '图片'
				: 'Images'} × {scope.image_ids.length}
		</p>
		<small>
			{zh
				? '主对话可以传达任务所需的文字。勾选的图片会交给本轮所有子代理，MCP 调用参数会发往外部服务。发送后授权不会沿用到下一轮。'
				: 'The parent may pass text for the assignment. All subagents receive selected images. MCP call arguments go to external services. Grants reset after sending.'}
		</small>
		{#if stamps.length}
			<details open>
				<summary>{zh ? '只读外接工具' : 'Read-only MCP'}</summary>
				{#each options as c (c.id)}
					{const allowed = $derived(canRead(c, stamps))}
					<label class="ar-delegate">
						<input
							type="checkbox"
							data-child-server
							disabled={disabled || !allowed || servers.isError}
							checked={scope.mcp_server_ids.includes(c.id!)}
							onchange={(e) => select('mcp_server_ids', c.id!, e.currentTarget.checked)}
						/>
						<span>
							{c.name} · {allowed
								? zh
									? '仅限已标为只读的工具'
									: 'Approved read tools only'
								: zh
									? '无可授权的只读工具'
									: 'No eligible read tools'}
						</span>
					</label>
				{/each}
				{#if servers.isError || options.length < stamps.length}
					<small>{zh ? '请先在外接工具中检查连接。' : 'Check your selection in External tools first.'}</small>
				{/if}
			</details>
		{/if}
		{#if images.size}
			<details open>
				<summary>{zh ? '可共享图片' : 'Images to share'}</summary>
				{#if vision}
					<small>
						{zh
							? '选择历史图片后会一并引用到本轮，不会再次上传。'
							: 'Earlier images are attached by reference without uploading again.'}
					</small>
					{#if images.size > 12}
						<input
							type="search"
							aria-label={zh ? '按文件名筛选' : 'Filter by filename'}
							placeholder={zh ? '按文件名筛选' : 'Filter by filename'}
							bind:value={query}
							oninput={() => (cap = 12)}
						/>
					{/if}
					<div class="ar-access-list">
						{#each matches.slice(0, cap) as { file, turn } (file.id)}
							{const chosen = $derived(scope.image_ids.includes(file.id!))}
							<label class="ar-delegate">
								<input
									type="checkbox"
									data-child-image
									checked={chosen}
									disabled={disabled || (!chosen && turn > 0 && all >= 16)}
									onchange={(e) => select('image_ids', file.id!, e.currentTarget.checked)}
								/>
								<span>
									{file.name}
									<small>
										{turn ? (zh ? '第 ' + turn + ' 轮' : 'Turn ' + turn) : zh ? '待发送' : 'Draft'} · {file.id?.slice(
											0,
											8,
										)}
									</small>
								</span>
							</label>
						{:else}
							<small>{zh ? '没有匹配图片。' : 'No matching images.'}</small>
						{/each}
						{#if matches.length > cap}
							<button class="action" onclick={() => (cap += 12)}>{zh ? '加载更多' : 'Show more'}</button>
						{/if}
					</div>
					{#if all >= 16}<small>
							{zh ? '本轮最多附加 16 个文件。' : 'You can attach up to 16 files per turn.'}
						</small>{/if}
				{:else}
					<small>{zh ? '请先选择支持图片的模型。' : 'Choose a vision model first.'}</small>
				{/if}
			</details>
		{/if}
	{/if}
	{#if grant}
		<button class="action" data-child-reset {disabled} onclick={() => change()}>
			{zh ? '清除本轮额外授权' : 'Clear extra access'}
		</button>
	{/if}
</section>

<style>
	.ar-access {
		display: grid;
		min-width: 0;
		gap: 7px;
		border-inline-start: 3px solid var(--ink);
		padding-inline-start: 10px;
		overflow-wrap: anywhere;
	}
	.ar-access p {
		margin: 0;
	}
	.ar-access label {
		min-width: 0;
		min-height: 44px;
		align-items: center;
	}
	.ar-access label span {
		min-width: 0;
		display: grid;
		gap: 2px;
	}
	.ar-access-list {
		max-height: min(192px, 35dvh);
		overflow: auto;
	}
	.ar-access summary {
		cursor: pointer;
		font-weight: 650;
		min-height: 40px;
		line-height: 1.55;
		padding-block: 6px;
	}
</style>
