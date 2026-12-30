<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { tick, untrack } from 'svelte'
	import { SvelteMap } from 'svelte/reactivity'
	import { createQuery } from '@tanstack/svelte-query'
	import { liveSpeechQuery, liveSpeechKey } from '../core/liveSpeech'
	import type { Navigation } from '../core/navigation.svelte'
	import {
		Activity,
		AudioLines,
		BrainCircuit,
		Plug,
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
	import { Failure, type Session } from '../core/session'
	import {
		asBody,
		changeDefault,
		closeModal,
		chosen,
		connectionDraft,
		explain,
		fetchSettings,
		host,
		modal,
		officialOpenAI,
		roles,
		revokeOnly,
		save,
		savedFallbackKeys,
		writable,
		type ConnectionForm,
		type Entry,
		type Kind,
		type Revision,
		type Role,
	} from './model-settings'
	import ConnectionEditor from './ConnectionEditor.svelte'
	import Diagnostic from './Diagnostic.svelte'
	import ShareDialog from './ShareDialog.svelte'
	import OutgoingShares from './OutgoingShares.svelte'
	import McpSettings from './McpSettings.svelte'
	import './settings.css'
	let {
		session,
		lang,
		nav,
		onvoicesettings,
	}: { session: Session; nav: Navigation; lang: 'zh-CN' | 'en'; onvoicesettings: () => void } = $props()
	let zh = $derived(lang === 'zh-CN')
	let snapshot = $state.raw<Revision>()
	let incoming = $state.raw<NonNullable<Revision['data']['shared_connections']>>()
	function directoryRevision(s: Session) {
		return s.connectionCatalogueChecks + s.connectionChanges
	}
	let applied = untrack(() => directoryRevision(session))
	let tab = $derived(nav.url.searchParams.get('tab'))
	let mcp = $derived(tab === 'mcp')
	let kind = $derived<Kind>(tab === 'transcription' ? 'transcription' : 'chat')
	function chooseTab(value: Kind | 'mcp' | 'sharing') {
		if ((value === 'chat' ? null : value) === tab) return
		const next = new URL(nav.url)
		if (value === 'chat') next.searchParams.delete('tab')
		else next.searchParams.set('tab', value)
		nav.go(next.href)
	}
	// Browser back/forward and in-page controls follow the same leave guards.
	$effect(() => {
		void tab
		untrack(reset)
	})
	let busy = $state(false),
		error = $state(''),
		status = $state('')
	let conflict = $state<'refresh' | 'changed'>()
	type Editor = {
		draft: Entry
		source?: Connection
		control?: ShareControl
		reviewedRevision?: string
		fields?: Pick<ConnectionForm, 'words' | 'input'>
	}
	let editor = $state.raw<Editor>()
	const drafts = new SvelteMap<string, Editor>()
	let pending = $derived([...drafts].filter(([, item]) => item.draft.kind === kind))
	let testing = $state.raw<Connection>()
	let removing = $state.raw<Connection>()
	let sharing = $state.raw<{ entry: Connection; control: ShareControl; startWithGrants: boolean }>()
	let shareOpener: HTMLButtonElement | undefined
	let info = $derived(
		snapshot && (incoming ? { ...snapshot.data, shared_connections: incoming } : snapshot.data),
	)
	let unavailableShare = $derived.by(() => {
		const current = info
		return (
			current &&
			roles.some((role) => {
				const id = current[role]
				return id?.startsWith('shared-') && !chosen(current, role, id)
			})
		)
	})
	let shareNotice = $derived(
		unavailableShare
			? zh
				? '共享的默认连接已不可用。可在默认连接中重新选择。'
				: 'A shared default is no longer available. Choose another in Defaults.'
			: '',
	)
	let shareControls = $derived(info?.share_controls)
	let managing = $derived(tab === 'sharing' && !!shareControls)
	let connections = $derived((info?.connections ?? []).filter((c) => c.kind === kind))
	let shared = $derived((info?.shared_connections ?? []).filter((c) => c.kind === kind))
	let voice = $derived(kind === 'transcription')
	let activeRoles = $derived(roles.filter((role) => (role === 'transcription') === voice))
	const live = createQuery(() => ({
		...liveSpeechQuery(session),
		enabled: !mcp && voice && !!info && !!(connections.length + shared.length),
	}))
	let labels = $derived({
		assistant: zh ? '阿罗娜对话' : 'Arona chat',
		cleanup: zh ? '转录整理' : 'Transcript cleanup',
		transcription: zh ? '语音识别' : 'Speech recognition',
	})
	let limit = $derived((info?.connections?.length ?? 0) >= 20)
	function control(id?: string) {
		return shareControls?.find((c) => c.connection_id === id)
	}
	function openSharing(
		entry: Connection,
		control: ShareControl,
		startWithGrants = false,
		opener = document.activeElement,
	) {
		reset()
		if (opener instanceof HTMLButtonElement) shareOpener = opener
		sharing = { entry, control, startWithGrants }
	}
	function closePage() {
		drafts.clear()
		reset()
	}
	function reset() {
		error = ''
		status = ''
		conflict = undefined
		editor = undefined
		removing = undefined
		testing = undefined
		sharing = undefined
		shareOpener = undefined
	}
	function cancelRemoval(event: Event) {
		event.preventDefault()
		if (!busy) closeModal(event, reset)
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
			if (snapshot && snapshot.revision !== next.revision && voice)
				void owner.cache.invalidateQueries({ queryKey: liveSpeechKey })
			snapshot = next
			incoming = undefined
			reset()
			status = notice
		} catch (e) {
			if (owner === session && !owner.signal.aborted) {
				error = explain(e, zh)
				if (editor && e instanceof Failure && e.status === 409) conflict = 'refresh'
			}
		} finally {
			if (owner === session) busy = false
		}
	}
	function reload() {
		void run(() => fetchSettings(session))
	}
	async function closeSharing() {
		const trigger = shareOpener
		const owner = session
		const source = nav.url.href
		reset()
		await run(() => fetchSettings(owner))
		await tick()
		// Refresh temporarily disables the button that received native focus on close.
		if (
			trigger?.isConnected &&
			owner === session &&
			source === nav.url.href &&
			document.activeElement === document.body
		)
			trigger.focus()
	}
	$effect(() => {
		const s = session
		busy = false
		snapshot = undefined
		incoming = undefined
		applied = untrack(() => directoryRevision(s))
		untrack(closePage)
		untrack(() => {
			if (!s.signal.aborted) reload()
		})
	})
	$effect(() => {
		const owner = session
		const revision = directoryRevision(owner)
		if (revision === applied || busy || testing || removing || sharing || mcp) return
		if (editor) {
			// Update the incoming list while retaining the write revision and the open draft.
			let active = true
			void fetchSettings(owner).then(
				({ data }) => {
					if (active && !owner.signal.aborted) incoming = data.shared_connections ?? []
				},
				() => {
					// Keep the full refresh pending until the editor closes.
				},
			)
			return () => {
				active = false
			}
		}
		applied = revision
		untrack(reload)
	})
	function update(role: Role, id: string) {
		if (!snapshot || busy) return
		void run(() => changeDefault(session, snapshot!, role, id), zh ? '默认连接已更新。' : 'Default updated.')
	}
	function edit(c?: Connection, copy = false) {
		const pending = !copy && c?.id ? drafts.get(c.id) : undefined
		if (pending) return resume(pending)
		reset()
		let draft: Entry = c
			? writable(c)
			: { kind, name: '', model: '', base_url: '', protocol: voice ? 'openai-transcription' : 'openai-chat' }
		if (!c || copy) draft.id = crypto.randomUUID()
		if (c && copy) {
			draft.name = (c.name ?? '').slice(0, 84) + (zh ? ' · 副本' : ' · Copy')
			if (c.has_key) draft.copy_key_from = c.id
		} else if (c?.kind === 'chat') {
			const keys = savedFallbackKeys(c)
			if (keys.length) draft.fallback_keys = keys
		}
		editor = { draft, source: c, control: copy ? undefined : control(c?.id) }
	}
	function apply(entry: Entry) {
		if (!info || !snapshot || conflict) return
		return run(
			() => save(session, snapshot!, asBody(info!, entry)),
			zh ? '已保存连接。' : 'Connection saved.',
		)
	}
	function keep(form: ConnectionForm) {
		const { draft, words, input } = form
		const id = draft.id
		if (!editor || busy || !id || id !== editor.draft.id) return
		drafts.set(id, { draft, source: editor.source, fields: { words, input } })
		reset()
		status = zh ? '草稿已暂存于此页。' : 'Draft kept on this settings page.'
	}
	function unchanged(current: Editor, next: Revision) {
		const previous = current.source
		const saved = next.data.connections?.find((item) => item.id === previous?.id)
		const occupied =
			current.draft.id !== previous?.id && next.data.connections?.some((item) => item.id === current.draft.id)
		return (
			!occupied &&
			(!previous ||
				(saved &&
					connectionDraft(writable(saved), saved.has_key, savedFallbackKeys(saved)) ===
						connectionDraft(writable(previous), previous.has_key, savedFallbackKeys(previous))))
		)
	}
	function blockChanged() {
		conflict = 'changed'
		error = zh
			? '这条连接已在别处修改或删除。草稿仍在此处，关闭后可核对最新设置。'
			: 'This connection changed or was removed elsewhere. Your draft is still here. Close to review the latest settings.'
	}
	function resume(item: Editor) {
		if (busy || !item.draft.id || !snapshot) return
		reset()
		editor = { ...item, control: item.source?.id === item.draft.id ? control(item.draft.id) : undefined }
		drafts.delete(item.draft.id)
		if (!unchanged(item, snapshot)) blockChanged()
	}
	async function refreshDraft() {
		if (!editor || busy || conflict !== 'refresh') return
		const current = editor
		const owner = session
		busy = true
		try {
			const next = await fetchSettings(owner)
			if (owner !== session || owner.signal.aborted || current !== editor) return
			snapshot = next
			incoming = undefined
			if (unchanged(current, next)) {
				// A GET reveals only whether a key exists. Two otherwise identical
				// snapshots can represent different keys and different grants.
				editor = {
					...current,
					control: control(current.draft.id),
					reviewedRevision: next.revision,
				}
				conflict = undefined
				error = ''
			} else {
				blockChanged()
			}
		} catch (e) {
			if (owner === session && !owner.signal.aborted && current === editor) error = explain(e, zh)
		} finally {
			if (owner === session) busy = false
		}
	}
</script>

<svelte:window onpagehide={closePage} />

{#snippet dictation(id?: string)}
	{#if voice && live.isSuccess && id}
		{const ready = $derived(live.data.some((c) => c.id === id))}
		<small class="ar-speech-badge" data-dictation={ready ? 'live' : 'unavailable'}>
			{ready ? (zh ? '连续听写' : 'Live dictation') : zh ? '不支持笔记听写' : 'No live dictation'}
		</small>
	{/if}
{/snippet}
<section class="ar-settings">
	<div class="ar-setup">
		<header class="ar-setup-banner">
			<div>
				<small>ARONA / AI</small>
				<h1>{zh ? '模型与语音' : 'Models & speech'}</h1>
				<p>
					{zh
						? '可直接使用共享连接，密钥由提供者保管。'
						: 'Use shared connections without receiving the provider’s key.'}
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
		<div class="ar-ui-row ar-switcher">
			<div class="ar-kind" data-ai-tab role="group" aria-label={zh ? '连接类别' : 'Connection type'}>
				<button data-tab="chat" aria-pressed={!mcp && !voice && !managing} onclick={() => chooseTab('chat')}>
					<BrainCircuit size={17} />{zh ? '语言模型' : 'Language'}
				</button>
				<button
					data-tab="transcription"
					aria-pressed={!mcp && voice}
					onclick={() => chooseTab('transcription')}
				>
					<AudioLines size={17} />{zh ? '语音识别' : 'Speech'}
				</button>
				<button data-mcp-tab aria-pressed={mcp} onclick={() => chooseTab('mcp')}>
					<Plug size={17} />MCP
				</button>
				{#if shareControls}
					<button data-sharing-tab aria-pressed={managing} onclick={() => chooseTab('sharing')}>
						<Share2 size={17} />{zh ? '共享管理' : 'Sharing'}
					</button>
				{/if}
			</div>
		</div>
		{#if mcp}{#key session}<McpSettings {session} {zh} {nav} />{/key}
		{:else}
			{#if error && !editor && !sharing && !removing}<p class="issue" role="alert">
					{error}<button class="action" onclick={reload}>{zh ? '刷新' : 'Refresh'}</button>
				</p>{/if}
			{#if status}<p class="ar-saved" role="status"><Check size={16} /> {status}</p>{/if}
			{#if shareNotice && !editor}<p class="ar-warning" role="status">{shareNotice}</p>{/if}
			{#if busy && !snapshot}<p role="status">{zh ? '正在读取模型连接…' : 'Loading connections…'}</p>{/if}
			{#if managing && shareControls}
				<OutgoingShares
					{lang}
					entries={info?.connections ?? []}
					controls={shareControls}
					{busy}
					onmanage={(entry, control) => openSharing(entry, control, true)}
				/>
			{:else if info}
				<section class="ar-unit ar-defaults">
					<div class="ar-ui-row">
						<h2><SlidersHorizontal size={17} />{zh ? '默认连接' : 'Defaults'}</h2>
						<button
							class="action primary"
							data-connection-add
							aria-label={zh ? '添加连接' : 'Add connection'}
							disabled={busy || limit}
							onclick={() => edit()}
						>
							<Plus size={17} />{#if zh}添加连接{:else}<span>
									Add<span class="ar-connection-noun"> connection</span>
								</span>{/if}
						</button>
					</div>
					<div class="ar-ui-fields">
						{#each activeRoles as role (role)}
							{const id = $derived(info[role] ?? '')}
							<label>
								{labels[role]}
								<select
									data-default-role={role}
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
						{#if !voice}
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
						{/if}
					</div>
				</section>
				{#if limit}<p>
						{zh ? '已达 20 个自有连接上限。' : 'All 20 personal connection slots are used.'}
					</p>{/if}
				{#if voice}
					{#if live.isError}
						<p class="issue" role="alert">
							{zh ? '暂时无法核对笔记听写支持情况。' : 'Could not verify which connections work with Notes.'}
							<button class="action" disabled={live.isFetching} onclick={() => void live.refetch()}>
								{localize('sharing.retry', zh ? '重试' : 'Retry')}
							</button>
						</p>
					{:else}
						<p class="ar-disclosure">
							{zh
								? '默认连接用于阿罗娜听写。笔记可用标有「连续听写」的连接。语音控制可单独设置。'
								: 'Arona uses the default for dictation. Notes supports “Live dictation” connections. Voice control has its own settings.'}
						</p>
					{/if}
					<button class="action" data-voice-settings onclick={onvoicesettings}>
						{zh ? '语音控制设置' : 'Voice control settings'}
					</button>
				{/if}
				{#if shared.length}
					<h2><Users size={18} />{zh ? '与我共享' : 'Shared with me'}</h2>
					{#each shared as item (item.id)}
						<article class="ar-unit ar-shared">
							<h3>{item.name} {@render dictation(item.id)}</h3>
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
								{#each activeRoles as role (role)}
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
				{#if pending.length}
					<section class="ar-unit" data-connection-drafts aria-labelledby="connection-drafts">
						<h2 id="connection-drafts">{zh ? '此页的连接草稿' : 'Connection drafts on this page'}</h2>
						{#each pending as [id, item] (id)}
							<div class="ar-ui-row" data-connection-draft>
								<span>{item.draft.name?.trim() || (zh ? '未命名连接' : 'Unnamed connection')}</span>
								<div class="ar-commands">
									<button class="action" disabled={busy} onclick={() => resume(item)}>
										{zh ? '继续编辑' : 'Resume editing'}
									</button>
									<button class="action issue" disabled={busy} onclick={() => drafts.delete(id)}>
										{zh ? '放弃草稿' : 'Discard draft'}
									</button>
								</div>
							</div>
						{/each}
					</section>
				{/if}
				<h2>
					<KeyRound size={17} />{zh ? '我的连接' : 'My connections'}
					<small>{String(connections.length).padStart(2, '0')}</small>
				</h2>
				{#each connections as item, index (item.id)}
					{const sharingInfo = $derived(control(item.id))}
					{const backups = $derived(savedFallbackKeys(item).length)}
					<article class="ar-unit ar-conn" data-arona-connection={item.id}>
						<div>
							<small>{String(index + 1).padStart(2, '0')} / {item.protocol}</small>
							<h3>{item.name} {@render dictation(item.id)}</h3>
							<p>{item.model} · {host(item.base_url)}</p>
							<p>
								{backups
									? zh
										? `已保存主密钥与 ${backups} 个备用密钥`
										: `Primary key and ${backups} backup ${backups === 1 ? 'key' : 'keys'} saved`
									: item.has_key
										? zh
											? '已保存密钥'
											: 'Key saved'
										: zh
											? '未保存密钥'
											: 'No key saved'}{item.speech?.disabled ? (zh ? ' · 已禁用' : ' · Disabled') : ''}
								{#each roles as role}{#if item.id === info[role]}
										· {labels[role]}{/if}{/each}
							</p>
							{#if officialOpenAI(item)}
								<div class="ar-openai-billing">
									<a
										href="https://platform.openai.com/settings/organization/billing/overview"
										target="_blank"
										rel="noopener noreferrer"
									>
										{zh ? 'OpenAI 账单与余额' : 'OpenAI billing and credits'}
									</a>
									<a href="https://platform.openai.com/usage" target="_blank" rel="noopener noreferrer">
										{zh ? '查看用量' : 'View usage'}
									</a>
									<small>
										{zh
											? '组织余额只在 OpenAI 控制台中提供。普通模型密钥无法查询。'
											: 'OpenAI shows organization credits in its dashboard. Standard model keys cannot retrieve them.'}
									</small>
								</div>
							{/if}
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
								<Pencil size={15} />{localize('menu.edit', zh ? '编辑' : 'Edit')}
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
									onclick={(event) => openSharing(item, sharingInfo, false, event.currentTarget)}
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
			{nav}
			{zh}
			{...editor}
			{busy}
			{error}
			{shareNotice}
			saveBlocked={!!conflict}
			onrefresh={conflict === 'refresh' ? refreshDraft : undefined}
			onclose={reset}
			onkeep={keep}
			onsave={apply}
		/>{/if}
	{#if testing}<Diagnostic {session} {zh} connection={testing} onclose={reset} />{/if}
	{#if sharing}<ShareDialog {session} {zh} {lang} {...sharing} onclose={closeSharing} />{/if}
	{#if removing}
		<dialog
			{@attach modal}
			class="ar-ui-dialog ar-small"
			aria-labelledby="remove-model"
			oncancel={cancelRemoval}
		>
			<header>
				<h2 id="remove-model">{zh ? '删除连接' : 'Delete connection'}</h2>
				<button
					class="icon-key"
					aria-label={localize('misc.close', zh ? '关闭' : 'Close')}
					disabled={busy}
					onclick={cancelRemoval}
				>
					<X size={20} />
				</button>
			</header>
			<div class="ar-dialog-body">
				<h3>{removing.name}</h3>
				<p>
					{zh
						? '此连接及其密钥将被移除，所有共享立即失效。使用此连接的默认设置将被清空。'
						: 'This removes the connection and its saved keys, revokes all grants and clears matching defaults.'}
				</p>
				{#if error}<p class="issue" role="alert">{error}</p>{/if}
			</div>
			<footer>
				<button class="action" disabled={busy} onclick={cancelRemoval}>
					{localize('misc.cancel', zh ? '取消' : 'Cancel')}
				</button><button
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

<style>
	.ar-openai-billing {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 12px;
		margin-top: 6px;
	}
	.ar-openai-billing small {
		flex-basis: 100%;
	}
</style>
