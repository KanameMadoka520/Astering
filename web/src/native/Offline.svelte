<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onDestroy } from 'svelte'
	import { Copy, RefreshCw, Smartphone } from '@lucide/svelte'
	import type { DeviceCapture } from './capture.svelte'
	import { requestNativeAndroid, openNativeAndroidClientSettings, getNativeAndroidClientInfo } from './bridge'
	import { pageValid, type Page } from './records'
	import { size } from '../drive/model'
	import type { Preferences } from '../notes/preferences'
	let {
		device,
		zh,
		local,
		disabled,
		change,
	}: {
		device: DeviceCapture
		zh: boolean
		local: boolean
		disabled: boolean
		change: (patch: Partial<Preferences>) => unknown
	} = $props()
	let status = $derived(device.extra.status)
	let available = $derived(status?.ready && status.model_ready !== false && !!status.model)
	let panel = $state<'entries' | 'confirm'>()
	let page = $state.raw<Page>(),
		loading = $state(false),
		problem = $state(false),
		copied = $state('')
	let listed = $state.raw<typeof status>(),
		supported = $state(false)
	// Clearing applies to every pending note. Even equal counts can refer to
	// different entries after a sync, so expire the preview with its status.
	$effect(() => {
		if (listed !== status) panel = page = undefined
	})
	const life = new AbortController()
	onDestroy(() => life.abort())
	void getNativeAndroidClientInfo().then((info) => {
		if (!life.signal.aborted) supported = !!info?.capabilities.clientSettings
	})
	async function list(cursor = '') {
		if (loading || !status?.ready) return
		const expected = status
		loading = true
		copied = ''
		problem = false
		try {
			const next = await requestNativeAndroid<Page>('listOffline', { limit: 20, cursor }, 20000, life.signal)
			if (
				!pageValid(next, device.owner) ||
				expected !== status ||
				next.status.pending_count !== expected.pending_count ||
				next.status.pending_bytes !== expected.pending_bytes
			)
				throw new Error('protocol')
			if (!life.signal.aborted) {
				listed = expected
				page = next
				panel = 'entries'
			}
		} catch {
			problem = true
		} finally {
			loading = false
		}
	}
	async function settings() {
		problem = false
		try {
			await openNativeAndroidClientSettings()
		} catch {
			problem = true
		}
	}
	async function copy(text: string, id: string) {
		problem = false
		try {
			await navigator.clipboard.writeText(text)
			copied = id
		} catch {
			problem = true
		}
	}
	async function clear() {
		if (
			!status?.ready ||
			listed !== status ||
			!page ||
			panel !== 'confirm' ||
			device.active() ||
			loading ||
			device.extra.busy
		)
			return
		panel = page = undefined
		await device.queue('clearOffline')
	}
</script>

{#if !device.extra.unsupported}
	<section class="offline">
		<div class="row">
			<strong>{zh ? 'Android 本地识别' : 'Android on-device recognition'}</strong>
			<button
				class="icon-key"
				disabled={device.extra.busy || loading}
				aria-label={zh ? '刷新离线状态' : 'Refresh offline status'}
				onclick={() => device.queue()}
			>
				<RefreshCw size={16} />
			</button>
		</div>
		{#if status?.available}
			<label class="field">
				{zh ? '识别方式' : 'Recognition mode'}
				<select
					value={local ? 'local' : 'online'}
					disabled={disabled || device.extra.busy}
					onchange={(e) =>
						void change({ live_notes_engine: e.currentTarget.value === 'local' ? 'local' : 'online' })}
				>
					<option value="online">{zh ? '在线识别' : 'Online'}</option>
					<option value="local">{zh ? '设备本地识别 · 自动语言' : 'On device · Detect language'}</option>
				</select>
			</label>
			<div class="row">
				<span>
					{status.model_ready === false
						? zh
							? '尚未选择离线模型'
							: 'No offline model selected'
						: status.model + ' · ' + size(status.bytes)}
				</span>
				{#if supported}<button class="action frame" onclick={settings}>
						<Smartphone size={16} />{zh ? '客户端设置' : 'App settings'}
					</button>{/if}
			</div>
			{#if !status.ready}
				<p class="notice">
					{zh
						? '请先联网验证当前账户，再刷新离线状态。不会自动切换为在线识别。'
						: 'Go online to verify this account and refresh the status. Recognition won’t switch to a cloud provider automatically.'}
				</p>
			{:else if !available}
				<p class="notice">
					{zh
						? '在客户端设置的「离线模型管理」里下载并选择模型，然后返回刷新。'
						: 'Download and select a model in App settings → Offline models, then refresh here.'}
				</p>
			{/if}
			{#if status.ready}
				<span>
					{zh ? '此账户待同步' : 'Pending for this account'} · {status.pending_count} / {status.max_pending_count}
					· {size(status.pending_bytes)} / {size(status.max_pending_bytes)}
				</span>
				{#if status.sync_error}<p class="notice">
						{zh
							? '部分文字还在设备上。请检查网络和原笔记权限，或先复制文字。'
							: 'Some text remains on this device. Check connectivity and note access or copy the text first.'}
					</p>{/if}
				{#if status.pending_count}
					<div class="row">
						<button class="action frame" onclick={() => list()} disabled={loading || device.extra.busy}>
							{zh ? '查看待同步文字' : 'View pending text'}
						</button>
						<button
							class="action frame"
							onclick={() => device.queue('syncOffline')}
							disabled={loading || device.extra.busy}
						>
							{zh ? '立即重试' : 'Sync now'}
						</button>
					</div>
					{#if panel === 'entries' && page && listed === status}
						<div class="row">
							<strong>{zh ? '此账户全部笔记' : 'All notes for this account'}</strong><button
								class="action frame"
								onclick={() => {
									panel = page = undefined
								}}
							>
								{zh ? '收起' : 'Collapse'}
							</button>
						</div>
						{#each page.entries as row}
							<div class="line">
								<div class="row">
									<span>#{row.note_id} · {row.captured_at ?? ''}</span>
									<button class="action frame" onclick={() => copy(row.text, row.client_id)}>
										{#if copied === row.client_id}{zh ? '已复制' : 'Copied'}{:else}<Copy size={14} />{zh
												? '复制'
												: 'Copy'}{/if}
									</button>
								</div>
								<p>{row.text}</p>
							</div>
						{:else}<p>{zh ? '没有可显示的文字。' : 'No pending text to show.'}</p>{/each}
						<div class="row">
							{#if page.has_more}<button
									class="action frame"
									disabled={loading}
									onclick={() => list(page?.next_cursor)}
								>
									{localize('misc.next', zh ? '下一页' : 'Next')}
								</button>{/if}
							<button
								class="action frame critical"
								disabled={loading || device.active() || device.extra.busy}
								onclick={() => (panel = 'confirm')}
							>
								{zh ? '清理待同步文字' : 'Clear pending text'}
							</button>
						</div>
					{:else if panel === 'confirm' && listed === status}
						<p class="notice">
							{zh
								? '将永久删除此服务器当前账户所有笔记的 ' +
									status.pending_count +
									' 条待同步文字，其他账户和已保存到服务器的文字不受影响。请先复制需要保留的部分。'
								: 'Permanently remove ' +
									status.pending_count +
									' pending entries for all notes on this account and server. Other accounts and synced text are unaffected. Copy any text you want to keep first.'}
						</p>
						<div class="row">
							<button class="action frame" onclick={() => (panel = 'entries')}>{zh ? '返回' : 'Back'}</button>
							<button
								class="action danger"
								disabled={loading || device.active() || device.extra.busy}
								onclick={clear}
							>
								{zh ? '永久删除待同步文字' : 'Delete pending text forever'}
							</button>
						</div>
					{/if}
				{/if}
			{/if}
		{:else if device.extra.busy}<span>{zh ? '正在检查本地模型…' : 'Checking offline models…'}</span>{/if}
		{#if loading}<progress aria-label={zh ? '正在读取待同步文字' : 'Reading pending text'}></progress>{/if}
		{#if problem || device.extra.problem}<p class="critical" role="alert">
				{zh
					? '无法完成客户端操作。请刷新状态后重试。'
					: 'App operation failed. Refresh the status and retry.'}
			</p>{/if}
	</section>
{/if}

<style>
	.offline {
		display: grid;
		gap: 10px;
		overflow-wrap: anywhere;
		min-width: 0;
		padding: 12px;
		border: 1px solid var(--line);
		border-left: 4px solid var(--accent);
	}
	.row {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		align-items: center;
		justify-content: space-between;
	}
	.line {
		border-top: 1px solid var(--line);
		padding-top: 8px;
	}
	.line p {
		white-space: pre-wrap;
		user-select: text;
	}
	.offline span {
		font-size: 0.82rem;
		color: var(--muted);
	}
	.offline .action {
		white-space: normal;
		max-width: 100%;
	}
</style>
