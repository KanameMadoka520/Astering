<script lang="ts">
	import { Mic, RotateCw } from '@lucide/svelte'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Session } from '../core/session'
	let {
		session,
		lang,
		nav,
		ondictate,
		tidy,
		disabled = false,
	}: {
		session: Session
		lang: 'zh-CN' | 'en'
		nav?: Navigation
		ondictate?: (text: string) => boolean
		tidy?: import('./tidy.svelte').Tidier
		disabled?: boolean
	} = $props()
	let panel = $state.raw<Promise<typeof import('./Panel.svelte')>>()
	let zh = $derived(lang === 'zh-CN')
	let title = $derived(ondictate ? (zh ? '语音输入' : 'Dictate') : zh ? '语音控制' : 'Voice control')
	const open = () => (panel = import('./Panel.svelte'))
</script>

{#if panel}
	{#await panel}
		<button class="icon-key" disabled aria-label={title} aria-busy="true"><Mic size={18} /></button>
	{:then module}
		<button class="icon-key" aria-label={title} aria-expanded={true} onclick={() => (panel = undefined)}>
			<Mic size={18} />
		</button>
		<module.default {session} {lang} {nav} {ondictate} {tidy} onclose={() => (panel = undefined)} />
	{:catch}
		<button
			class="icon-key"
			title={zh ? '重新加载' : 'Retry loading'}
			aria-label={zh ? '重新加载' : 'Retry loading'}
			onclick={open}
		>
			<RotateCw size={17} />
		</button>
	{/await}
{:else}
	<button class="icon-key" {disabled} {title} aria-label={title} aria-haspopup="dialog" onclick={open}>
		<Mic size={18} />
	</button>
{/if}
