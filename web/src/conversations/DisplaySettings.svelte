<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { untrack } from 'svelte'
	import type { Session } from '../core/session'
	import { display, type Option } from './display'
	let { session, zh }: { session: Session; zh: boolean } = $props()
	const prefs = untrack(() => display(session))
	const items: [Option, string, string][] = [
		['showIntermediate', '显示中间回复', 'Show intermediate replies'],
		['expandReasoning', '展开每轮耗时与用量', 'Expand timing and usage per round'],
		['expandToolDetails', '展开工具回执摘要', 'Expand tool receipt previews'],
	]
</script>

<details data-display class="ar-display-settings">
	<summary>{localize('preferenceSync.reply', zh ? '回复显示 · 随账号同步' : 'Reply display · Synced across devices')}</summary>
	{#each items as item}
		<label class="ap-check">
			<input
				type="checkbox"
				data-display-field={item[0]}
				checked={$prefs[item[0]]}
				onchange={(e) => prefs.set(item[0], e.currentTarget.checked)}
			/>
			{zh ? item[1] : item[2]}
		</label>
	{/each}
	<small>
		{zh
			? '立即应用于本账号的对话与悬浮窗，完整执行记录会保留。'
			: 'Applies immediately to this account’s chats and floating panel. The full log is retained.'}
	</small>
	<button type="button" class="action" onclick={prefs.reset}>
		{zh ? '恢复显示默认值' : 'Reset display'}
	</button>
</details>

<style>
	.ar-display-settings {
		padding: 0 12px;
		border: 1px solid var(--line);
		background: var(--surface);
		overflow-wrap: anywhere;
	}
	summary {
		line-height: 1.55;
		padding: 12px 0;
		cursor: pointer;
		font-weight: 650;
	}
	label {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 44px;
		cursor: pointer;
	}
	input {
		flex: none;
		min-width: 18px;
		min-height: 18px;
	}
	small {
		display: block;
		color: var(--muted);
	}
	button {
		margin: 8px 0 12px;
	}
</style>
