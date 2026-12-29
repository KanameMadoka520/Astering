<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { tcyAiPrompt } from '@sdk/sdk.gen'
	import type { AssistantOptions, TcyAiPromptResponse } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	let { session, zh, options }: { session: Session; zh: boolean; options: AssistantOptions } = $props()
	let open = $state(false)
	let result = $state.raw<TcyAiPromptResponse>()
	let failed = $state(false)
	let query = $derived({
		mode: options.mode,
		allow_delete: options.mode === 'write' && !!options.allow_delete,
		project_id: options.project_id,
		...options.tool_modules,
	})
	$effect(() => {
		if (!open) return
		const active = new AbortController()
		result = undefined
		failed = false
		const input = query
		const timer = setTimeout(() => {
			void tcyAiPrompt({ client: session.client, query: input, signal: active.signal })
				.then(({ data }) => {
					if (!active.signal.aborted) result = data
				})
				.catch(() => {
					if (!active.signal.aborted) failed = true
				})
		}, 120)
		return () => {
			clearTimeout(timer)
			active.abort()
		}
	})
</script>

<details bind:open data-prompt>
	<summary>{zh ? '查看系统提示词与工具定义' : 'Inspect instructions and tools'}</summary>
	{#if failed}<p role="alert">{zh ? '读取失败，请重新展开。' : 'Unavailable. Reopen to retry.'}</p>
	{:else if result}
		<small>
			{zh
				? '这里显示可发现的工具。运行时只发送当前需要的定义，实际访问仍需校验。'
				: 'Only necessary definitions are sent at runtime. Actual access is rechecked.'}
		</small>
		<pre>{result.system_prompt}</pre>
		<pre>{result.tool_schema}</pre>
	{:else}<small role="status">{localize('misc.loading', zh ? '正在读取…' : 'Loading…')}</small>{/if}
</details>
