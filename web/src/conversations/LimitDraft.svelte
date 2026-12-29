<script lang="ts">
	let { text, zh }: { text: string; zh: boolean } = $props()
	let field: HTMLTextAreaElement
	let feedback = $state('')

	async function copy() {
		try {
			await navigator.clipboard.writeText(text)
			feedback = zh ? '草稿已复制。' : 'Draft copied.'
		} catch {
			if (!field?.isConnected) return
			field.focus()
			field.select()
			feedback = zh ? '草稿已选中，可手动复制。' : 'The draft is selected and ready to copy.'
		}
	}
</script>

<div class="ar-composer">
	<label>
		<span>{zh ? '未发送草稿' : 'Unsent draft'}</span>
		<textarea rows="2" value={text} bind:this={field} readonly></textarea>
	</label>
	<div class="ar-row">
		<button class="action" onclick={copy}>{zh ? '复制草稿' : 'Copy draft'}</button>
		{#if feedback}<small role="status">{feedback}</small>{/if}
	</div>
</div>

<style>
	label {
		display: grid;
		gap: 0.3rem;
	}
	label span {
		font-size: 0.85rem;
	}
</style>
