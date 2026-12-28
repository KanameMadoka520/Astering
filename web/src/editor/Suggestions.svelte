<script lang="ts">
	import { onMount, tick } from 'svelte'
	import type { Editor } from '@tiptap/core'
	import {
		commands,
		emoji,
		format,
		target,
		type FindMembers,
		type Member,
		mentionContent,
	} from './suggestions'

	let { editor, zh, lists, people }: { editor: Editor; zh: boolean; lists: boolean; people?: FindMembers } =
		$props()
	type Row = { key: string; label: string; glyph?: string; member?: Member }
	const id = $props.id()
	let popup = $state<HTMLDivElement>()
	let rows = $state.raw<Row[]>([])
	let active = $state(0)
	let anchor: ReturnType<typeof target>
	let revision = 0
	let waiting: AbortController | undefined
	let timer: ReturnType<typeof setTimeout> | undefined

	function close() {
		clearTimeout(timer)
		waiting?.abort()
		waiting = undefined
		revision++
		anchor = undefined
		rows = []
	}
	function position() {
		if (!popup || !anchor || editor.isDestroyed) return
		const at = editor.view.coordsAtPos(anchor.from)
		const bounds = editor.view.dom.getBoundingClientRect()
		const viewport = window.visualViewport
		const left = viewport?.offsetLeft ?? 0,
			top = viewport?.offsetTop ?? 0
		const right = left + (viewport?.width ?? innerWidth),
			bottom = top + (viewport?.height ?? innerHeight)
		const hidden = at.bottom < Math.max(top, bounds.top) || at.top > Math.min(bottom, bounds.bottom)
		popup.style.visibility = hidden ? 'hidden' : 'visible'
		const below = bottom - at.bottom - 10,
			above = at.top - top - 10
		const flip = below < Math.min(popup.scrollHeight, 172) && above > below
		popup.style.maxHeight = Math.max(44, Math.min(220, flip ? above : below)) + 'px'
		popup.style.left = Math.max(left + 6, Math.min(at.left, right - popup.offsetWidth - 6)) + 'px'
		popup.style.top = (flip ? at.top - popup.offsetHeight - 4 : at.bottom + 4) + 'px'
	}

	function suggest() {
		const range = target(editor)
		close()
		if (!range) return
		if (range.raw.startsWith('@')) {
			if (!people) return
			waiting = new AbortController()
			const signal = waiting.signal
			timer = setTimeout(() => void show(range, signal), 150)
		} else void show(range)
	}
	async function show(range: NonNullable<ReturnType<typeof target>>, signal?: AbortSignal) {
		const current = revision
		const q = range.raw.slice(1)
		try {
			const choices =
				signal && people
					? (await people(q, signal)).map((member) => ({
							key: member.id,
							member,
							label: '@' + member.id + (member.label === member.id ? '' : ' · ' + member.label),
						}))
					: range.raw.startsWith(':')
						? (await emoji(q)).map(({ glyph, key }) => ({ key, label: ':' + key + ':', glyph }))
						: commands(q, zh, lists)
			if (revision !== current || signal?.aborted) return
			waiting = undefined
			if (!choices.length) {
				close()
				return
			}
			anchor = range
			rows = choices
			active = 0
			await tick()
			if (revision === current) position()
		} catch {
			if (revision === current) close()
		}
	}
	function choose(item: Row) {
		const here = target(editor)
		if (!here || !anchor || anchor.from !== here.from || anchor.raw !== here.raw) {
			close()
			return
		}
		close()
		const range = { from: here.from, to: here.to }
		if (item.member) editor.chain().focus().insertContentAt(range, mentionContent(item.member)).run()
		else if (item.glyph) editor.chain().focus().insertContentAt(range, item.glyph).run()
		else format(editor, range, item.key)
	}
	function keydown(event: KeyboardEvent) {
		if (
			(!rows.length && !(waiting && event.key === 'Escape')) ||
			event.isComposing ||
			event.keyCode === 229 ||
			event.metaKey ||
			event.ctrlKey ||
			event.altKey
		)
			return
		if (event.key === 'Tab') {
			close()
			return
		}
		if (!['Escape', 'ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return
		if (popup?.style.visibility === 'hidden' && event.key !== 'Escape') {
			close()
			return
		}
		event.preventDefault()
		event.stopImmediatePropagation()
		if (event.key === 'Escape') close()
		else if (event.key === 'Enter') choose(rows[active])
		else active = (active + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length
	}
	onMount(() => {
		const element = editor.view.dom
		const finish = () =>
			requestAnimationFrame(() => {
				if (element.isConnected && !editor.isDestroyed) void suggest()
			})
		editor.on('update', suggest)
		editor.on('selectionUpdate', close)
		editor.on('blur', close)
		element.addEventListener('keydown', keydown, true)
		element.addEventListener('compositionstart', close)
		element.addEventListener('compositionend', finish)
		return () => {
			close()
			editor.off('update', suggest)
			editor.off('selectionUpdate', close)
			editor.off('blur', close)
			element.removeEventListener('keydown', keydown, true)
			element.removeEventListener('compositionstart', close)
			element.removeEventListener('compositionend', finish)
		}
	})
	$effect(() => {
		const list = popup
		if (!list || editor.isDestroyed) return
		const field = editor.view.dom
		field.setAttribute('aria-controls', id)
		field.setAttribute('aria-autocomplete', 'list')
		list.showPopover?.()
		position()
		const controller = new AbortController()
		const signal = controller.signal
		document.addEventListener('scroll', position, { capture: true, signal })
		window.addEventListener('resize', position, { signal })
		window.visualViewport?.addEventListener('resize', position, { signal })
		window.visualViewport?.addEventListener('scroll', position, { signal })
		return () => {
			controller.abort()
			field.removeAttribute('aria-controls')
			field.removeAttribute('aria-autocomplete')
			field.removeAttribute('aria-activedescendant')
		}
	})
	$effect(() => {
		const item = popup?.children[active]
		if (!item || editor.isDestroyed) return
		editor.view.dom.setAttribute('aria-activedescendant', item.id)
		item.scrollIntoView({ block: 'nearest' })
	})
</script>

{#if rows.length}
	<div
		bind:this={popup}
		{id}
		popover="manual"
		class="suggestions"
		role="listbox"
		aria-label={zh ? '输入建议' : 'Suggestions'}
	>
		{#each rows as row, i}
			<div
				id={id + '-' + i}
				role="option"
				aria-selected={i === active}
				tabindex="-1"
				onmousedown={(e) => e.preventDefault()}
				onclick={() => choose(row)}
				onkeydown={(e) => {
					if (e.key === 'Enter') choose(row)
				}}
			>
				{#if row.glyph}<span>{row.glyph}</span>{/if}
				<bdi>{row.label}</bdi>
			</div>
		{/each}
	</div>
{/if}

<style>
	.suggestions {
		position: fixed;
		inset: auto;
		margin: 0;
		padding: 3px;
		z-index: 5;
		width: max-content;
		min-width: min(12rem, 90vw);
		max-width: min(19rem, 94vw);
		border: 1px solid var(--ink);
		background: var(--surface);
		color: var(--ink);
		box-shadow: 3px 4px 0 color-mix(in srgb, var(--ink) 14%, transparent);
		max-height: 220px;
		overflow: auto;
		overscroll-behavior: contain;
	}
	[role='option'] {
		display: flex;
		align-items: center;
		gap: 0.65rem;
		min-height: 36px;
		padding: 4px 10px;
		font-size: 0.875rem;
		overflow-wrap: anywhere;
		cursor: pointer;
	}
	[role='option']:hover {
		background: var(--paper);
	}
	[aria-selected='true'] {
		background: var(--accent);
		color: var(--hot);
		font-weight: 650;
	}
	span {
		font-size: 1.2rem;
	}
	@media (pointer: coarse) {
		[role='option'] {
			min-height: 44px;
		}
	}
</style>
