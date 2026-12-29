<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import type { Lang } from '../board/types'
	import Modal from '../drive/Modal.svelte'
	let { lang, pending = false, original, standalone = false, close, discard }: {
		lang: Lang
		pending?: boolean
		original?: string
		standalone?: boolean
		close: () => void
		discard: () => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let reviewing = $derived(original !== undefined)
	let ending = $derived(reviewing && !standalone)
	let copyResult = $state<'copied' | 'failed'>()
	async function copy() {
		if (original === undefined) return
		try {
			await navigator.clipboard.writeText(original)
			copyResult = 'copied'
		} catch {
			copyResult = 'failed'
		}
	}
</script>

<Modal
	{lang}
	{close}
	title={ending
		? zh ? '结束本次恢复' : 'End this recovery'
		: localize('misc.closeQuickActions', zh ? '关闭快速新建' : 'Close quick entry')}
	kicker={localize('quickActions.cmds.newTask', zh ? '新建任务' : 'New task')}
>
	{#if reviewing}
		<p>{zh
			? '服务端可能已经创建了这些任务。请先核对项目。结束恢复会清除本次已提交的输入。'
			: 'The server may have created these tasks. Check the project first. Ending recovery clears the submitted input.'}</p>
		<textarea rows="4" readonly value={original} aria-label={zh ? '本次提交的原文' : 'Original submitted input'}></textarea>
		<button class="action frame" onclick={copy}>{localize('misc.copy', zh ? '复制原文' : 'Copy original input')}</button>
		{#if copyResult}<p role="status">{copyResult === 'copied'
			? (zh ? '已复制原文。' : 'Original input copied.')
			: (zh ? '无法自动复制，请选中文本并手动复制。' : 'Select the original input and copy it manually.')}</p>{/if}
	{:else}<p>{pending
		? zh
			? '仍有未完成或未确认的操作。关闭前请复制需要保留的输入，并到项目中核对任务。'
			: 'Some changes are unfinished or unconfirmed. Copy any text you need and check the project for the tasks before closing.'
		: zh ? '关闭将丢弃尚未创建的任务草稿。' : 'Closing discards the unsaved task draft.'}</p>{/if}
	{#snippet footer()}
		<button class="action frame" onclick={close}>{ending ? (zh ? '继续核对' : 'Keep reviewing') : (zh ? '继续编辑' : 'Keep open')}</button>
		<button class="action solid" onclick={discard}>
			{localize('misc.confirm', ending ? (zh ? '确认结束' : 'Confirm end') : zh ? '确认关闭' : 'Confirm close')}
		</button>
	{/snippet}
</Modal>

<style>
	textarea {
		box-sizing: border-box;
		width: 100%;
		margin-block: 0.75rem;
		padding: 0.5rem;
		font: inherit;
		color: var(--ink);
		background: var(--surface);
		border: 1px solid var(--line);
	}
</style>
