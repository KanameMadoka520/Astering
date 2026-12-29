<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { Pencil, Plus, RefreshCw, Trash2, X } from '@lucide/svelte'
	import { SvelteMap } from 'svelte/reactivity'
	import { Failure, type Session } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import type { McpConnection, McpConnectionWritable, McpTestResult, McpSettings } from '@sdk/types.gen'
	import { canDiscardConnection, connectionDraft, modal, explain, privateAddress } from './model-settings'
	import { mcpQuery, writableMcp, wallos, saveMcp, testMcp } from './mcp'
	let { session, zh, nav }: { session: Session; zh: boolean; nav: Navigation } = $props()
	const source = createQuery(() => mcpQuery(session))
	let saved = $state.raw<McpSettings>()
	let prev = $state.raw<McpConnection>()
	let form = $state<McpConnectionWritable>()
	let removing = $state(false)
	let keeping = $state(false)
	let reading = $state('')
	let initial = $state('')
	let dirty = $derived(!!form && !removing && connectionDraft(form, reading) !== initial)
	const drafts = new SvelteMap<
		string,
		{ form: McpConnectionWritable; previous?: McpConnection; reading: string; initial: string }
	>()
	function leave(physical: boolean) {
		return !busy && canDiscardConnection(dirty, zh, physical)
	}
	function dismiss() {
		if (keeping) {
			keeping = false
			return
		}
		if (leave(false)) close()
	}
	$effect(() => {
		if (form) return nav.guard(leave)
	})
	let evidence = $state.raw<McpTestResult>()
	let busy = $state(''),
		error = $state(''),
		notice = $state('')
	let conflict = $state<'refresh' | 'changed'>()
	let entries = $derived(source.data?.connections ?? [])
	let changed = $derived(
		!!prev && (prev.url !== form?.url || prev.transport !== form?.transport || prev.preset !== form?.preset),
	)
	let curated = $derived(form?.preset === 'wallos' && form.url === wallos)
	let trusted = $derived([...new Set(reading.split(/[\s,，]+/).filter(Boolean))])
	let needsKey = $derived(changed || !prev?.has_key)
	let stale = $derived(!!conflict || (!!saved && saved.revision !== source.data?.revision))
	let addressReady = $derived(!!form?.name?.trim() && !!form.url?.startsWith('https://'))
	let keyReady = $derived(!needsKey || !!form?.api_key?.trim())
	function clearAccess() {
		if (!form) return
		form.api_key = ''
		form.enabled = false
		form.allow_write = false
		form.allow_delete = false
		reading = ''
		evidence = undefined
	}
	function trust(name: string, checked: boolean) {
		if (busy || stale || curated || changed) return
		reading = (checked ? [...trusted, name] : trusted.filter((tool) => tool !== name)).join('\n')
	}
	function edit(c?: McpConnection, remove = false) {
		if (busy || !source.data) return
		saved = source.data
		prev = c
		form = c
			? writableMcp(c)
			: {
					id: crypto.randomUUID(),
					enabled: false,
					preset: 'custom',
					transport: 'streamable_http',
					url: '',
					name: '',
					allow_write: false,
					allow_delete: false,
				}
		reading = c?.read_tools?.join('\n') ?? ''
		initial = connectionDraft(form, reading)
		removing = remove
		notice = error = ''
		conflict = undefined
		evidence = undefined
	}
	function close() {
		if (busy) return
		saved = undefined
		prev = undefined
		form = undefined
		keeping = false
		initial = ''
		evidence = undefined
		conflict = undefined
	}
	function keep() {
		if (!form?.id || !dirty || busy) return
		const { api_key: _key, ...fields } = $state.snapshot(form)
		const hidesUrl = !!fields.url && privateAddress(fields.url)
		if (hidesUrl) Object.assign(fields, { url: '', enabled: false, allow_write: false, allow_delete: false })
		drafts.set(form.id, { form: fields, previous: prev, reading: hidesUrl ? '' : reading, initial })
		close()
		notice = zh ? '草稿已暂存于此 MCP 设置页。' : 'Draft kept on this MCP settings page.'
	}
	function resume(id: string) {
		const draft = drafts.get(id)
		if (!draft || busy || !source.data) return
		const current = entries.find((entry) => entry.id === id)
		edit(draft.previous)
		form = draft.form
		reading = draft.reading
		initial = draft.initial
		const previous = draft.previous
		if (previous ? !previous.revision || previous.revision !== current?.revision : !!current) conflict = 'changed'
		drafts.delete(id)
	}
	async function refreshDraft() {
		if (busy || !form?.id || !stale || conflict === 'changed') return
		const handle = session
		const id = form.id
		busy = 'refresh'
		error = ''
		try {
			const next = await source.refetch({ throwOnError: true })
			if (handle !== session || handle.signal.aborted || id !== form?.id || !next.data) return
			const current = next.data.connections?.find((entry) => entry.id === id)
			saved = next.data
			const same = prev ? !!prev.revision && prev.revision === current?.revision : !current
			conflict = same ? undefined : 'changed'
		} catch (e) {
			if (handle === session && !handle.signal.aborted && id === form?.id) error = explain(e, zh)
		} finally {
			if (handle === session) busy = ''
		}
	}
	async function submit(kind: 'save' | 'test' | 'remove') {
		if (!saved || !form?.id || busy || stale) return
		const handle = session
		busy = kind
		error = notice = ''
		evidence = undefined
		const entry = {
			...form,
			enabled: !changed && !!form.enabled,
			allow_write: !changed && !!form.allow_write,
			allow_delete: !changed && !!form.allow_write && !!form.allow_delete,
			read_tools: changed ? [] : trusted,
		}
		try {
			if (kind === 'test') {
				evidence = await testMcp(handle, entry)
			} else {
				await saveMcp(handle, saved, form.id, kind === 'remove' ? undefined : entry)
				if (handle !== session || handle.signal.aborted) return
				if (kind === 'remove') drafts.delete(form.id)
				busy = ''
				close()
				notice = zh
					? '已保存。下次调用会重新核对权限。'
					: 'Saved. Permissions will be checked on the next call.'
			}
		} catch (e) {
			if (handle.signal.aborted || handle !== session) return
			if (e instanceof Failure && e.status === 409) {
				conflict = 'refresh'
				void source.refetch()
			} else if (e instanceof Failure && e.detail === 'mcp_connection_forbidden') {
				error = zh
					? '当前账号不能使用这个连接。请核对登录状态，或请管理员检查私网授权。'
					: 'This account cannot use the connection. Check your session or ask your administrator to review access to the private service.'
			} else
				error =
					e instanceof Failure && e.status === 502
						? zh
							? '连接失败，请核对服务地址、协议及密钥。'
							: 'Could not connect. Check URL, transport and key.'
						: explain(e, zh)
		} finally {
			if (session === handle) busy = ''
		}
	}
</script>

<svelte:window onpagehide={() => drafts.clear()} />

<div class="ar-ui-row">
	<h2>{zh ? '个人外部工具' : 'Private MCP servers'}</h2>
	<div class="ar-commands">
		<button
			class="icon-key"
			onclick={() => source.refetch()}
			disabled={!!busy || source.isFetching}
			aria-label={zh ? '重新读取' : 'Reload'}
		>
			<RefreshCw size={17} />
		</button>
		<button
			class="action primary"
			data-mcp-add
			onclick={() => edit()}
			disabled={!source.data || entries.length >= 20}
		>
			<Plus size={17} />{zh ? '添加 MCP' : 'Add MCP'}
		</button>
	</div>
</div>
<p>
	{zh
		? '连接默认关闭。启用后还需在对话中选择，模型才能使用。共享模型不会共享你的外部工具或密钥。'
		: 'Disabled by default. Enable a server and select it in a conversation to make it available. Sharing a model never shares servers or secrets.'}
</p>
{#if source.isPending}<p role="status">{zh ? '正在读取工具连接…' : 'Loading servers…'}</p>
{:else if source.isError}<p class="issue" role="alert">
		{zh ? '无法读取，请重新加载。' : 'Could not load servers. Retry.'}
	</p>{/if}
{#if notice}<p class="ar-saved" role="status">{notice}</p>{/if}
{#if drafts.size}
	<section class="ar-unit" data-mcp-drafts aria-labelledby="mcp-drafts-title">
		<h3 id="mcp-drafts-title">{zh ? '暂存的连接草稿' : 'Connection drafts'}</h3>
		{#each [...drafts] as [id, draft] (id)}
			<div class="ar-ui-row">
				<span>{draft.form.name?.trim() || (zh ? '未命名连接' : 'Unnamed connection')}</span>
				<div class="ar-commands">
					<button class="action" onclick={() => resume(id)}>{zh ? '继续编辑' : 'Resume draft'}</button>
					<button class="action" onclick={() => drafts.delete(id)}>{zh ? '放弃草稿' : 'Discard draft'}</button>
				</div>
			</div>
		{/each}
	</section>
{/if}
{#each entries as c (c.id)}
	<article class="ar-unit ar-conn">
		<div>
			<h3>{c.name}</h3>
			<p>{c.url}</p>
			<small>
				{c.transport === 'sse' ? 'SSE' : 'Streamable HTTP'} · {!c.enabled
					? zh
						? '停用'
						: 'Disabled'
					: c.allow_write
						? zh
							? '可申请写入'
							: 'Writes allowed'
						: localize('project.share.permission.read', zh
							? '只读'
							: 'Read only')} · {c.has_key
					? zh
						? '密钥已保存'
						: 'Key stored'
					: zh
						? '未填密钥'
						: 'Missing key'}
			</small>
		</div>
		<div class="ar-commands">
			<button class="action" onclick={() => (c.id && drafts.has(c.id) ? resume(c.id) : edit(c))}>
				<Pencil size={16} />{zh ? '配置与测试' : 'Edit & test'}
			</button>
			<button
				class="icon-key issue"
				aria-label={zh ? '移除连接' : 'Remove server'}
				onclick={() => edit(c, true)}
			>
				<Trash2 size={17} />
			</button>
		</div>
	</article>
{:else}{#if source.data}<p class="ar-unit">
			{zh
				? '尚未添加外部服务。添加后可先测试工具目录，再决定是否启用。'
				: 'No servers yet. Test the tool list before enabling a server.'}
		</p>{/if}{/each}

{#if form}
	<dialog
		class={['ar-ui-dialog', removing && 'ar-small']}
		{@attach modal}
		aria-label={removing ? (zh ? '移除服务' : 'Remove server') : 'MCP'}
		oncancel={(e) => {
			e.preventDefault()
			dismiss()
		}}
	>
		<header>
			<h2>{removing ? (zh ? '移除服务' : 'Remove server') : 'MCP'}</h2>
			<button class="icon-key" disabled={!!busy} onclick={dismiss} aria-label={localize('misc.close', zh ? '关闭' : 'Close')}>
				<X size={18} />
			</button>
		</header>
		<div class="ar-dialog-body">
			{#if removing}
				<p>{form.name} · {form.url}</p>
				<p>
					{zh
						? '后续调用会停用该服务。已保留在对话中的回执不会删除。'
						: 'Future calls will be blocked. Existing chat receipts are preserved.'}
				</p>
			{:else}
				<fieldset class="ar-ui-fields" disabled={!!busy} oninput={() => (evidence = undefined)}>
					<label>
						{zh ? '名称' : 'Display name'}<input data-mcp-name bind:value={form.name} maxlength="100" />
					</label>
					<label>
						{zh ? '权限预设' : 'Tool policy'}
						<select
							value={form.preset}
							onchange={(e) => {
								if (!form) return
								const preset = e.currentTarget.value === 'wallos' ? 'wallos' : 'custom'
								if (form.preset === preset) return
								form.preset = preset
								if (preset === 'wallos') {
									form.url = wallos
									form.transport = 'streamable_http'
								}
								clearAccess()
							}}
						>
							<option value="custom">{zh ? '自行配置' : 'Custom'}</option>
							<option value="wallos">Wallos</option>
						</select>
					</label>
					<label class="ar-wide">
						{zh ? 'HTTPS 服务地址' : 'HTTPS endpoint'}
						<input
							data-mcp-url
							type="url"
							autocomplete="off"
							disabled={curated}
							maxlength="2048"
							oninput={(e) => {
								if (!form || e.currentTarget.value === form.url) return
								form.url = e.currentTarget.value
								clearAccess()
							}}
							value={form.url}
							placeholder="https://example.org/mcp"
						/>
						<small>
							{zh
								? '地址不能包含密钥、查询参数或用户信息。'
								: 'Do not include credentials or query parameters.'}
						</small>
					</label>
					<label>
						{zh ? '通信方式' : 'Transport'}
						<select
							value={form.transport}
							onchange={(e) => {
								if (!form) return
								const next = e.currentTarget.value === 'sse' ? 'sse' : 'streamable_http'
								if (next === form.transport) return
								form.transport = next
								clearAccess()
							}}
						>
							<option value="streamable_http">Streamable HTTP</option><option value="sse">SSE</option>
						</select>
					</label>
					<label>
						{zh ? '服务密钥' : 'Bearer token'}<input
							data-mcp-key
							type="password"
							maxlength="8192"
							autocomplete="new-password"
							bind:value={form.api_key}
							placeholder={!needsKey ? (zh ? '留空保留当前密钥' : 'Leave blank to keep key') : ''}
						/>
					</label>
					{#if addressReady && !keyReady}<p class="ar-warning ar-wide">
							{zh
								? '填写服务密钥后才能测试目录或启用连接。可以先保存停用的连接。'
								: 'Enter the service token to test tools or enable the server. You can save it disabled.'}
						</p>{/if}
					{#if changed}<p class="ar-warning ar-wide">
							{zh
								? '连接目标或策略已更改。保存后再核对工具权限并启用。密钥留空会清除旧密钥。'
								: 'The destination or policy changed. Save it before reviewing permissions and enabling the connection. Leaving the key blank clears the old key.'}
						</p>{/if}
					{#if !curated}
						<label class="ar-wide">
							{zh ? '信任为只读的工具名' : 'Trusted read-only tools'}
							<textarea
								data-mcp-reads
								disabled={changed}
								bind:value={reading}
								placeholder={zh ? '每行一个准确工具名' : 'One exact tool name per line'}
								maxlength="13000"></textarea>
							<small>
								{zh
									? '请先核实工具行为。这里列出的工具可免审执行，其余工具按高风险操作处理。'
									: 'Verify each name. These tools run without approval. Others require destructive access.'}
							</small>
						</label>
					{:else}
						<small class="ar-wide">
							{zh
								? '内置 Wallos 名单仅信任指定地址及已知查询。'
								: 'The Wallos policy trusts known read operations only at this exact URL.'}
						</small>
						<a
							class="ar-wide"
							target="_blank"
							rel="noopener noreferrer"
							href="https://wallos.tcymc.space/agent.php"
						>
							{zh ? '在 Wallos 管理服务密钥' : 'Manage service keys in Wallos'}
						</a>
					{/if}
					<label class="ar-switch ar-wide">
						<input
							type="checkbox"
							disabled={changed}
							checked={form.enabled}
							onchange={(e) => {
								if (form) form.enabled = e.currentTarget.checked
							}}
						/>{zh ? '允许在对话中选择此连接' : 'Enable for conversation selection'}
					</label>
					<label class="ar-switch ar-wide">
						<input type="checkbox" disabled={changed} bind:checked={form.allow_write} />{zh
							? '允许写入'
							: 'Allow writes'}
					</label>
					{#if form.allow_write}
						<label class="ar-switch ar-wide">
							<input type="checkbox" bind:checked={form.allow_delete} />{zh
								? '允许删除及未知风险工具'
								: 'Allow destructive and unknown operations'}
						</label>
						<p class="ar-wide ar-warning">
							{zh
								? '仅可在写入模式下使用，指定项目范围时拒绝外部写入。无人值守可直接执行其他已获准操作。'
								: 'Writes need write mode and no project restriction. Unattended mode can execute permitted writes without review.'}
						</p>
					{/if}
				</fieldset>
				{#if prev && prev.id}
					<details class="binding" data-mcp-binding>
						<summary>{zh ? '私网授权信息' : 'Private network access'}</summary>
						<p>
							{zh
								? '请让管理员按下方编号和已保存的 HTTPS 地址授权。仅支持 Streamable HTTP，无需提供服务密钥。'
								: 'Ask your administrator to authorize these IDs and the saved HTTPS URL. Requires Streamable HTTP. Never send your token.'}
						</p>
						<p>{zh ? '账号编号' : 'Account ID'} <code>{session.user.id}</code></p>
						<p>{zh ? '连接编号' : 'Connection ID'} <code>{prev.id}</code></p>
						<p>{zh ? '已保存地址' : 'Saved URL'} <code>{prev.url}</code></p>
					</details>
				{/if}
				{#if evidence}
					<section class="ar-unit" data-mcp-evidence>
						<h3>{evidence.server_name} · {evidence.server_version}</h3>
						<p>{evidence.endpoint} · {evidence.matched ?? 0} {zh ? '项工具' : 'tools'}</p>
						{#each evidence.tools ?? [] as t}
							<details>
								<summary>
									{t.name} · {t.read_only
										? zh
											? '只读'
											: 'Read'
										: t.destructive
											? zh
												? '高风险'
												: 'High risk'
											: zh
												? '写入'
												: 'Write'}
								</summary>
								<p>{t.description}</p>
								<pre>{JSON.stringify(t.parameters, null, 2)}</pre>
								{#if !curated && t.name && /^[A-Za-z0-9_.-]{1,128}$/.test(t.name)}
									{const name = $derived(t.name)}
									<label class="ar-switch">
										<input
											type="checkbox"
											checked={trusted.includes(name)}
											disabled={!!busy ||
												stale ||
												changed ||
												(trusted.length >= 100 && !trusted.includes(name))}
											onchange={(e) => trust(name, e.currentTarget.checked)}
										/>{zh ? `信任 ${name} 为只读工具` : `Trust ${name} as read-only`}
									</label>
								{/if}
							</details>
						{/each}
					</section>
				{/if}
			{/if}
		</div>
		{#if error}<p role="alert" class="issue">{error}</p>
		{:else if conflict === 'changed'}<p role="alert" class="issue">
				{zh
					? '这条连接已在别处修改或移除。草稿仍在此处，关闭后可核对最新设置。'
					: 'This server changed or was removed elsewhere. Your draft is still here. Close to review the latest settings.'}
			</p>{:else if stale}<p role="alert" class="issue">
				{zh
					? '工具连接设置已变化。刷新后可保留并继续编辑草稿。'
					: 'Server settings changed. Refresh to keep editing this draft.'}
			</p>{/if}
		{#if keeping}<p class="ar-warning ar-key-replacement" role="status">
				{zh
					? '仅暂存在当前 MCP 设置页，离开、刷新或切换账号后会清除。服务密钥和含凭据或参数的地址不会暂存。'
					: 'Keep this draft on this MCP settings page. Leaving, reloading or switching accounts clears it. Token and URLs containing credentials or parameters are left out.'}
			</p>{/if}
		<footer>
			{#if !keeping && stale && conflict !== 'changed'}
				<button class="action" disabled={!!busy} onclick={refreshDraft}>
					{zh ? '刷新连接设置' : 'Refresh server settings'}
				</button>
			{/if}
			{#if keeping}
				<button class="action" onclick={() => (keeping = false)}>{zh ? '继续当前编辑' : 'Keep editing'}</button>
				<button class="action primary" data-mcp-confirm-keep onclick={keep}>
					{zh ? '暂存于此页' : 'Keep on this page'}
				</button>
			{:else if removing}
				<button class="action" disabled={!!busy} onclick={close}>{localize('misc.cancel', zh ? '取消' : 'Cancel')}</button>
				<button class="action issue" disabled={!!busy || stale} onclick={() => submit('remove')}>
					{zh ? '确认移除' : 'Confirm removal'}
				</button>
			{:else}
				{#if dirty}
					<button class="action" data-mcp-keep disabled={!!busy} onclick={() => (keeping = true)}>
						{zh ? '暂存草稿' : 'Keep draft'}
					</button>
				{/if}
				<button
					class="action"
					data-mcp-test
					disabled={!!busy || stale || !addressReady || !keyReady}
					onclick={() => submit('test')}
				>
					{busy === 'test' ? (zh ? '测试中…' : 'Testing…') : zh ? '测试目录' : 'Test tools'}
				</button>
				<button
					class="action primary"
					data-mcp-save
					disabled={!!busy || stale || !addressReady || (!!form.enabled && !keyReady)}
					onclick={() => submit('save')}
				>
					{busy === 'save' ? (localize('misc.saving', zh ? '保存中…' : 'Saving…')) : localize('misc.save', zh ? '保存' : 'Save')}
				</button>
			{/if}
		</footer>
	</dialog>
{/if}

<style>
	.binding {
		margin-block: 0.6rem;
		overflow-wrap: anywhere;
	}
	.binding code {
		user-select: all;
	}
	pre {
		overflow: auto;
		max-height: 12rem;
		font-size: 0.8rem;
	}
	summary {
		cursor: pointer;
		overflow-wrap: anywhere;
	}
</style>
