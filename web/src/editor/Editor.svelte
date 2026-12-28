<script lang="ts">
	import { onMount, tick } from 'svelte'
	import { Editor, type Extensions } from '@tiptap/core'
	import StarterKit from '@tiptap/starter-kit'
	import { TableKit } from '@tiptap/extension-table'
	import { Highlight } from '@tiptap/extension-highlight'
	import { Subscript } from '@tiptap/extension-subscript'
	import { Superscript } from '@tiptap/extension-superscript'
	import {
		Ellipsis,
		ChevronUp,
		Bold,
		Italic,
		Underline,
		Heading2,
		Quote,
		List,
		ListOrdered,
		ListChecks,
		Highlighter,
		Redo2,
		Table2,
		Code,
		CodeXml,
		Strikethrough,
		Subscript as SubscriptIcon,
		Superscript as SuperscriptIcon,
		Undo2,
		Link2,
		Unlink,
		Check,
	} from '@lucide/svelte'
	import { safeMarkup } from './clean'
	import Suggestions from './Suggestions.svelte'
	import type { Lang } from '../board/types'
	let {
		lang,
		initial,
		label,
		change,
		disabled = false,
		extension,
	}: {
		lang: Lang
		initial: string
		label: string
		change: (html: string) => void
		disabled?: boolean
		extension?: {
			people?: import('./suggestions').FindMembers
			extensions: Extensions
			clean: (html: string) => string
			ready?: (editor: Editor) => void | (() => void)
		}
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let mount: HTMLElement
	let toolbar: HTMLDivElement
	let linkInput = $state<HTMLInputElement>()
	let tabStop = $state('bold')
	let instance = $state.raw<Editor>()
	let active = $state.raw<string[]>([])
	let linking = $state(false),
		href = $state(''),
		bad = $state(false)
	const buttons = [
		['bold', '粗体', 'Bold', Bold, (e: Editor) => e.chain().focus().toggleBold().run()],
		['italic', '斜体', 'Italic', Italic, (e: Editor) => e.chain().focus().toggleItalic().run()],
		['underline', '下划线', 'Underline', Underline, (e: Editor) => e.chain().focus().toggleUnderline().run()],
		['highlight', '高亮', 'Highlight', Highlighter, (e: Editor) => e.chain().focus().toggleHighlight().run()],
		[
			'heading',
			'标题',
			'Heading',
			Heading2,
			(e: Editor) => e.chain().focus().toggleHeading({ level: 2 }).run(),
		],
		[
			'bulletList',
			'项目符号',
			'Bullet list',
			List,
			(e: Editor) => e.chain().focus().toggleBulletList().run(),
		],
		[
			'orderedList',
			'编号列表',
			'Numbered list',
			ListOrdered,
			(e: Editor) => e.chain().focus().toggleOrderedList().run(),
		],
		['blockquote', '引用', 'Quote', Quote, (e: Editor) => e.chain().focus().toggleBlockquote().run()],
		[
			'link',
			'链接',
			'Link',
			Link2,
			(e: Editor) => {
				if (linking) {
					closeLink()
					return
				}
				href = e.getAttributes('link').href ?? ''
				bad = false
				linking = true
				void tick().then(() => linkInput?.focus())
			},
		],
		['undo', '撤销', 'Undo', Undo2, (e: Editor) => e.chain().focus().undo().run()],
		['redo', '重做', 'Redo', Redo2, (e: Editor) => e.chain().focus().redo().run()],
	] as const
	const more = [
		[
			'taskList',
			'勾选清单',
			'Checklist',
			ListChecks,
			(e: Editor) => e.chain().focus().toggleTaskList().run(),
		],
		['code', '行内代码', 'Inline code', Code, (e: Editor) => e.chain().focus().toggleCode().run()],
		['codeBlock', '代码块', 'Code block', CodeXml, (e: Editor) => e.chain().focus().toggleCodeBlock().run()],
		['strike', '删除线', 'Strike', Strikethrough, (e: Editor) => e.chain().focus().toggleStrike().run()],
		[
			'subscript',
			'下标',
			'Subscript',
			SubscriptIcon,
			(e: Editor) => e.chain().focus().toggleSubscript().run(),
		],
		[
			'superscript',
			'上标',
			'Superscript',
			SuperscriptIcon,
			(e: Editor) => e.chain().focus().toggleSuperscript().run(),
		],
		[
			'table',
			'插入表格',
			'Insert table',
			Table2,
			(e: Editor) => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
		],
	] as const
	let expanded = $state(false)
	const prominent = new Set(['bold', 'heading', 'link', 'taskList', 'undo'])
	const visible = $derived(extension ? [...buttons, ...more] : buttons)
	function stops() {
		return Array.from(toolbar.querySelectorAll<HTMLButtonElement>('button:enabled')).filter(
			(button) => button.getClientRects().length,
		)
	}
	function focusTool(event: FocusEvent) {
		if (event.currentTarget instanceof HTMLButtonElement) tabStop = event.currentTarget.value
	}
	function toolbarKey(event: KeyboardEvent) {
		if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
		const items = stops()
		if (!items.length) return
		const index = items.findIndex((button) => button === event.currentTarget)
		const n = items.length
		let next: HTMLButtonElement | undefined
		switch (event.key) {
			case 'ArrowRight':
				next = items[(index + 1) % n]
				break
			case 'ArrowLeft':
				next = items[(index + n - 1) % n]
				break
			case 'Home':
				next = items[0]
				break
			case 'End':
				next = items[n - 1]
				break
			case 'Escape':
				if (!expanded) return
				expanded = false
				next = toolbar.querySelector<HTMLButtonElement>('.reveal') ?? items[0]
				break
			default:
				return
		}
		event.preventDefault()
		event.stopPropagation()
		next?.focus()
	}
	function toolbarKeys(node: HTMLButtonElement) {
		node.addEventListener('keydown', toolbarKey)
		return () => node.removeEventListener('keydown', toolbarKey)
	}
	async function toggleTools(event: MouseEvent) {
		expanded = !expanded
		if (!expanded) tabStop = 'more'
		if (expanded && event.detail === 0) {
			await tick()
			stops()
				.find((button) => button.classList.contains('advanced'))
				?.focus()
		}
	}
	onMount(() => {
		const screen = matchMedia('(max-width: 560px)')
		const reset = async () => {
			const focused = document.activeElement
			tabStop = 'bold'
			expanded = false
			if (!(focused instanceof HTMLButtonElement) || !toolbar.contains(focused)) return
			await tick()
			if (!toolbar.isConnected || (document.activeElement !== focused && document.activeElement !== document.body)) return
			const current = stops()
			if (current.includes(focused)) tabStop = focused.value
			else current[0]?.focus()
		}
		screen.addEventListener('change', reset)
		const clean = extension?.clean ?? safeMarkup
		const editor = new Editor({
			element: mount,
			extensions: [
				StarterKit.configure({ link: { openOnClick: false, autolink: false } }),
				TableKit,
				Highlight,
				Subscript,
				Superscript,
				...(extension?.extensions ?? []),
			],
			content: clean(initial),
			editorProps: {
				attributes: { 'aria-label': label, role: 'textbox', 'aria-multiline': 'true' },
				transformPastedHTML: (html) => safeMarkup(html),
			},
			onUpdate: ({ editor }) => change(editor.isEmpty ? '' : editor.getHTML()),
			onSelectionUpdate: ({ editor }) => sync(editor),
			onTransaction: ({ editor, transaction }) => {
				if (transaction.docChanged || transaction.storedMarksSet) sync(editor)
			},
		})
		function sync(e: Editor) {
			active = visible.filter(([key]) => e.isActive(key)).map(([key]) => key)
		}
		instance = editor
		sync(editor)
		const release = extension?.ready?.(editor)
		return () => {
			screen.removeEventListener('change', reset)
			release?.()
			editor.destroy()
		}
	})
	$effect(() => {
		if (instance) instance.setEditable(!disabled, false)
	})
	function closeLink() {
		linking = false
		instance?.view.focus()
	}
	function linkKey(e: KeyboardEvent) {
		if (e.isComposing || e.keyCode === 229) return
		if (e.key === 'Escape') {
			e.preventDefault()
			e.stopPropagation()
			closeLink()
		} else if (e.key === 'Enter' && e.currentTarget === linkInput) {
			e.preventDefault()
			link()
		}
	}
	function linkKeys(node: HTMLElement) {
		node.addEventListener('keydown', linkKey)
		return () => node.removeEventListener('keydown', linkKey)
	}
	function link() {
		if (!instance || disabled) return
		const address = href.trim()
		try {
			if (!/^(https?:\/\/|mailto:)/i.test(address)) throw new TypeError()
			new URL(address)
		} catch {
			bad = true
			return
		}
		instance.chain().focus().extendMarkRange('link').setLink({ href: address }).run()
		linking = false
	}
</script>

<div class="editor">
	<div
		bind:this={toolbar}
		class={{ tools: true, compact: !!extension && !expanded }}
		role="toolbar"
		aria-label={zh ? '文字格式' : 'Formatting'}
	>
		{#each visible as [key, cn, en, Icon, command]}
			<button
				type="button"
				value={key}
				tabindex={(tabStop === 'table' && active.includes('table') ? 'bold' : tabStop) === key ? 0 : -1}
				onfocus={focusTool}
				{@attach toolbarKeys}
				class={{ 'icon-key': true, advanced: !prominent.has(key) }}
				disabled={disabled || !instance || (key === 'table' && active.includes('table'))}
				aria-label={zh ? cn : en}
				title={zh ? cn : en}
				aria-pressed={active.includes(key)}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => {
					if (!instance) return
					command(instance)
					if (key !== 'link') instance.view.focus()
				}}
			>
				<Icon size={16} />
			</button>
		{/each}
		{#if extension}<button
				type="button"
				value="more"
				tabindex={tabStop === 'more' ? 0 : -1}
				onfocus={focusTool}
				{@attach toolbarKeys}
				class="icon-key reveal"
				aria-expanded={expanded}
				aria-label={expanded
					? zh
						? '收起格式工具'
						: 'Fewer formatting tools'
					: zh
						? '更多格式工具'
						: 'More formatting tools'}
				onmousedown={(e) => e.preventDefault()}
				onclick={toggleTools}
			>
				{#if expanded}<ChevronUp size={16} />{:else}<Ellipsis size={16} />{/if}
			</button>{/if}
	</div>
	{#if extension && active.includes('table')}
		<div class="tools">
			<button
				class="action"
				type="button"
				{disabled}
				onclick={() => instance?.chain().focus().addRowAfter().run()}
			>
				{zh ? '加一行' : 'Add row'}
			</button>
			<button
				class="action"
				type="button"
				{disabled}
				onclick={() => instance?.chain().focus().addColumnAfter().run()}
			>
				{zh ? '加一列' : 'Add column'}
			</button>
			<button
				class="action"
				type="button"
				{disabled}
				onclick={() => instance?.chain().focus().deleteRow().run()}
			>
				{zh ? '删除行' : 'Delete row'}
			</button>
			<button
				class="action"
				type="button"
				{disabled}
				onclick={() => instance?.chain().focus().deleteColumn().run()}
			>
				{zh ? '删除列' : 'Delete column'}
			</button>
			<button
				class="action"
				type="button"
				{disabled}
				onclick={() => instance?.chain().focus().deleteTable().run()}
			>
				{zh ? '删除表格' : 'Delete table'}
			</button>
		</div>
	{/if}
	{#if linking}
		<div class="tools">
			<input
				bind:this={linkInput}
				bind:value={href}
				oninput={() => (bad = false)}
				{disabled}
				aria-label={zh ? '链接地址' : 'Link URL'}
				placeholder="https://"
				{@attach linkKeys}
			/>
			<button
				type="button"
				class="icon-key"
				aria-label={zh ? '插入链接' : 'Insert link'}
				{disabled}
				{@attach linkKeys}
				onclick={link}
			>
				<Check size={18} />
			</button>
			<button
				type="button"
				class="icon-key"
				aria-label={zh ? '移除链接' : 'Remove link'}
				{disabled}
				{@attach linkKeys}
				onclick={() => {
					instance?.chain().focus().extendMarkRange('link').unsetLink().run()
					linking = false
				}}
			>
				<Unlink size={18} />
			</button>
			{#if bad}<span role="alert">
					{zh ? '请输入完整的 HTTP、HTTPS 或 mailto: 链接。' : 'Enter a complete HTTP, HTTPS, or mailto: link.'}
				</span>{/if}
		</div>
	{/if}
	<div bind:this={mount} class="surface"></div>
	{#if instance && !disabled}
		<Suggestions editor={instance} {zh} lists={!!extension} people={extension?.people} />
	{/if}
</div>

<style>
	.editor {
		background: var(--surface);
		border: 1px solid var(--line);
		min-width: 0;
	}
	.editor:focus-within {
		border-color: var(--ink);
	}
	.tools {
		display: flex;
		flex-wrap: wrap;
		border-bottom: 1px solid var(--line);
		padding: 3px;
		background: var(--paper);
		align-items: center;
	}
	.tools:first-child {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(40px, 1fr));
		justify-items: center;
	}
	.tools input {
		flex: 1;
		min-width: 0;
		background: var(--surface);
		padding: 7px;
		color: var(--ink);
		border: 1px solid var(--line);
		font-size: 1rem;
	}
	.icon-key {
		height: 36px;
		width: 36px;
	}
	.icon-key[aria-pressed='true'] {
		color: var(--hot);
		background: var(--accent);
	}
	.surface :global(.tiptap) {
		overflow: auto;
		min-height: 145px;
		max-height: 40dvh;
		padding: 14px;
		font-size: 1rem;
		line-height: 1.65;
		overflow-wrap: anywhere;
		outline: none;
	}
	.surface :global(.tiptap p) {
		margin: 0.2em 0;
	}
	.surface :global(.tiptap a) {
		color: var(--blue);
		text-decoration: underline;
	}
	.surface :global(.tiptap table) {
		border-collapse: collapse;
	}
	.surface :global(.tiptap td),
	.surface :global(.tiptap th) {
		border: 1px solid var(--line);
		padding: 6px;
	}
	@media (pointer: coarse) {
		.icon-key {
			min-height: 44px;
			width: min(44px, 100%);
		}
	}

	.surface :global(.tiptap ul[data-type='taskList']) {
		list-style: none;
		padding: 0;
	}
	.surface :global(.tiptap li[data-checked]) {
		display: flex;
		align-items: flex-start;
		gap: 0.45rem;
	}
	.surface :global(.tiptap li[data-checked] > label) {
		display: grid;
		place-items: center;
		min-height: 2rem;
		width: 1.8rem;
		flex: none;
		cursor: pointer;
	}
	.surface :global(.tiptap li[data-checked] > label input) {
		width: 1.2rem;
		height: 1.2rem;
		margin: 0;
		accent-color: var(--blue);
	}
	.surface :global(.tiptap li[data-checked] > div) {
		flex: 1;
		min-width: 0;
	}
	.surface :global(.tiptap li[data-checked='true'] > div > p) {
		color: var(--muted);
		text-decoration: line-through;
	}
	.reveal {
		display: none;
	}
	@media (max-width: 560px) {
		.compact .advanced {
			display: none;
		}
		.tools .reveal {
			display: inline-flex;
		}
	}
</style>
