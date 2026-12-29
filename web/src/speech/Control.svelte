<script module lang="ts">
	type PanelModule = typeof import('./Panel.svelte')
	// Reuse only the public module. Each opening still requests this session's capabilities.
	let panelCode: PanelModule | undefined
</script>

<script lang="ts">
	import { openView } from '../core/viewLoader'
	import { navigationCapabilities } from '@sdk/sdk.gen'
	import type { NavigationCapabilities } from '@sdk/types.gen'
	import { onDestroy } from 'svelte'
	import { HoldButton, type Hold } from './hold.svelte'
	import { VoiceTrail } from './trail'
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
		shortcut = false,
	}: {
		session: Session
		lang: 'zh-CN' | 'en'
		nav?: Navigation
		ondictate?: (text: string) => boolean
		tidy?: import('./tidy.svelte').Tidier
		disabled?: boolean
		shortcut?: boolean
	} = $props()
	let panel = $state.raw<PanelModule | Promise<PanelModule>>()
	let check = $state.raw<Promise<NavigationCapabilities | undefined>>()
	let launch: AbortController | undefined
	let condition = $state<'loading' | 'failed' | 'idle'>('idle')
	let promptOnly = $state(false)
	let settingsRequest = $state(0)
	export function openSettings() {
		if (ondictate || disabled || session.signal.aborted) return
		if (condition === 'failed') dismiss()
		settingsRequest++
		if (!panel) load()
	}
	const trail = new VoiceTrail()
	$effect(() => {
		if (!ondictate && nav) trail.visit(nav.url, session.signal)
	})
	function load() {
		// During the code download request only account capability flags.
		// Resolve failures here, including when the panel never mounts.
		launch?.abort()
		const controller = (launch = new AbortController())
		check = navigationCapabilities({
			client: session.client,
			signal: AbortSignal.any([controller.signal, session.signal]),
		}).then(
			({ data }) => data,
			() => undefined,
		)
		if (panelCode) {
			condition = 'idle'
			panel = panelCode
			return
		}
		condition = 'loading'
		const request = openView('speech/Panel', () => import('./Panel.svelte'))
		panel = request
		void request.then(
			(module) => {
				if (!import.meta.env.DEV) panelCode = module
				if (request === panel) condition = 'idle'
			},
			() => {
				controller.abort()
				if (request === panel) condition = 'failed'
			},
		)
	}
	let zh = $derived(lang === 'zh-CN')
	let title = $derived(ondictate ? (zh ? '语音输入' : 'Dictate') : zh ? '语音控制' : 'Voice control')
	let held = $state.raw<Hold>()
	function close() {
		launch?.abort()
		launch = undefined
		check = undefined
		condition = 'idle'
		panel = undefined
		held = undefined
		promptOnly = false
		settingsRequest = 0
	}
	const button = new HoldButton(
		() => !!ondictate && !panel && !disabled && !session.signal.aborted,
		(hold) => {
			held = hold
			load()
		},
		close,
	)
	function toggle(e: MouseEvent) {
		if (button.eat(e)) {
			e.preventDefault()
			return
		}
		if (condition === 'failed') {
			dismiss()
			load()
		} else if (panel) dismiss()
		else if (!disabled) load()
	}
	function dismiss() {
		button.cancel()
		close()
	}
	$effect(() => {
		if (!shortcut || ondictate) return
		function keydown(event: KeyboardEvent) {
			if (
				!event.altKey ||
				(event.key.toLowerCase() !== 'j' && event.code !== 'KeyJ') ||
				event.ctrlKey ||
				event.metaKey ||
				event.shiftKey ||
				event.getModifierState('AltGraph') ||
				event.defaultPrevented ||
				event.repeat ||
				event.isComposing ||
				event.keyCode === 229 ||
				disabled ||
				panel ||
				session.signal.aborted ||
				document.querySelector('dialog[open]')
			)
				return
			const target = event.target
			if (
				target instanceof HTMLElement &&
				(target.isContentEditable ||
					target.closest('input, textarea, select, [role=textbox], [role=combobox]'))
			)
				return
			event.preventDefault()
			promptOnly = true
			load()
		}
		window.addEventListener('keydown', keydown)
		return () => window.removeEventListener('keydown', keydown)
	})
	onDestroy(dismiss)
</script>

<button
	class={['icon-key', { 'dictation-control': !!ondictate, holding: held?.active }]}
	disabled={disabled && !panel}
	title={ondictate
		? zh
			? '点击设置语音，长按说话，上滑取消'
			: 'Tap for dictation. Hold to speak, slide up to cancel.'
		: title}
	aria-label={condition === 'failed' ? (zh ? '重新加载语音' : 'Retry loading voice') : title}
	aria-busy={condition === 'loading'}
	aria-expanded={!!panel}
	aria-haspopup="dialog"
	aria-keyshortcuts={shortcut ? 'Alt+J' : undefined}
	onpointerdown={(e) => button.down(e)}
	onpointermove={(e) => button.move(e)}
	onpointerup={(e) => button.up(e)}
	onpointercancel={(e) => button.up(e, true)}
	onlostpointercapture={(e) => button.up(e, true)}
	oncontextmenu={(e) => {
		if (ondictate) e.preventDefault()
	}}
	onclick={toggle}
>
	{#if condition === 'idle'}<Mic size={18} />{:else}<RotateCw size={17} />{/if}
</button>
{#if panel}
	{#await panel then module}
		<module.default
			{session}
			{lang}
			{nav}
			{trail}
			{ondictate}
			{tidy}
			{held}
			{promptOnly}
			{settingsRequest}
			{check}
			onclose={dismiss}
		/>
	{:catch}
		<small class="sr-only" role="status">
			{zh ? '语音加载失败，点击重试' : 'Could not load voice. Tap to retry.'}
		</small>
	{/await}
{/if}

<style>
	.dictation-control {
		touch-action: none;
		user-select: none;
		-webkit-touch-callout: none;
	}
	.dictation-control.holding {
		background: var(--accent);
		color: #141414;
	}
</style>
