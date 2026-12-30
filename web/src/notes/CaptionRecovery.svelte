<script lang="ts">
	import { onDestroy, tick } from 'svelte'
	import { localize } from '../i18n/messages.svelte'
	import { savedCaption } from './api'
	import type { UnconfirmedCaption } from './capture.svelte'
	import type { Context, Segment } from './model'

	let {
		session,
		lang,
		id,
		draft,
		dismiss,
		revoke,
		confirmed,
	}: Omit<Context, 'nav'> & {
		id: number
		draft: UnconfirmedCaption
		dismiss: () => void
		revoke: () => void
		confirmed: () => void
	} = $props()
	const life = new AbortController()
	onDestroy(() => life.abort())
	let zh = $derived(lang === 'zh-CN')
	let checking = $state(false)
	let unknown = $state(false)
	let saved = $state<Segment>()
	let copyResult = $state<'copied' | 'failed'>()
	let field = $state<HTMLTextAreaElement>()
	let checkButton = $state<HTMLButtonElement>()
	let dismissButton = $state<HTMLButtonElement>()
	const allowed = () => !life.signal.aborted && !session.signal.aborted

	async function verify() {
		if (!allowed() || checking) return
		checking = true
		copyResult = undefined
		try {
			const match = await savedCaption(session, id, draft, life.signal)
			if (!allowed()) return
			if (match) {
				const restoreFocus = document.activeElement === checkButton
				saved = match
				confirmed()
				await tick()
				if (restoreFocus && allowed()) dismissButton?.focus()
			} else unknown = true
		} catch (error) {
			if (!allowed()) return
			const status = (error as { status?: number })?.status
			if (status === 401 || status === 403 || status === 404) revoke()
			else unknown = true
		} finally {
			checking = false
		}
	}

	async function copy() {
		if (!allowed() || checking || saved) return
		try {
			await navigator.clipboard.writeText(draft.text)
			if (allowed()) copyResult = 'copied'
		} catch {
			if (!allowed()) return
			copyResult = 'failed'
			field?.focus()
			field?.select()
		}
	}
</script>

<section class="recovery" aria-label={zh ? '断线字幕核对' : 'Interrupted caption review'}>
	{#if saved}
		<p class="saved">{saved.text}</p>
	{:else}
		<h3>{zh ? '未确认的字幕草稿' : 'Unconfirmed caption draft'}</h3>
		<textarea
			bind:this={field}
			aria-label={zh ? '未确认的字幕' : 'Unconfirmed caption'}
			value={draft.text}
			rows={2}
			readonly></textarea>
	{/if}
	<p class="status" role="status">
		{#if saved}
			{zh ? '已核对到保存的分段。' : 'Saved segment verified.'}
		{:else if checking}
			{zh ? '正在核对已保存分段…' : 'Checking saved segments…'}
		{:else if copyResult === 'copied'}
			{zh ? '已复制未确认的字幕。' : 'Unconfirmed caption copied.'}
		{:else if copyResult === 'failed'}
			{zh ? '无法自动复制，已选中文字。' : 'Automatic copy failed. The text is selected.'}
		{:else if unknown}
			{zh ? '还不能确认这段文字是否已保存。' : 'Could not confirm whether this caption was saved.'}
		{:else}
			{zh ? '草稿仅保留在当前标签页。' : 'This draft stays in this tab.'}
		{/if}
	</p>
	<div class="actions">
		{#if !saved}
			<button
				type="button"
				bind:this={checkButton}
				aria-label={zh ? '核对已保存分段' : 'Check saved segments'}
				aria-disabled={checking || undefined}
				onclick={verify}
			>
				{localize('notes.speech.checkShort', zh ? '核对分段' : 'Check')}
			</button>
			<button
				type="button"
				aria-label={zh ? '复制未确认字幕' : 'Copy unconfirmed caption'}
				aria-disabled={checking || undefined}
				onclick={copy}
			>
				{localize('notes.speech.copyShort', zh ? '复制' : 'Copy')}
			</button>
		{/if}
		<button
			type="button"
			bind:this={dismissButton}
			aria-label={saved
				? zh
					? '关闭核对结果'
					: 'Dismiss result'
				: zh
					? '舍弃字幕草稿'
					: 'Discard caption draft'}
			onclick={dismiss}
		>
			{saved
				? localize('notes.speech.closeShort', zh ? '关闭' : 'Dismiss')
				: localize('notes.speech.discardShort', zh ? '舍弃草稿' : 'Discard')}
		</button>
	</div>
</section>

<style>
	.recovery {
		display: grid;
		gap: 0.35rem;
		min-inline-size: 0;
		padding: 0.45rem;
		border: 1px solid var(--line);
		border-radius: 0.4rem;
	}
	h3,
	p {
		margin: 0;
		overflow-wrap: anywhere;
	}
	h3 {
		font-size: 0.9rem;
	}
	textarea {
		box-sizing: border-box;
		inline-size: 100%;
		min-inline-size: 0;
		padding: 0.35rem;
		border: 1px solid var(--line);
		border-radius: 0.35rem;
		background: var(--surface);
		color: var(--ink);
		font: inherit;
		resize: vertical;
	}
	.status {
		font-size: 0.8rem;
	}
	.saved {
		white-space: pre-wrap;
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.35rem;
	}
	button {
		min-block-size: 2.75rem;
		padding-inline: 0.6rem;
		border: 1px solid currentColor;
		border-radius: 0.35rem;
		background: transparent;
		color: inherit;
		text-align: start;
	}
	button[aria-disabled='true'] {
		opacity: 0.7;
	}
	:is(button, textarea):focus-visible {
		outline: 2px solid currentColor;
		outline-offset: 2px;
	}
</style>
