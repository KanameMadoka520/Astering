<script lang="ts">
	import { Check, X } from '@lucide/svelte'
	import { onMount } from 'svelte'
	import type { BoardModel } from './model.svelte'
	import type { Card } from './hierarchy'

	let {
		board,
		task,
		onfinish,
		suspended = false,
	}: {
		board: BoardModel
		task: Card
		onfinish: () => void
		suspended?: boolean
	} = $props()
	let input: HTMLTextAreaElement
	let draft = $derived(board.drafts.get(task.id))
	let pending = $derived(board.pending.has('task:' + task.id))
	let stale = $derived(Boolean(draft && draft.before !== (task.title ?? '')))
	const update = (title: string, before?: string) => {
		board.drafts.set(task.id, { title, before: before ?? draft?.before ?? task.title ?? '' })
	}
	onMount(() => {
		if (!draft) update(task.title ?? '')
		input.focus()
		input.select()
	})
	async function save() {
		if (suspended || pending || stale || !draft?.title.trim() || !board.editable(task)) return
		const orig = task
		const submitted = draft
		const key = 'task:' + task.id
		const saved = await board.run(
			key,
			() => board.props.onupdate(orig, { title: submitted.title.trim() }),
			'saved',
		)
		if (!saved || board.drafts.get(orig.id) !== submitted) return
		board.drafts.delete(orig.id)
		if (input?.isConnected && orig.id === task.id) onfinish()
	}
	function cancel() {
		if (pending) return
		if (
			suspended &&
			draft?.before !== draft?.title &&
			!window.confirm(board.props.lang === 'zh-CN' ? '放弃尚未提交的任务标题？' : 'Discard the unsent title?')
		)
			return
		board.drafts.delete(task.id)
		onfinish()
	}
	function key(event: KeyboardEvent) {
		if (event.isComposing) return
		if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Escape') {
			event.preventDefault()
			event.stopPropagation()
			if (event.key === 'Enter') void save()
			else cancel()
		}
	}
</script>

<div class="inline-editor">
	<textarea
		bind:this={input}
		rows="2"
		class="ba-field"
		aria-label={board.t('title')}
		value={draft?.title ?? task.title ?? ''}
		readonly={pending || suspended}
		oninput={(event) => update(event.currentTarget.value)}
		onkeydown={key}></textarea>
	{#if suspended}
		<p role="status">
			{board.props.lang === 'zh-CN'
				? '无法提交，离开前请先复制标题。'
				: 'Unable to submit. Copy your title before leaving.'}
		</p>
	{:else if stale}
		<div role="alert" class="ba-issue">
			{board.t('conflict')}
			<strong>{task.title}</strong>
			<button class="ba-control" onclick={() => update(task.title ?? '', task.title ?? '')}>
				{board.t('latest')}
			</button>
			<button class="ba-control" onclick={() => update(draft?.title ?? '', task.title ?? '')}>
				{board.t('keep')}
			</button>
		</div>
	{/if}
	<div class="ba-row">
		{#if suspended}
			<button
				class="ba-control"
				onclick={async () => {
					input.focus()
					input.select()
					try {
						await navigator.clipboard.writeText(input.value)
					} catch {
						/* Keep the title selected for manual copy. */
					}
				}}
			>
				{board.t('copy')}
			</button>
		{:else}
			<button
				class="ba-control ba-solid"
				aria-disabled={pending || stale || !draft?.title.trim()}
				onclick={save}
			>
				<Check size={16} />
				{pending ? board.t('saving') : board.t('save')}
			</button>
		{/if}
		<button class="ba-control" aria-disabled={pending} onclick={cancel}>
			<X size={16} />
			{board.t('cancel')}
		</button>
	</div>
</div>

<style>
	.inline-editor {
		min-width: 0;
		margin-block: 0.25rem;
	}
	textarea {
		resize: vertical;
		font-weight: 600;
		margin-bottom: 0.25rem;
		field-sizing: content;
	}
	strong {
		display: block;
		overflow-wrap: anywhere;
	}
</style>
