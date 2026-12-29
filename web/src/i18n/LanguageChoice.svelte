<script lang="ts">
	import { Languages } from '@lucide/svelte'
	import {
		baseLanguage,
		labelLanguage,
		languages,
		locales,
		type ChangeLanguage,
		type Locale,
	} from './locales'
	import { localize, messages } from './messages.svelte'
	let { language, compact = false }: { language: ChangeLanguage; compact?: boolean } = $props()
	let zh = $derived(baseLanguage(messages.choice) === 'zh-CN')
	let caption = $derived(localize('user.settings.general.language', zh ? '显示语言' : 'Language'))
</script>

<span class={['language-choice', { compact }]}>
	<Languages size={17} aria-hidden="true" />
	<select
		aria-label={caption}
		title={languages[messages.choice]}
		value={messages.choice}
		onchange={(event) => language(event.currentTarget.value as Locale)}
	>
		{#each locales as code}
			<option lang={labelLanguage(code)} value={code} dir="auto">{languages[code]}</option>
		{/each}
	</select>
</span>
{#if messages.error}
	<button class="action issue" type="button" onclick={() => language(messages.choice)}>
		{zh ? '语言包加载失败，重试' : 'Retry language download'}
	</button>
{/if}

<style>
	.language-choice {
		display: inline-flex;
		align-items: center;
		min-width: 0;
		max-width: 100%;
		gap: 7px;
		position: relative;
	}
	select {
		max-width: min(100%, 12em);
		min-width: 0;
		min-height: 40px;
		text-overflow: ellipsis;
	}
	.compact {
		flex: 0 0 42px;
		justify-content: center;
		height: 42px;
	}
	.compact:focus-within {
		outline: 2px solid currentColor;
	}
	.compact select {
		opacity: 0;
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		cursor: pointer;
	}
	@media (max-width: 500px) {
		select {
			max-width: 8.5em;
		}
	}
</style>
