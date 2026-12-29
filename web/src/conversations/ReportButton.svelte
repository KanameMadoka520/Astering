<script lang="ts">
	import type { Snippet } from 'svelte'
	import { localize } from '../i18n/messages.svelte'
	import { Activity, Clipboard, Download, X } from '@lucide/svelte'
	import { save } from './api'
	import { report, type Snapshot } from './report'
	import { closeModal, modal } from '../shell/modal'
	let { snapshot, zh, children }: { snapshot: Snapshot; zh: boolean; children?: Snippet } = $props()
	let text = $state('')
	let copied = $state<boolean>()
	let field = $state<HTMLTextAreaElement>()
	let trigger: HTMLButtonElement
	function close(event: Event) {
		event.preventDefault()
		closeModal(event, () => {
			text = ''
			copied = undefined
			// A touch or mouse click in WebKit need not focus its button.
			// Return there without shifting the transcript the user is reading.
			trigger?.focus({ preventScroll: true })
		})
	}
	async function copy() {
		const mode = text
		try {
			await navigator.clipboard.writeText(mode)
			if (mode === text) copied = true
		} catch {
			if (mode === text) {
				copied = false
				field?.focus()
				field?.select()
			}
		}
	}
	const label = $derived(
		'run' in snapshot ? (zh ? '执行诊断' : 'Run diagnostics') : zh ? '压缩诊断' : 'Compaction diagnostics',
	)
</script>

<button
	bind:this={trigger}
	type="button"
	class="action ar-report-button"
	aria-label={label}
	data-report
	onclick={() => {
		text = report(snapshot)
		copied = undefined
	}}
>
	<Activity size={16} />{children ? (zh ? '诊断' : 'Diagnostics') : label}
</button>
{#if text}
	<dialog class="ar-modal ar-report" aria-label={label} {@attach modal} oncancel={close}>
		<div class="ar-line">
			<strong>{label}</strong>
			<button
				class="icon-key"
				type="button"
				aria-label={localize('misc.close', zh ? '关闭' : 'Close')}
				onclick={close}
			>
				<X size={18} />
			</button>
		</div>
		{#if children}
			<div class="ar-report-summary" data-report-summary>{@render children()}</div>
		{/if}
		<p>
			{zh
				? '报告在本机生成。只包含状态、追踪编号、用量和耗时等运行信息，分享前请检查内容。'
				: 'Generated locally. Review status, trace ID, usage, timings and other run metadata before sharing.'}
		</p>
		<small>
			{zh
				? '不含模型地址、密钥、提示词、对话、文件、工具参数或返回内容。最近 48 轮请求、64 次调用和 8 次自动压缩会在此列出。'
				: 'Excludes endpoints, credentials, prompts, messages, files, tool inputs and results. Lists the latest 48 rounds, 64 calls and 8 auto-compactions.'}
		</small>
		<textarea
			rows="14"
			aria-label={zh ? '诊断报告' : 'Diagnostic report'}
			readonly
			bind:this={field}
			value={text}
			spellcheck="false"></textarea>
		{#if copied !== undefined}<small role="status">
				{copied
					? zh
						? '已复制'
						: 'Copied'
					: zh
						? '复制失败，请手动复制选中的内容。'
						: 'Copy failed. Copy the selected report manually.'}
			</small>{/if}
		<div class="options">
			<button type="button" class="action" onclick={copy}>
				<Clipboard size={15} />{zh ? '复制报告' : 'Copy report'}
			</button>
			<button
				type="button"
				class="action solid"
				data-report-download
				onclick={() =>
					save(new Blob([text], { type: 'application/json' }), 'astering-diagnostic-' + Date.now() + '.json')}
			>
				<Download size={15} />{zh ? '下载 JSON' : 'Save JSON'}
			</button>
		</div>
	</dialog>
{/if}

<style>
	.ar-report-button {
		margin: 8px 0 6px;
		max-width: 100%;
		overflow-wrap: anywhere;
	}
	dialog.ar-report {
		width: min(600px, calc(100vw - 24px));
		overscroll-behavior: contain;
	}
	.ar-line {
		justify-content: space-between;
	}
	.ar-report-summary {
		display: grid;
		gap: 4px;
		padding: 10px;
		border-inline-start: 2px solid var(--error);
		background: var(--paper);
		overflow-wrap: anywhere;
	}
	.options {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 8px;
	}
	textarea {
		font:
			0.83rem/1.5 ui-monospace,
			monospace;
		width: 100%;
		max-height: 42dvh;
		min-height: 96px;
		border: 1px solid var(--line);
		background: var(--paper);
		color: var(--ink);
		padding: 10px;
		overflow-wrap: anywhere;
		resize: vertical;
	}
	@media (pointer: coarse) {
		textarea {
			font-size: 1rem;
		}
	}
</style>
