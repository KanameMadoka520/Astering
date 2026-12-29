<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import type { Snippet } from 'svelte'
	import Modal from '../drive/Modal.svelte'
	import type { Context, Prompt } from './model'
	import { describe } from './service'
	let {
		lang,
		nav,
		prompt,
		close,
		details,
		checking = false,
	}: {
		lang: Context['lang']
		nav: Context['nav']
		prompt: Prompt
		close: (failed: boolean) => void
		details?: Snippet
		checking?: boolean
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let value = $state(''),
		busy = $state(false),
		error = $state('')
	let enabled = $derived(
		!error && !busy && !checking && (prompt.confirm === undefined || value === prompt.confirm),
	)
	$effect(() => nav.guard(() => !busy))
	async function run() {
		if (!enabled) return
		busy = true
		try {
			await prompt.execute()
			busy = false
			close(false)
		} catch (e) {
			error = describe(e, zh)
		} finally {
			busy = false
		}
	}
</script>

<Modal
	{lang}
	title={prompt.title}
	kicker={zh ? '确认变更' : 'Review changes'}
	locked={busy}
	close={() => close(!!error)}
>
	<p class="notice">{prompt.text}</p>
	{#if details}{@render details()}{/if}
	{#if error}<p class="critical" role="alert">{error}</p>
	{:else if prompt.confirm !== undefined}<label class="field">
			{zh ? '输入完整的团队名称确认删除' : 'Enter the full team name to confirm deletion'}<strong
				class="row-name"
			>
				{prompt.confirm}
			</strong><input autocomplete="off" disabled={busy} bind:value />
		</label>{/if}
	{#snippet footer()}
		<button class="action frame" disabled={busy} onclick={() => close(!!error)}>
			{error ? (zh ? '关闭并刷新' : 'Close and refresh') : localize('misc.cancel', zh ? '取消' : 'Cancel')}
		</button>
		{#if !error}<button
				class={['action', prompt.danger ? 'danger' : 'solid']}
				disabled={!enabled}
				onclick={run}
			>
				{busy ? (zh ? '处理中…' : 'Working…') : prompt.label}
			</button>{/if}
	{/snippet}
</Modal>

<style>
	.field {
		margin-top: 12px;
	}
</style>
