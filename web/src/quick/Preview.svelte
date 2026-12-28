<script lang="ts">
	import { openView } from '../core/viewLoader'
	import type { ComponentProps } from 'svelte'
	import type ReviewPanel from './Review.svelte'
	import Modal from '../drive/Modal.svelte'
	let props: ComponentProps<typeof ReviewPanel> = $props()
	const panel = openView('quick/Review', () => import('./Review.svelte'))
	let zh = $derived(props.lang === 'zh-CN')
</script>

{#await panel}
	<Modal
		title={zh ? '正在打开预览…' : 'Opening preview…'}
		kicker="ASTERING / QUICK ENTRY"
		lang={props.lang}
		close={props.close}
	>
		<progress></progress>
	</Modal>
{:then module}
	<module.default {...props} />
{:catch}
	<Modal
		title={zh ? '无法打开预览' : 'Could not load preview'}
		kicker="ASTERING / QUICK ENTRY"
		lang={props.lang}
		close={props.close}
	>
		<p role="alert">
			{zh ? '未创建任何任务。请检查网络后重试。' : 'No tasks created. Check your connection and try again.'}
		</p>
	</Modal>
{/await}
