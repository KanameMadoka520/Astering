<script lang="ts">
	import { FolderOpen, Paperclip, Upload } from '@lucide/svelte'
	import { tick } from 'svelte'

	let { zh, disabled, pick, drive }: { zh: boolean; disabled: boolean; pick: () => void; drive: () => void } =
		$props()
	let anchor = $state<HTMLDivElement>(),
		trigger = $state<HTMLButtonElement>(),
		menu = $state<HTMLDivElement>()
	let open = $state(false)
	const id = $props.id()
	let title = $derived(zh ? '添加附件' : 'Attach')

	async function show(last = false) {
		if (disabled) return
		open = true
		await tick()
		const items = menu?.querySelectorAll('button')
		items?.[last ? items.length - 1 : 0]?.focus()
	}
	function close(restore = false) {
		open = false
		if (restore) trigger?.focus()
	}
	function outside(event: Event) {
		if (open && event.target instanceof Node && !anchor?.contains(event.target)) close()
	}
	function activate(action: () => void) {
		if (disabled) return
		close(true)
		action()
	}
	function keys(event: KeyboardEvent) {
		const items = Array.from(menu?.querySelectorAll('button') ?? [])
		const active = items.findIndex((item) => item === document.activeElement)
		const last = items.length - 1
		let index: number
		switch (event.key) {
			case 'Escape':
				event.preventDefault()
				event.stopPropagation()
				close(true)
				return
			case 'ArrowDown':
				index = active < last ? active + 1 : 0
				break
			case 'ArrowUp':
				index = active > 0 ? active - 1 : last
				break
			case 'Home':
				index = 0
				break
			case 'End':
				index = last
				break
			default:
				return
		}
		event.preventDefault()
		items[index]?.focus()
	}
	$effect(() => {
		if (disabled) close()
	})
</script>

<svelte:document onpointerdown={outside} onfocusin={outside} />

<div class="attachment-actions" bind:this={anchor}>
	<button
		type="button"
		class="icon-key"
		bind:this={trigger}
		aria-disabled={disabled}
		aria-label={title}
		aria-haspopup="menu"
		aria-controls={open ? id : undefined}
		aria-expanded={open}
		{title}
		onclick={() => (open ? close(true) : void show())}
		onkeydown={(event) => {
			if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
			event.preventDefault()
			void show(event.key === 'ArrowUp')
		}}
	>
		<Paperclip size={17} />
	</button>
	{#if open}
		<div
			class="attachment-menu"
			bind:this={menu}
			role="menu"
			tabindex="-1"
			{id}
			aria-label={title}
			onkeydown={keys}
		>
			<button type="button" role="menuitem" tabindex="-1" onclick={() => activate(pick)}>
				<Upload size={17} />{zh ? '从设备上传' : 'Upload from this device'}
			</button>
			<button type="button" role="menuitem" tabindex="-1" onclick={() => activate(drive)}>
				<FolderOpen size={17} />{zh ? '从网盘选择' : 'Choose from Drive'}
			</button>
		</div>
	{/if}
</div>

<style>
	.attachment-actions {
		position: relative;
		flex: none;
	}
	button[aria-disabled='true'] {
		opacity: 0.45;
		cursor: default;
	}
	.attachment-menu {
		position: absolute;
		z-index: 2;
		inset: auto auto calc(100% + 6px) 0;
		display: grid;
		width: max-content;
		max-width: min(14rem, calc(100vw - 80px));
		border: 1px solid var(--ink);
		background: var(--surface);
		color: var(--ink);
		box-shadow: 0 6px 24px #0002;
		padding: 4px;
	}
	.attachment-menu button {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 44px;
		padding-inline: 8px;
		text-align: left;
	}
	.attachment-menu button:focus-visible,
	.attachment-menu button:hover {
		background: var(--ar-glow);
	}
</style>
