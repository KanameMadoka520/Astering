<script lang="ts">
	import { fragment } from '../editor/clean'
	let { zh, html, disabled, discard }: { zh: boolean; html: string; disabled: boolean; discard: () => void } =
		$props()
	let input = $state<HTMLTextAreaElement>()
	let copied = $state(false)
	let text = $derived.by(() => {
		const doc = fragment(html)
		for (const node of doc.querySelectorAll('p,br,li,div,h1,h2,h3,h4,h5,h6,blockquote,tr')) node.after('\n')
		return doc.textContent?.trim() ?? ''
	})
	async function copy() {
		input?.focus()
		input?.select()
		try {
			await navigator.clipboard.writeText(text)
			copied = true
		} catch {
			// A browser may disable clipboard access. Preserve the selection.
		}
	}
</script>

<div class="rescue">
	<p role="status">
		{zh
			? '暂时无法编辑。自动保存已暂停，可以先复制未提交的文字。'
			: 'Editing is unavailable. Autosave paused. You can copy your unsent text.'}
	</p>
	<textarea readonly value={text} bind:this={input} aria-label={zh ? '未提交的草稿' : 'Unsent draft'} rows="4"
	></textarea>
	<div class="ba-row">
		<button class="ba-control" onclick={copy} disabled={!text}>
			{copied ? (zh ? '已复制' : 'Copied') : zh ? '复制草稿文字' : 'Copy draft text'}
		</button>
		<button class="ba-control" {disabled} onclick={discard}>{zh ? '放弃草稿' : 'Discard draft'}</button>
	</div>
</div>

<style>
	.rescue {
		padding: 0.75rem;
		display: grid;
		gap: 0.5rem;
		background: var(--paper);
		border-inline-start: 3px solid var(--blue);
	}
	textarea {
		box-sizing: border-box;
		width: 100%;
		resize: vertical;
		font: inherit;
		color: inherit;
		background: var(--surface);
		border: 1px solid var(--line);
		padding: 0.5rem;
	}
	p {
		margin: 0;
		line-height: 1.55;
	}
</style>
