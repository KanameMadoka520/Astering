<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { ListFilter, RefreshCw, X } from '@lucide/svelte'
	import { tcyAiModels } from '@sdk/sdk.gen'
	import type { ListedModel, ModelList } from '@sdk/types.gen'
	import { tick } from 'svelte'
	import type { Session } from '../core/session'
	import { reported, type Capabilities } from './capabilities'
	import { diagnose, type Entry } from './model-settings'

	let {
		session,
		zh,
		form,
		from,
		busy,
		onpick,
		input,
		onapply,
	}: {
		session: Session
		zh: boolean
		form: Entry
		from?: string
		busy: boolean
		onpick: (id: string) => void
		input: string
		onapply: (capabilities: Capabilities) => void
	} = $props()
	let request: AbortController | undefined
	let loading = $state(false),
		error = $state(''),
		term = $state(''),
		page = $state(0)
	let result = $state.raw<ModelList>()
	let catalog = $state.raw<ListedModel[]>([])
	let fetchButton = $state<HTMLButtonElement>()
	let searchField = $state<HTMLInputElement>()
	let candidates = $state<HTMLDivElement>()
	const hints = $derived(
		form.kind === 'chat'
			? reported(catalog.find((item) => item.id && item.id === form.model?.trim()))
			: undefined,
	)
	const matches = $derived(
		hints &&
			(!hints.context || form.context_window === hints.context) &&
			(!hints.output || form.max_output_tokens === hints.output) &&
			(!hints.input || input === hints.input),
	)
	const rows = $derived.by(() => {
		const q = term.trim().toLowerCase()
		const entries: ListedModel[] = result?.details?.length
			? result.details
			: (result?.models ?? []).map((id) => ({ id }))
		return entries.filter(
			(m) => m.id && (!q || m.id.toLowerCase().includes(q) || m.name?.toLowerCase().includes(q)),
		)
	})
	const limit = 30
	function clear() {
		request?.abort()
		loading = false
		error = term = ''
		page = 0
		result = undefined
	}
	const body = $derived({
		id: from ?? form.id,
		base_url: form.base_url?.trim(),
		api_key: form.api_key,
		kind: form.kind,
		protocol: form.protocol,
	})
	$effect(() => {
		void body
		void session
		catalog = []
		clear()
		return () => request?.abort()
	})
	function closeCatalog() {
		clear()
		fetchButton?.focus()
	}
	const choiceSelector = '[data-listed-model]:not(:disabled)'
	function navigateCatalog(event: KeyboardEvent) {
		if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
		if (event.key === 'Escape') {
			event.preventDefault()
			closeCatalog()
			return
		}
		if (event.key === 'Enter' && event.currentTarget === searchField) event.preventDefault()
		const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
		if (!step || !candidates) return
		const options = Array.from(candidates.querySelectorAll<HTMLButtonElement>(choiceSelector))
		const current = options.indexOf(event.currentTarget as HTMLButtonElement)
		const next = current === -1 ? options.at(step === 1 ? 0 : -1) : (options[current + step] ?? searchField)
		if (next) {
			event.preventDefault()
			next.focus()
		}
	}
	async function turnPage(next: number, event: MouseEvent) {
		page = next
		if (event.detail === 0) {
			await tick()
			candidates?.querySelector<HTMLButtonElement>(choiceSelector)?.focus()
		}
	}
	async function refresh(event: MouseEvent) {
		if (loading || busy || !body.base_url) return
		const keyboard = event.detail === 0
		catalog = []
		clear()
		const owner = session
		request = new AbortController()
		const signal = request.signal
		loading = true
		try {
			const { data } = await tcyAiModels({
				client: owner.client,
				body,
				signal,
				headers: { 'Accept-Language': zh ? 'zh-CN' : 'en' },
			})
			owner.check()
			if (!signal.aborted && owner === session) {
				result = data
				catalog = data.details ?? []
				if (keyboard) {
					await tick()
					if (!signal.aborted && owner === session && document.activeElement === fetchButton) {
						searchField?.focus()
					}
				}
			}
		} catch (e) {
			if (!signal.aborted && owner === session) error = diagnose(e, zh)
		} finally {
			if (!signal.aborted && owner === session) loading = false
		}
	}
</script>

<div class="ar-wide ar-catalog">
	<div class="ar-commands">
		<button
			type="button"
			class="action"
			data-list-models
			bind:this={fetchButton}
			onclick={refresh}
			disabled={busy || !body.base_url}
			aria-disabled={loading}
		>
			{#if result}<RefreshCw size={15} />{:else}<ListFilter size={15} />{/if}
			{loading ? (zh ? '获取中…' : 'Fetching…') : zh ? '获取模型列表' : 'Fetch model list'}
		</button>
		{#if result || loading}
			<button class="action" type="button" onclick={closeCatalog}>
				<X size={15} />{zh ? '收起' : 'Close'}
			</button>
		{:else}
			<small>{zh ? '也可直接填写模型 ID。' : 'Or type a model ID above.'}</small>
		{/if}
	</div>
	{#if hints}
		<div class="ar-commands hints" data-model-hints>
			<small>
				{zh ? '服务商报告' : 'Provider reports'}
				{#if hints.context}
					· {zh ? '上下文' : 'Context'} {hints.context}{/if}
				{#if hints.output}
					· {zh ? '输出上限' : 'Max output'} {hints.output}{/if}
				{#if hints.input}
					· {hints.input === 'image'
						? zh
							? '文字与图片'
							: 'Text and images'
						: zh
							? '仅文字'
							: 'Text only'}{/if}
			</small>
			<button
				type="button"
				class="action"
				disabled={busy || matches}
				onclick={() => {
					if (hints) onapply(hints)
				}}
			>
				{matches ? (zh ? '已匹配' : 'Matches draft') : zh ? '填入当前配置' : 'Apply to draft'}
			</button>
		</div>
	{/if}
	{#if error}<div class="issue" role="alert">{error}</div>{/if}
	{#if result}
		<small data-model-endpoint>{result.endpoint}</small>
		{#if result.truncated}
			<p class="ar-warning">
				{zh
					? '这里只列出服务商返回的部分模型，也可直接填写 ID。'
					: 'Partial list only. You can also enter a model ID.'}
			</p>
		{/if}
		<input
			type="search"
			data-model-search
			bind:this={searchField}
			placeholder={zh ? '搜索模型名称或 ID' : 'Search models by name or ID'}
			aria-label={zh ? '搜索模型' : 'Search models'}
			value={term}
			oninput={(e) => {
				term = e.currentTarget.value
				page = 0
			}}
			onkeydown={navigateCatalog}
		/>
		<div class="ar-commands">
			<small aria-live="polite">
				{zh ? '匹配' : 'Matches'}
				{rows.length} · {page + 1} / {Math.max(1, Math.ceil(rows.length / limit))}
			</small>
			{#if rows.length > limit}
				<button type="button" class="action" disabled={page === 0} onclick={(e) => turnPage(page - 1, e)}>
					{localize('misc.previous', zh ? '上一页' : 'Previous')}
				</button>
				<button
					type="button"
					class="action"
					disabled={(page + 1) * limit >= rows.length}
					onclick={(e) => turnPage(page + 1, e)}
				>
					{localize('misc.next', zh ? '下一页' : 'Next')}
				</button>
			{/if}
		</div>
		{#key page}
			<div class="ar-candidates" bind:this={candidates}>
				{#each rows.slice(page * limit, (page + 1) * limit) as m}
					<button
						type="button"
						data-listed-model={m.id}
						disabled={busy || (m.id?.length ?? 0) > 150}
						aria-pressed={m.id === form.model}
						onkeydown={navigateCatalog}
						onclick={() => {
							if (m.id) {
								onpick(m.id)
								closeCatalog()
							}
						}}
					>
						<b>{m.id}</b>
						{#if m.name && m.name !== m.id}<span>{m.name}</span>{/if}
						{#if m.context_window}<span>{zh ? '上下文' : 'Context'} {m.context_window}</span>{/if}
						{#if m.max_output_tokens}<span>{zh ? '输出' : 'Output'} {m.max_output_tokens}</span>{/if}
						{#if m.input_types?.length}<span>{m.input_types.join(' / ')}</span>{/if}
					</button>
				{:else}
					<p>
						{zh
							? '未找到匹配模型。可清空搜索或直接输入 ID。'
							: 'No matching models. Clear the search or enter an ID manually.'}
					</p>
				{/each}
			</div>
		{/key}
	{/if}
</div>

<style>
	.ar-catalog {
		display: grid;
		gap: 8px;
		grid-template-columns: minmax(0, 1fr);
	}
	.hints {
		padding: 8px;
		background: var(--paper);
		overflow-wrap: anywhere;
	}
	.ar-candidates {
		overflow: auto;
		max-height: min(28dvh, 264px);
		overscroll-behavior: contain;
		border: 1px solid var(--line);
	}
	.ar-candidates button {
		display: flex;
		width: 100%;
		align-items: baseline;
		gap: 4px 12px;
		flex-wrap: wrap;
		text-align: start;
		min-height: 42px;
		padding: 10px;
		cursor: pointer;
		font: inherit;
		border: 0;
		border-bottom: 1px solid var(--line);
		background: var(--surface);
		color: inherit;
		overflow-wrap: anywhere;
	}
	.ar-candidates button:is(:hover, [aria-pressed='true']) {
		background: var(--paper);
		box-shadow: inset 4px 0 var(--ink);
	}
	.ar-candidates span {
		font-size: 12px;
	}
</style>
