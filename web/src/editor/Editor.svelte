<script lang="ts">
	import { onMount } from 'svelte'
	import { Editor } from '@tiptap/core'
	import StarterKit from '@tiptap/starter-kit'
	import { TableKit } from '@tiptap/extension-table'
	import { Highlight } from '@tiptap/extension-highlight'
	import { Subscript } from '@tiptap/extension-subscript'
	import { Superscript } from '@tiptap/extension-superscript'
	import {
		Bold,
		Italic,
		Underline,
		Heading2,
		Quote,
		List,
		ListOrdered,
		Highlighter,
		Redo2,
		Undo2,
		Link2,
		Unlink,
		Check,
	} from '@lucide/svelte'
	import { safeMarkup } from './clean'
	import type { Lang } from '../board/types'
	let {
		lang,
		initial,
		label,
		change,
		disabled = false,
	}: {
		lang: Lang
		initial: string
		label: string
		change: (html: string) => void
		disabled?: boolean
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let mount: HTMLElement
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
				linking = !linking
				href = e.getAttributes('link').href ?? ''
				bad = false
			},
		],
		['undo', '撤销', 'Undo', Undo2, (e: Editor) => e.chain().focus().undo().run()],
		['redo', '重做', 'Redo', Redo2, (e: Editor) => e.chain().focus().redo().run()],
	] as const
	onMount(() => {
		const editor = new Editor({
			element: mount,
			extensions: [
				StarterKit.configure({ link: { openOnClick: false, autolink: false } }),
				TableKit,
				Highlight,
				Subscript,
				Superscript,
			],
			content: safeMarkup(initial),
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
			active = buttons.filter(([key]) => e.isActive(key)).map(([key]) => key)
		}
		instance = editor
		sync(editor)
		return () => editor.destroy()
	})
	$effect(() => {
		if (instance) instance.setEditable(!disabled, false)
	})
	function link() {
		if (!instance) return
		if (!/^(https?:\/\/|mailto:)/i.test(href.trim())) {
			bad = true
			return
		}
		instance.chain().focus().extendMarkRange('link').setLink({ href: href.trim() }).run()
		linking = false
	}
</script>

<div class="editor">
	<div class="tools" role="group" aria-label={zh ? '文字格式' : 'Formatting'}>
		{#each buttons as [key, cn, en, Icon, command]}
			<button
				type="button"
				class="icon-key"
				disabled={disabled || !instance}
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
	</div>
	{#if linking}
		<div class="tools">
			<input
				bind:value={href}
				aria-label={zh ? '链接地址' : 'Link URL'}
				placeholder="https://"
				onkeydown={(e) => {
					if (e.key === 'Enter') {
						e.preventDefault()
						link()
					}
				}}
			/>
			<button type="button" class="icon-key" aria-label={zh ? '插入链接' : 'Insert link'} onclick={link}>
				<Check size={18} />
			</button>
			<button
				type="button"
				class="icon-key"
				aria-label={zh ? '移除链接' : 'Remove link'}
				onclick={() => {
					instance?.chain().focus().extendMarkRange('link').unsetLink().run()
					linking = false
				}}
			>
				<Unlink size={18} />
			</button>
			{#if bad}<span role="alert">
					{zh ? '请输入带 https:// 的网址或 mailto: 链接。' : 'Include https:// or mailto: in the address.'}
				</span>{/if}
		</div>
	{/if}
	<div bind:this={mount} class="surface"></div>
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
</style>
