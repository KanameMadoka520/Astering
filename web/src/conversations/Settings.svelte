<script lang="ts">
	import { untrack } from 'svelte'
	import {
		Activity,
		AudioLines,
		BrainCircuit,
		Check,
		Copy,
		KeyRound,
		Pencil,
		Plus,
		Share2,
		SlidersHorizontal,
		Trash2,
		Users,
		X,
	} from '@lucide/svelte'
	import type { Connection, ShareControl } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import {
		asBody,
		changeDefault,
		chosen,
		explain,
		fetchSettings,
		host,
		modal,
		roles,
		revokeOnly,
		save,
		writable,
		type Entry,
		type Kind,
		type Revision,
		type Role,
	} from './model-settings'
	import ConnectionEditor from './ConnectionEditor.svelte'
	import Diagnostic from './Diagnostic.svelte'
	import ShareDialog from './ShareDialog.svelte'
	import McpSettings from './McpSettings.svelte'
	import './settings.css'
	let { session, lang }: { session: Session; lang: 'zh-CN' | 'en' } = $props()
	let zh = $derived(lang === 'zh-CN')
	let snapshot = $state.raw<Revision>()
	let mcp = $state(new URL(location.href).searchParams.get('tab') === 'mcp')
	let kind = $state<Kind>(
		new URL(location.href).searchParams.get('tab') === 'transcription' ? 'transcription' : 'chat',
	)
	let busy = $state(false),
		error = $state(''),
		status = $state('')
	let editor = $state.raw<{ draft: Entry; source?: Connection; control?: ShareControl }>()
	let testing = $state.raw<Connection>()
	let removing = $state.raw<Connection>()
	let sharing = $state.raw<{ entry: Connection; control: ShareControl }>()
	let info = $derived(snapshot?.data)
	let connections = $derived((info?.connections ?? []).filter((c) => c.kind === kind))
	let shared = $derived((info?.shared_connections ?? []).filter((c) => c.kind === kind))
	let voice = $derived(kind === 'transcription')
	let labels = $derived({
		assistant: zh ? '阿罗娜对话' : 'Arona chat',
		cleanup: zh ? '转录整理' : 'Transcript cleanup',
		transcription: zh ? '语音识别' : 'Speech recognition',
	})
	let limit = $derived((info?.connections?.length ?? 0) >= 20)
	function control(id?: string) {
		return info?.share_controls?.find((c) => c.connection_id === id)
	}
	function reset() {
		error = ''
		status = ''
		editor = undefined
		removing = undefined
		testing = undefined
		sharing = undefined
	}
	async function run(op: () => Promise<Revision>, notice = '') {
		if (busy) return
		const owner = session
		busy = true
		error = ''
		status = ''
		try {
			const next = await op()
			if (owner !== session || owner.signal.aborted) return
			snapshot = next
			reset()
			status = notice
		} catch (e) {
			if (owner === session && !owner.signal.aborted) error = explain(e, zh)
		} finally {
			if (owner === session) busy = false
		}
	}
	function reload() {
		void run(() => fetchSettings(session))
	}
	$effect(() => {
		const s = session
		busy = false
		snapshot = undefined
		reset()
		untrack(() => {
			if (!s.signal.aborted) reload()
		})
	})
	// Incoming grants cannot discard an unsaved connection or close a review.
	let applied = untrack(() => session.connectionChanges)
	$effect(() => {
		const revision = session.connectionChanges
		if (revision === applied || busy || editor || testing || removing || sharing || mcp) return
		applied = revision
		untrack(reload)
	})
	function update(role: Role, id: string) {
		if (!snapshot || busy) return
		void run(() => changeDefault(session, snapshot!, role, id), zh ? '默认连接已更新。' : 'Default updated.')
	}
	function edit(c?: Connection, copy = false) {
		reset()
		let draft: Entry = c
			? writable(c)
			: { kind, name: '', model: '', base_url: '', protocol: voice ? 'openai-transcription' : 'openai-chat' }
		if (!c || copy) draft.id = crypto.randomUUID()
		if (c && copy) {
			draft.name = (c.name ?? '').slice(0, 84) + (zh ? ' · 副本' : ' · Copy')
			if (c.has_key) draft.copy_key_from = c.id
		}
		editor = { draft, source: c, control: copy ? undefined : control(c?.id) }
	}
	function apply(entry: Entry) {
		if (!info || !snapshot) return
		return run(
			() => save(session, snapshot!, asBody(info!, entry)),
			zh ? '已保存连接。' : 'Connection saved.',
		)
	}
</script>

<section class="ar-settings">
	<div class="ar-setup">
		<header class="ar-setup-banner">
			<div>
				<small>ARONA / AI</small>
				<h1>{zh ? '模型与语音' : 'Models & speech'}</h1>
				<p>
					{zh
						? '按用途选择连接。共享模型只提供调用权限，密钥保留在提供者的账户中。'
						: 'Pick a connection for each role. Shared access never transfers credentials.'}
				</p>
			</div>
			<svg aria-hidden="true" viewBox="0 0 220 92">
				<path d="M0 46H220M110 0V92" /><ellipse cx="110" cy="46" rx="74" ry="33" /><ellipse
					cx="110"
					cy="46"
					rx="74"
					ry="33"
					transform="rotate(25 110 46)"
				/><ellipse cx="110" cy="46" rx="74" ry="33" transform="rotate(-25 110 46)" /><circle
					cx="110"
					cy="46"
					r="13"
				/><circle class="node" cx="184" cy="46" r="6" />
			</svg>
		</header>
		<div class="ar-kind" data-ai-tab>
			<button
				aria-pressed={!mcp}
				onclick={() => {
					reset()
					mcp = false
				}}
			>
				{zh ? '模型与语音' : 'Models & speech'}
			</button>
			<button
				data-mcp-tab
				aria-pressed={mcp}
				onclick={() => {
					reset()
					mcp = true
				}}
			>
				MCP
			</button>
		</div>
		{#if mcp}{#key session}<McpSettings {session} {zh} />{/key}
		{:else}
			{#if error && !editor && !sharing && !removing}<p class="issue" role="alert">
					{error}<button class="action" onclick={reload}>{zh ? '刷新' : 'Refresh'}</button>
				</p>{/if}
			{#if status}<p class="ar-saved" role="status"><Check size={16} /> {status}</p>{/if}
			{#if busy && !snapshot}<p role="status">{zh ? '正在读取模型连接…' : 'Loading connections…'}</p>{/if}
			{#if info}
				<section class="ar-unit">
					<h2><SlidersHorizontal size={17} />{zh ? '默认连接' : 'Defaults'}</h2>
					<div class="ar-ui-fields">
						{#each roles as role}
							{const id = $derived(info[role] ?? '')}
							<label>
								{labels[role]}
								<select
									value={id}
									disabled={busy}
									onchange={(e) => {
										const target = e.currentTarget
										const value = target.value
										target.value = id
										update(role, value)
									}}
								>
									<option value="">{zh ? '未选择' : 'Unassigned'}</option>
									{#if id && !chosen(info, role, id)}<option value={id} disabled>
											{zh ? '已不可用，请重新选择' : 'Unavailable · choose again'}
										</option>{/if}
									{#each [...(info.connections ?? []), ...(info.shared_connections ?? [])] as item}
										{#if item.id && chosen(info, role, item.id)}
											<option value={item.id}>
												{item.name} · {item.model}{'shared_by' in item ? ' / @' + item.shared_by : ''}
											</option>
										{/if}
									{/each}
								</select>
							</label>
						{/each}
						<label>
							{zh ? '对话语气' : 'Chat style'}
							<select
								value={info.persona}
								disabled={busy}
								onchange={(e) => {
									const next = e.currentTarget.value === 'none' ? 'none' : 'arona'
									e.currentTarget.value = info?.persona ?? 'arona'
									void run(
										() => save(session, snapshot!, { ...asBody(info!), persona: next }),
										zh ? '语气已更新。' : 'Style saved.',
									)
								}}
							>
								<option value="arona">{zh ? '阿罗娜' : 'Arona'}</option><option value="none">
									{zh ? '中性' : 'Neutral'}
								</option>
							</select>
						</label>
					</div>
				</section>
				<div class="ar-ui-row">
					<div class="ar-kind">
						<button
							aria-pressed={!voice}
							onclick={() => {
								reset()
								kind = 'chat'
							}}
						>
							<BrainCircuit size={17} />{zh ? '语言模型' : 'Language'}
						</button>
						<button
							aria-pressed={voice}
							onclick={() => {
								reset()
								kind = 'transcription'
							}}
						>
							<AudioLines size={17} />{zh ? '语音识别' : 'Speech'}
						</button>
					</div>
					<button class="action primary" data-connection-add disabled={busy || limit} onclick={() => edit()}>
						<Plus size={17} />{zh ? '添加连接' : 'Add connection'}
					</button>
				</div>
				{#if limit}<p>
						{zh ? '已达 20 个自有连接上限。' : 'All 20 personal connection slots are used.'}
					</p>{/if}
				{#if voice}<p class="ar-warning">
						{zh
							? '阿罗娜和语音控制支持短句识别，笔记仅显示支持连续听写的连接。'
							: 'Arona and voice control support short utterances. Notes only lists connections that support live dictation.'}
					</p>{/if}
				{#if shared.length}
					<h2><Users size={18} />{zh ? '与我共享' : 'Shared with me'}</h2>
					{#each shared as item (item.id)}
						<article class="ar-unit ar-shared">
							<h3>{item.name}</h3>
							<p>{item.model} · {item.protocol} · @{item.shared_by}{item.host ? ' / ' + item.host : ''}</p>
							<p>
								{item.expires_at
									? (zh ? '到期时间 ' : 'Expires ') + new Date(item.expires_at).toLocaleString(lang)
									: zh
										? '有效至手动撤销'
										: 'Until revoked'} · {item.allow_automations
									? zh
										? '允许自动化'
										: 'Automations allowed'
									: zh
										? '仅交互使用'
										: 'Interactive only'}
							</p>
							<div class="ar-ui-row">
								{#each roles.filter((role) => (role === 'transcription') === voice) as role}
									<button
										class="action"
										aria-pressed={item.id === info[role]}
										disabled={busy}
										onclick={() => update(role, item.id === info?.[role] ? '' : item.id)}
									>
										{#if item.id === info[role]}<Check size={16} />{zh ? '取消默认' : 'Unassign'}{:else}{zh
												? '设为默认'
												: 'Use for'}{/if} · {labels[role]}
									</button>
								{/each}
							</div>
						</article>
					{/each}
				{/if}
				<h2>
					<KeyRound size={17} />{zh ? '我的连接' : 'My connections'}
					<small>{String(connections.length).padStart(2, '0')}</small>
				</h2>
				{#each connections as item, index (item.id)}
					{const sharingInfo = $derived(control(item.id))}
					<article class="ar-unit ar-conn" data-arona-connection={item.id}>
						<div>
							<small>{String(index + 1).padStart(2, '0')} / {item.protocol}</small>
							<h3>{item.name}</h3>
							<p>{item.model} · {host(item.base_url)}</p>
							<p>
								{item.has_key ? (zh ? '已保存密钥' : 'Key saved') : zh ? '未保存密钥' : 'No key saved'}{item
									.speech?.disabled
									? zh
										? ' · 已禁用'
										: ' · Disabled'
									: ''}
								{#each roles as role}{#if item.id === info[role]}
										· {labels[role]}{/if}{/each}
							</p>
						</div>
						<div class="ar-commands">
							<button
								class="action"
								data-test-connection
								disabled={busy || item.speech?.disabled}
								onclick={() => {
									reset()
									testing = item
								}}
							>
								<Activity size={15} />{zh ? '测试' : 'Test'}
							</button>
							<button class="action" data-edit disabled={busy} onclick={() => edit(item)}>
								<Pencil size={15} />{zh ? '编辑' : 'Edit'}
							</button>
							{#if !voice}<button
									class="action"
									data-copy
									disabled={busy || limit}
									onclick={() => edit(item, true)}
								>
									<Copy size={15} />{zh ? '复制' : 'Copy'}
								</button>{/if}
							{#if sharingInfo}<button
									class="action"
									data-share
									disabled={busy || (revokeOnly(sharingInfo) && !sharingInfo.count)}
									onclick={() => {
										reset()
										sharing = { entry: item, control: sharingInfo }
									}}
								>
									<Share2 size={15} />{#if revokeOnly(sharingInfo)}
										{sharingInfo.count
											? (zh ? '管理旧授权' : 'Review prior grants') + ' · ' + sharingInfo.count
											: zh
												? '仅本人使用'
												: 'Owner only'}
									{:else}{zh ? '共享' : 'Share'} · {sharingInfo.count}{/if}
								</button>{/if}
							<button
								class="icon-key issue"
								data-remove
								aria-label={zh ? '删除连接' : 'Delete connection'}
								disabled={busy}
								onclick={() => {
									reset()
									removing = item
								}}
							>
								<Trash2 size={17} />
							</button>
						</div>
					</article>
				{:else}
					<p class="ar-unit">
						{zh
							? '暂无自有连接。你可以添加配置，也可以直接使用他人共享的连接。'
							: 'No personal connections here yet. Add one or use a shared connection.'}
					</p>
				{/each}
			{/if}
		{/if}
	</div>
	{#if editor}<ConnectionEditor
			{session}
			{zh}
			{...editor}
			{busy}
			{error}
			onclose={reset}
			onsave={apply}
		/>{/if}
	{#if testing}<Diagnostic {session} {zh} connection={testing} onclose={reset} />{/if}
	{#if sharing}<ShareDialog
			{session}
			{zh}
			{lang}
			{...sharing}
			onclose={() => {
				reset()
				reload()
			}}
		/>{/if}
	{#if removing}
		<dialog
			{@attach modal}
			class="ar-ui-dialog ar-small"
			aria-labelledby="remove-model"
			oncancel={(e) => {
				e.preventDefault()
				if (!busy) reset()
			}}
		>
			<header>
				<h2 id="remove-model">{zh ? '删除连接' : 'Delete connection'}</h2>
				<button class="icon-key" aria-label={zh ? '关闭' : 'Close'} disabled={busy} onclick={reset}>
					<X size={20} />
				</button>
			</header>
			<div class="ar-dialog-body">
				<h3>{removing.name}</h3>
				<p>
					{zh
						? '此连接及其密钥将被移除，所有共享立即失效。使用此连接的默认设置将被清空。'
						: 'This removes the connection and saved key, revokes all grants and clears matching defaults.'}
				</p>
				{#if error}<p class="issue" role="alert">{error}</p>{/if}
			</div>
			<footer>
				<button class="action" disabled={busy} onclick={reset}>{zh ? '取消' : 'Cancel'}</button><button
					class="action solid"
					disabled={busy}
					data-remove-confirm
					onclick={() =>
						run(
							() => save(session, snapshot!, asBody(info!, undefined, removing!.id)),
							zh ? '连接已删除。' : 'Connection deleted.',
						)}
				>
					{zh ? '确认删除' : 'Delete'}
				</button>
			</footer>
		</dialog>
	{/if}
</section>
