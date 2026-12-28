<script lang="ts">
	import { openView } from '../core/viewLoader'
	import type { SectionContext, Space, Entry } from './model'
	let {
		lang,
		session,
		nav,
		verifyAccess,
		space,
		item,
		screen,
	}: SectionContext & {
		space?: Space
		item?: Entry
		screen: string
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	const open = (name: string) =>
		name === 'settings' || name === 'new'
			? openView('compass/Settings', () => import('./Settings.svelte'))
			: name === 'reader'
				? openView('compass/Reader', () => import('./Reader.svelte'))
				: name === 'history'
					? openView('compass/History', () => import('./History.svelte'))
					: openView('compass/Writer', () => import('./Writer.svelte'))
	let attempt = $state(0)
</script>

{#key attempt}
	{#await open(screen)}<div class="stage" role="status">{zh ? '正在打开…' : 'Opening…'}</div>
	{:then part}
		{#if space || screen === 'new'}
			<part.default {lang} {session} {nav} {space} {item} {verifyAccess} />
		{/if}
	{:catch}
		<div class="stage">
			<button class="action frame" onclick={() => attempt++}>
				{zh ? '加载失败，重试' : 'Failed to load. Retry'}
			</button>
		</div>
	{/await}
{/key}
