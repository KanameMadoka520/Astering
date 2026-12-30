<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { untrack } from 'svelte'
	import { ChevronDown, CloudCheck, CloudOff, RefreshCw } from '@lucide/svelte'
	import type { Session } from '../core/session'
	import { refreshCloud, syncStatus } from '../core/cloudPreferences'
	let { session, zh }: { session: Session; zh: boolean } = $props()
	const sync = untrack(() => syncStatus(session))
	let phase = $derived($sync.phase)
	let active = $derived(phase === 'saving' || phase === 'refreshing')
	let unavailable = $derived(phase === 'error' || phase === 'stale' || phase === 'offline')
	let status = $derived(
		{
			idle: localize('preferenceSync.enabled', zh ? '自动同步已开启' : 'Automatic sync is on'),
			saving: localize('preferenceSync.saving', zh ? '正在同步偏好' : 'Saving preferences'),
			refreshing: localize('preferenceSync.refresh', zh ? '正在检查更新' : 'Checking for changes'),
			offline: $sync.pending
				? localize(
						'preferenceSync.pending',
						zh
							? '离线，有偏好待上传。请保持页面打开。'
							: 'Offline. Keep this page open to sync pending changes.',
					)
				: localize(
						'preferenceSync.disconnected',
						zh ? '离线，恢复连接后自动检查' : 'Offline. Will check on reconnect.',
					),
			error: localize(
				'preferenceSync.unconfirmed',
				zh ? '上次保存未确认，重试将提交本机改动' : 'Save unconfirmed. Retry to submit your edits.',
			),
			stale: localize(
				'preferenceSync.unavailable',
				zh ? '未能读取最新偏好' : 'Could not load the latest settings',
			),
		}[phase],
	)
	let time = $derived(
		$sync.checked &&
			new Date($sync.checked).toLocaleTimeString(zh ? 'zh-CN' : 'en', {
				hour: '2-digit',
				minute: '2-digit',
				second: '2-digit',
				hour12: false,
			}),
	)
</script>

<div class={['account-cloud', { unavailable }]}>
	<div class="summary">
		<div class="icon">
			{#if unavailable}<CloudOff size={20} />{:else}<CloudCheck size={20} />{/if}
		</div>
		<div class="copy">
			<strong>{localize('preferenceSync.title', zh ? '偏好云同步' : 'Preference sync')}</strong>
			<span role="status">
				{status}{#if time && phase === 'idle'}
					· {localize('preferenceSync.checked', zh ? '上次检查' : 'Last checked')} {time}{/if}
			</span>
		</div>
		<button class="action" type="button" disabled={active} onclick={() => refreshCloud(session, true)}>
			<RefreshCw size={14} class={active ? 'spin' : ''} />
			{unavailable
				? localize('sharing.retry', zh ? '重试' : 'Retry')
				: localize('preferenceSync.sync', zh ? '立即同步' : 'Sync now')}
		</button>
	</div>
	<details>
		<summary>
			<ChevronDown size={14} />{localize(
				'preferenceSync.summary',
				zh ? '哪些设置会跟着账号走？' : 'What follows this account?',
			)}
		</summary>
		<p>
			{localize(
				'preferenceSync.synced',
				zh
					? '同一账号登录网页或手机后，会沿用已保存的模型连接、阿罗娜默认模板、语音偏好、外观、看板和阅读设置。要让新对话使用某个模板，请在「场景与偏好」中把它设为默认。'
					: 'Sign in on web or mobile to use saved model connections, Arona defaults, voice, appearance, board and reading preferences. Set a default in Scenarios & preferences to use it for new chats.',
			)}
		</p>
		<p>
			{localize(
				'preferenceSync.device',
				zh
					? '有保存按钮的设置需先保存。麦克风和通知授权、离线模型文件、窗口位置与草稿只留在本机。'
					: 'Use Save where shown. Microphone and notification permissions, downloaded models, window positions and drafts stay on this device.',
			)}
		</p>
	</details>
</div>

<style>
	.account-cloud {
		padding: 12px 14px;
		background: var(--surface);
		border: 1px solid var(--line);
		border-inline-start: 3px solid var(--success);
		margin-block-end: 14px;
		container-type: inline-size;
	}
	.summary,
	.icon,
	summary {
		display: flex;
		align-items: center;
	}
	.summary {
		gap: 10px;
	}
	.icon {
		flex: 0 0 34px;
		height: 34px;
		justify-content: center;
		background: color-mix(in srgb, currentColor 8%, transparent);
		color: var(--success);
		border-radius: 50%;
	}
	.copy {
		display: grid;
		gap: 3px;
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.copy strong {
		font-size: 14px;
	}
	p,
	span,
	summary {
		line-height: 1.55;
		font-size: 12px;
		color: var(--muted);
	}
	.unavailable {
		border-inline-start-color: var(--warn);
	}
	.unavailable .icon,
	.unavailable span {
		color: var(--warn);
	}
	button {
		white-space: nowrap;
		gap: 6px;
		justify-content: center;
		min-height: 36px;
	}
	summary {
		list-style: none;
		gap: 4px;
		cursor: pointer;
		margin-top: 6px;
		min-height: 28px;
	}
	summary::-webkit-details-marker {
		display: none;
	}
	details[open] summary :global(svg) {
		transform: rotate(180deg);
	}
	p {
		margin: 4px 0 0;
		max-width: 84ch;
	}
	@container (width < 340px) {
		.icon {
			display: none;
		}
		.summary {
			flex-wrap: wrap;
		}
		.copy {
			min-width: min(120px, 100%);
		}
	}
	@media (prefers-reduced-motion: no-preference) {
		button :global(.spin) {
			animation: cloud-turn 1.4s linear infinite;
		}
	}
	@keyframes cloud-turn {
		to {
			transform: rotate(360deg);
		}
	}
</style>
