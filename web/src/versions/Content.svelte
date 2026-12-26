<script lang="ts">
	import type { Context, Scope } from './model'
	import { fileRef } from './model'
	import Document from '../editor/Document.svelte'
	import Attachment from './Attachment.svelte'
	let {
		session,
		scope,
		html,
		saved,
		zh,
	}: { session: Context['session']; scope: Scope; html: string; saved: boolean; zh: boolean } = $props()
	let limit = $state(4)
	let images = $derived.by(() => {
		const found = new Map<number, string>()
		if (saved && /<img\b/i.test(html)) {
			// Inert template, never appended to the DOM. Only numeric references to the exact
			// authorized version are used. The visible document independently sanitizes markup.
			const template = document.createElement('template')
			template.innerHTML = html
			for (const node of template.content.querySelectorAll('img')) {
				const id = fileRef(
					node.getAttribute('data-src') || node.getAttribute('src') || '',
					scope,
					location.origin,
				)
				if (id) found.set(id, node.alt || (zh ? '保存的图片' : 'Saved image') + ' #' + id)
			}
		}
		return [...found]
	})
</script>

<Document {html} />
{#each images.slice(0, limit) as [id, name] (id)}
	<Attachment {session} {zh} {scope} {name} {id} image />
{/each}
{#if images.length > limit}<button class="action frame" onclick={() => (limit += 4)}>
		{zh ? '更多图片' : 'More images'}
	</button>{/if}
