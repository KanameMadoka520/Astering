<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onDestroy, untrack } from 'svelte'
	import { frontend } from '../settings/preferred'
	import { patchUserSettingsRead } from '@sdk/sdk.gen'
	import type { JsonPatchOp } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	let {
		session,
		visible,
		zh,
		width = $bindable(),
	}: { session: Session; visible: boolean; zh: boolean; width: number } = $props()
	const min = 200,
		normal = 245
	let screen = $state(window.innerWidth)
	const max = $derived(Math.min(500, Math.round(screen * 0.43)))
	const initial = untrack(() => Number(frontend(session.user.settings).sidebar_width))
	let saved = Number.isInteger(initial) && initial >= min && initial <= 500 ? initial : normal
	let preferred = $state(saved)
	let drag = $state.raw<{ id: number; start: number; width: number }>()
	let failed = $state(false)
	let timer: ReturnType<typeof setTimeout> | undefined
	let queued: number | undefined
	let saving = false
	$effect(() => {
		width = Math.min(preferred, max)
		if (!visible) drag = undefined
	})
	$effect(() => {
		const next = Number(frontend(session.user.settings).sidebar_width)
		if (Number.isInteger(next) && next >= min && next <= 500 && next !== saved &&
			!untrack(() => drag || failed) && !saving && !timer) {
			preferred = saved = next
		}
	})
	onDestroy(() => clearTimeout(timer))

	// Serialize changes so a slower response cannot overwrite a later drag.
	async function persist() {
		clearTimeout(timer)
		timer = undefined
		queued = preferred
		if (saving) return
		saving = true
		failed = false
		try {
			while (queued !== undefined && !session.signal.aborted) {
				const next = queued
				queued = undefined
				if (next === saved) continue
				const { response, error } = await patchUserSettingsRead({
					client: session.client,
					signal: session.signal,
					throwOnError: false,
					headers: { 'Content-Type': 'application/merge-patch+json' },
					body: { frontend_settings: { sidebar_width: next } } as unknown as JsonPatchOp[],
				})
				session.check()
				if (response?.status !== 304 && (error || !response?.ok)) throw Error()
				saved = next
			}
		} catch {
			if (!session.signal.aborted) failed = true
		} finally {
			saving = false
		}
	}
	function begin(e: PointerEvent) {
		if (!e.isPrimary || e.button !== 0 || drag) return
		const grip = e.currentTarget as HTMLElement
		grip.focus({ preventScroll: true })
		grip.setPointerCapture(e.pointerId)
		drag = { id: e.pointerId, start: e.clientX, width }
	}
	function move(e: PointerEvent) {
		if (drag?.id !== e.pointerId) return
		width = Math.min(max, Math.max(min, drag.width + Math.round(e.clientX - drag.start)))
	}
	function cancel() {
		if (!drag) return
		width = Math.min(preferred, max)
		drag = undefined
	}
	function finish(e: PointerEvent) {
		if (drag?.id !== e.pointerId) return
		move(e)
		const changed = drag.width !== width
		drag = undefined
		if (changed) {
			preferred = width
			void persist()
		}
	}
	function key(e: KeyboardEvent) {
		if (drag) {
			if (e.key === 'Escape') {
				e.preventDefault()
				cancel()
			}
			return
		}
		const next =
			e.key === 'ArrowRight' || e.key === 'ArrowUp'
				? width + 16
				: e.key === 'ArrowLeft' || e.key === 'ArrowDown'
					? width - 16
					: e.key === 'Home'
						? min
						: e.key === 'End'
							? max
							: e.key === 'Enter'
								? normal
								: undefined
		if (next === undefined || e.altKey || e.ctrlKey || e.metaKey) return
		e.preventDefault()
		preferred = Math.min(max, Math.max(min, next))
		clearTimeout(timer)
		timer = setTimeout(() => void persist(), 500)
	}
</script>

<svelte:window bind:innerWidth={screen} />
{#if visible}
	<div
		class={['grip', { drag: !!drag }]}
		role="slider"
		aria-controls="rail"
		aria-valuetext={zh ? width + ' 像素' : width + ' pixels'}
		aria-valuenow={width}
		aria-valuemin={min}
		aria-valuemax={max}
		aria-label={zh ? '调整侧栏宽度' : 'Resize sidebar'}
		title={zh ? '拖动或按左右键调整，回车复位' : 'Drag or use arrow keys to resize. Enter resets the width.'}
		tabindex="0"
		onkeydown={key}
		onpointerdown={begin}
		onpointermove={move}
		onpointerup={finish}
		onpointercancel={cancel}
		onlostpointercapture={cancel}
	></div>
	{#if failed}
		<div class="problem" role="status">
			{zh ? '侧栏宽度未保存' : 'Sidebar width not saved'}
			<button class="action" onclick={() => void persist()}>{localize('sharing.retry', zh ? '重试' : 'Retry')}</button>
		</div>
	{/if}
{/if}

<style>
	.grip {
		position: relative;
		z-index: 2;
		flex: 0 0 10px;
		margin-inline: -5px;
		align-self: stretch;
		cursor: col-resize;
		touch-action: none;
		user-select: none;
		outline-offset: -3px;
	}
	.grip::after {
		content: '';
		position: absolute;
		inset: calc(50% - 18px) 3px;
		border-inline: 1px solid var(--muted);
		background: var(--surface);
	}
	.grip:is(:focus-visible, :hover, .drag)::after {
		inset-block: 0;
		background: var(--accent);
		border-color: var(--ink);
	}
	.problem {
		position: fixed;
		bottom: 1rem;
		left: 1rem;
		z-index: 4;
		padding: 8px;
		display: flex;
		align-items: center;
		gap: 8px;
		background: var(--surface);
		border: 1px solid var(--line);
		border-left: 4px solid var(--accent);
	}
</style>
