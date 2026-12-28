<script lang="ts">
	import type { Lang } from '../board/types'
	import Modal from '../drive/Modal.svelte'
	let { lang, pending = false, close, discard }: { lang: Lang; pending?: boolean; close: () => void; discard: () => void } = $props()
	let zh = $derived(lang === 'zh-CN')
</script>

<Modal {lang} {close} title={zh ? '关闭快速新建' : 'Close quick entry'} kicker={zh ? '新建任务' : 'New task'}>
	<p>{pending
		? zh
			? '仍有未完成或未确认的操作。关闭前请复制需要保留的输入，并到项目中核对任务。'
			: 'Some changes are unfinished or unconfirmed. Copy any text you need and check the project for the tasks before closing.'
		: zh ? '关闭将丢弃尚未创建的任务草稿。' : 'Closing discards the unsaved task draft.'}</p>
	{#snippet footer()}
		<button class="action frame" onclick={close}>{zh ? '继续编辑' : 'Keep open'}</button>
		<button class="action solid" onclick={discard}>{zh ? '确认关闭' : 'Confirm close'}</button>
	{/snippet}
</Modal>
