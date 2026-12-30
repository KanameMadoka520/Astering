<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount, untrack } from 'svelte'
	import { Compartment, EditorState, Transaction } from '@codemirror/state'
	import { EditorView, keymap, placeholder } from '@codemirror/view'
	import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
	import { liveWriting, type LiveActions } from './sharedWriting'
	import { markers } from './cursors'

	let {
		actions,
		zh,
		hidden,
		readonly,
		oninput,
	}: {
		actions: LiveActions
		zh: boolean
		hidden: boolean
		readonly: boolean
		oninput: (text: string) => void
	} = $props()

	const mode = new Compartment()
	let node: HTMLDivElement
	let view: EditorView | undefined
	let sync: ReturnType<typeof liveWriting> | undefined
	function options(locked: boolean, chinese: boolean) {
		return [
			EditorState.readOnly.of(locked),
			EditorView.editable.of(!locked),
			EditorView.contentAttributes.of({
				'aria-label': localize('notes.writing.article', chinese ? '笔记正文' : 'Article'),
				'aria-readonly': String(locked),
				'aria-multiline': 'true',
				role: 'textbox',
				tabindex: '0',
				spellcheck: 'false',
			}),
			placeholder(
				locked
					? localize('notes.writing.empty', chinese ? '还没有正文。' : 'No text yet.')
					: localize(
							'notes.writing.tip',
							chinese
								? '在这里一起写，改动会自动同步。支持 Markdown。'
								: 'Write together in Markdown. Changes sync automatically.',
						),
			),
		]
	}
	onMount(() => {
		const editor = new EditorView({
			parent: node,
			state: EditorState.create({
				doc: actions.form().content,
				extensions: [
					EditorState.lineSeparator.of('\n'),
					EditorView.lineWrapping,
					mode.of(options(readonly, zh)),
					history(),
					keymap.of([...historyKeymap, ...defaultKeymap]),
					markers,
					EditorView.updateListener.of((change) => {
						if (!change.docChanged || change.transactions.some((t) => t.annotation(Transaction.remote)))
							return
						sync?.local(change.changes)
						oninput(change.state.doc.toString())
					}),
				],
			}),
		})
		view = editor
		editor.scrollDOM.dataset.voiceScroll = 'article'
		sync = liveWriting(editor, actions)
		return () => {
			sync?.destroy()
			view = undefined
			editor.destroy()
		}
	})
	$effect(() => {
		const state = options(readonly, zh)
		untrack(() => view?.dispatch({ effects: mode.reconfigure(state) }))
	})
	$effect(() => {
		if (!hidden) untrack(() => view?.requestMeasure())
	})
	export async function save() {
		await sync?.save()
	}
	export function readSoon() {
		sync?.readSoon()
	}
	export function append(text: string) {
		if (!view || readonly) return
		const from = view.state.doc.length
		view.dispatch({
			changes: { from, insert: text },
			selection: { anchor: from + text.length },
			scrollIntoView: true,
			userEvent: 'input.insert',
		})
		view.focus()
	}
</script>

<div class="writer" {hidden} bind:this={node}></div>

<style>
	.writer {
		flex: 1;
		min-width: 0;
		min-height: 0;
		overflow: hidden;
		background: var(--surface);
	}
	.writer :global(.cm-editor) {
		height: 100%;
		color: var(--ink);
		font-size: 1rem;
		tab-size: 4;
	}
	.writer :global(.cm-editor.cm-focused) {
		outline: 1px solid var(--blue);
		outline-offset: -1px;
	}
	.writer :global(.cm-scroller) {
		font: 400 1rem/1.82 var(--font);
		overscroll-behavior: contain;
		overflow: auto;
		background: repeating-linear-gradient(
				transparent 0 calc(1.82em - 1px),
				color-mix(in srgb, var(--line) 33%, transparent) calc(1.82em - 1px) 1.82em
			)
			local 0 17px;
	}
	.writer :global(.cm-content) {
		padding: 17px max(clamp(14px, 2cqw, 35px), (100% - 51rem) / 2);
		caret-color: var(--blue);
		min-width: 0;
		word-break: normal;
	}
	.writer :global(.cm-line) {
		padding: 0;
		overflow-wrap: anywhere;
	}
	.writer :global(.cm-placeholder) {
		color: var(--muted);
	}
	.writer :global(.remote-range) {
		background: color-mix(in srgb, var(--peer) 18%, transparent);
	}
	.writer :global(.remote-caret) {
		position: relative;
		border-left: 2px solid var(--peer);
		margin-left: -2px;
		pointer-events: none;
	}

	/* The byline already names the writer. A compact marker leaves the
	   line above readable and cannot widen the sheet near the right edge. */
	.writer :global(.remote-caret.typing::before) {
		content: '';
		position: absolute;
		top: -4px;
		left: -4px;
		width: 6px;
		height: 6px;
		background: var(--peer);
		border-radius: 50%;
	}
</style>
