<script lang="ts">
	import { CalendarCheck, FolderTree, Plus, Settings2, Sun } from '@lucide/svelte'
	import type { Snippet } from 'svelte'
	import { starts, type Start } from './welcome'

	let {
		zh,
		busy,
		drafting,
		enabled,
		configured,
		configure,
		loaded,
		choose,
		settings,
		recent,
	}: {
		zh: boolean
		busy: boolean
		drafting: boolean
		enabled: boolean
		configured: boolean
		configure: (trigger: HTMLButtonElement) => void
		loaded: boolean
		choose: (value: Start) => void
		settings: () => void
		recent?: Snippet
	} = $props()
	const icons = [Sun, CalendarCheck, FolderTree, Plus]
</script>

<div class="ar-landing">
	<section class="ar-welcome">
		<div class="ar-intro">
			<div class="ar-emblem" aria-hidden="true">
				<svg viewBox="0 0 202 118" fill="none" stroke="currentColor">
					{#each Array(10) as _, i}
						<ellipse
							cx="101"
							cy="59"
							rx={38 + i * 6}
							ry={9 + i * 4}
							transform="rotate(-16 101 59)"
							opacity={1 - i * 0.06}
						/>
					{/each}
					<path d="M0 59H202M101 1V117M13 21h12m-6-6v12M177 97h12m-6-6v12" stroke-dasharray="3 3" />
					<path
						d="M101 11Q105 55 149 59Q105 63 101 107Q97 63 53 59Q97 55 101 11Z"
						fill="var(--accent)"
						stroke-width="2"
					/>
					<circle cx="158" cy="23" r="4" fill="currentColor" />
				</svg>
			</div>
			<div>
				<h1>{zh ? '今天想从哪儿开始？' : 'Where shall we start?'}</h1>
				<p>
					{#if loaded && !enabled}
						{zh
							? '先添加一个文字模型，或选择管理员共享的连接。'
							: 'Connect a chat model or choose one shared by your administrator.'}
					{:else if loaded && !configured}
						{zh ? '选一个可用的文字模型，再发送你的消息。' : 'Choose an available chat model before sending.'}
					{:else if drafting}
						{zh
							? '确认内容、模型与权限后再发送。'
							: 'Check your message, model and permissions before sending.'}
					{:else}
						{zh ? '可以直接说，也可以选一个例子改写。' : 'Type, speak or start from an example.'}
					{/if}
				</p>
			</div>
		</div>
		{#if loaded && !enabled}
			<button class="action solid" onclick={settings}>
				<Settings2 size={17} />{zh ? '设置模型与语音' : 'Set up AI and speech'}
			</button>
		{:else if loaded && !configured}
			<button class="action solid" disabled={busy} onclick={(event) => configure(event.currentTarget)}>
				<Settings2 size={17} />{zh ? '选择模型' : 'Choose a model'}
			</button>
		{:else if !drafting}
			<div class="ar-starts" role="group" aria-label={zh ? '起步建议' : 'Suggested prompts'}>
				{#each starts as cue, index (cue.id)}
					{const Icon = $derived(icons[index])}
					<button data-cue={cue.id} disabled={busy || !enabled} onclick={() => choose(cue)}>
						<Icon size={17} /><span>{cue.label[zh ? 0 : 1]}</span>
						{#if cue.plan}<small>{zh ? '逐项审核' : 'Review each'}</small>{/if}
					</button>
				{/each}
			</div>
		{/if}
		{@render recent?.()}
	</section>
</div>
