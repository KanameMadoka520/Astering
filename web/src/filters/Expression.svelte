<script lang="ts">
	import { tick } from 'svelte'
	import type { Project } from '@sdk/types.gen'
	import { projectNames, projectRule, suggestion, replaceValue } from './expression'
	let { zh, projects, value = $bindable() }: { zh: boolean; projects: Project[]; value: string } = $props()
	const id = $props.id()
	let names = $derived(projectNames(projects))
	let shown = $derived(projectRule(value, names, true))
	let field: HTMLTextAreaElement
	let wrap: HTMLDivElement
	let slot = $state.raw<ReturnType<typeof suggestion>>()
	let day = $state('')
	let active = $state(0)
	let choices = $derived.by(() => {
		if (slot?.kind !== 'project') return []
		const search = slot.value.toLowerCase()
		return names.rows
			.filter((row) => row.title.toLowerCase().includes(search) || row.id === search)
			.slice(0, 12)
	})
	function inspect(allowDate = false) {
		const part = suggestion(field.value, field.selectionStart)
		active = 0
		slot = part?.kind === 'date' && !allowDate ? undefined : part
		day = slot?.kind === 'date' ? slot.value : ''
	}
	function input(e: Event) {
		const text = field.value
		value = projectRule(text, names, false)
		shown = text
		if ((e as InputEvent).isComposing) slot = undefined
		else inspect()
	}
	async function select(next: string) {
		if (!slot || !next) return
		const text = replaceValue(field.value, slot, next)
		const end = slot.from + next.length
		value = projectRule(text, names, false)
		shown = text
		slot = undefined
		await tick()
		field.focus({ preventScroll: true })
		field.setSelectionRange(end, end)
	}
	function choose(i: number) {
		const row = choices[i]
		if (row) void select(names.byId.get(row.id) ?? row.id)
	}
	function keys(e: KeyboardEvent) {
		if (e.isComposing || e.keyCode === 229) return
		if (e.key === 'Escape' && slot) {
			e.preventDefault()
			e.stopPropagation()
			slot = undefined
			field.focus({ preventScroll: true })
			return
		}
		if (e.currentTarget !== field) return
		if (e.altKey && e.key === 'ArrowDown') {
			e.preventDefault()
			inspect(true)
			if (slot?.kind === 'date') void tick().then(() => wrap.querySelector('input')?.focus())
			return
		}
		if (!choices.length) return
		if (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault()
			e.stopPropagation()
			if (e.key === 'Enter') choose(active)
			else active = (active + (e.key === 'ArrowUp' ? -1 : 1) + choices.length) % choices.length
		}
	}
	function outside(event: Event) {
		if (slot && event.target instanceof Node && !wrap.contains(event.target)) slot = undefined
	}
	$effect(() => {
		if (choices[active]) document.getElementById(id + '-' + active)?.scrollIntoView({ block: 'nearest' })
	})
</script>

<svelte:document onpointerdown={outside} onfocusin={outside} />
<div class="composer" bind:this={wrap}>
	<label>
		{zh ? '匹配条件' : 'Expression'}
		<textarea
			name="rule"
			rows="3"
			spellcheck="false"
			bind:this={field}
			value={shown}
			aria-autocomplete="list"
			aria-controls={choices.length ? id : undefined}
			aria-activedescendant={choices.length ? id + '-' + active : undefined}
			aria-keyshortcuts="Alt+ArrowDown"
			oninput={input}
			onclick={() => inspect(true)}
			onkeydown={keys}
			onkeyup={(event) => {
				if (['Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(event.key)) slot = undefined
			}}></textarea>
	</label>
	{#if choices.length}
		<div {id} role="listbox" aria-label={zh ? '匹配的项目' : 'Matching projects'}>
			{#each choices as row, i (row.id)}
				<div
					id={id + '-' + i}
					role="option"
					aria-selected={active === i}
					tabindex="-1"
					onmousedown={(e) => e.preventDefault()}
					onclick={() => choose(i)}
					onkeydown={(e) => {
						if (e.key === 'Enter') choose(i)
					}}
				>
					<bdi>{row.title}</bdi><small>#{row.id}</small>
				</div>
			{/each}
		</div>
	{:else if slot?.kind === 'date'}
		<div class="date">
			<label>
				{zh ? '调整日期' : 'Change date'} · {slot.field}
				<input type="date" bind:value={day} onkeydown={keys} />
			</label>
			<button class="action" type="button" disabled={!day} onclick={() => select(day)} onkeydown={keys}>
				{zh ? '应用' : 'Apply'}
			</button>
		</div>
	{/if}
</div>

<style>
	.composer {
		min-width: 0;
	}
	[role='listbox'],
	.date {
		border: 1px solid var(--ink);
		border-top: 3px solid var(--accent);
		background: var(--surface);
		padding: 3px;
		max-height: min(13rem, 33dvh);
		overflow: auto;
		overscroll-behavior: contain;
	}
	[role='option'] {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		cursor: pointer;
		padding: 7px;
		min-height: 36px;
		font-size: 0.925rem;
		overflow-wrap: anywhere;
	}
	[role='option']:hover {
		background: var(--paper);
	}
	[aria-selected='true'] {
		background: var(--accent);
		color: var(--hot);
		font-weight: 600;
	}
	.date {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		align-items: end;
		padding: 8px;
	}
	.date label {
		flex: 1;
	}
	@media (pointer: coarse) {
		[role='option'],
		.date button {
			min-height: 44px;
		}
	}
</style>
