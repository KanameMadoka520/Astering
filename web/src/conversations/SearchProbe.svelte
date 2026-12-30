<script lang="ts">
	import { Globe } from '@lucide/svelte'
	import { untrack } from 'svelte'
	import { tcyAiTest } from '@sdk/sdk.gen'
	import type { AiTextResponseBody } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import { diagnose, type Entry } from './model-settings'
	import { safeLink, seconds } from './format'
	import { searchEndpoint } from './connection-endpoint'
	let {
		session,
		zh,
		form,
		preserve,
		busy,
	}: {
		session: Session
		zh: boolean
		form: Entry
		preserve: boolean
		busy: boolean
	} = $props()
	let request: AbortController | undefined
	let loading = $state(false),
		error = $state('')
	let result = $state.raw<AiTextResponseBody>()
	let stale = $state(false)
	let endpoint = $derived(searchEndpoint(form))
	const draft = $derived.by(() => {
		const { fallback_keys: _fallbackKeys, ...connection } = form
		if (connection.api_key || !preserve) delete connection.copy_key_from
		return connection
	})
	$effect(() => {
		void draft
		void session
		if (untrack(() => !!result?.search)) stale = true
		error = ''
		loading = false
		result = undefined
		return () => request?.abort()
	})
	async function test() {
		request = new AbortController()
		const signal = request.signal
		const owner = session
		loading = true
		error = ''
		result = undefined
		stale = false
		try {
			const { data } = await tcyAiTest({
				client: owner.client,
				signal,
				body: {
					connection_id: draft.id,
					connection: draft,
					web_search: true,
					audio: '',
					filename: '',
				},
			})
			owner.check()
			if (!signal.aborted && owner === session) result = data
		} catch (e) {
			if (!signal.aborted && owner === session) error = diagnose(e, zh)
		} finally {
			if (!signal.aborted && owner === session) loading = false
		}
	}
</script>

<div class="ar-wide ar-probe">
	{#if endpoint}
		<p>{zh ? '搜索请求地址' : 'Search request endpoint'} <code data-search-endpoint>{endpoint}</code></p>
	{:else if form.web_search_base_url?.trim()}
		<p class="ar-warning">
			{zh
				? '无法预览搜索地址。请使用与主连接同源的 HTTPS 地址，且不含凭据、查询参数或片段。'
				: 'Cannot preview the search endpoint. Use an HTTPS address on the same origin as the main connection without credentials, query parameters, or a fragment.'}
		</p>
	{/if}
	<p>
		{zh
			? '按当前填写的配置搜索 “Astering official documentation”。不发送会话或项目。测试会产生请求，服务商可能收费。'
			: 'Searches for “Astering official documentation” with this draft. No chats or projects are sent. Provider charges may apply.'}
	</p>
	<button
		type="button"
		class="action"
		data-probe-search
		disabled={busy || loading || !endpoint || !form.name?.trim() || !form.model?.trim()}
		onclick={test}
	>
		<Globe size={16} />
		{loading ? (zh ? '搜索中…' : 'Searching…') : zh ? '测试联网搜索' : 'Test web search'}
	</button>
	{#if error}<div class="issue" role="alert">{error}</div>{/if}
	{#if stale}<p role="status">
			{zh ? '配置已修改，请重新测试联网搜索。' : 'The settings changed. Test web search again.'}
		</p>{/if}
	{#if result?.search}
		<div data-probe-result role="status" class={result.search.verified ? 'ar-saved' : 'ar-warning'}>
			{result.search.verified
				? zh
					? '已验证搜索调用'
					: 'Search verified'
				: zh
					? '服务商未返回可验证的搜索记录。'
					: 'The response did not confirm a search.'}
			· {seconds(result.elapsed_ms)}
		</div>
		<small>{result.endpoint}</small>
		{#if result.search.verified}
			<details>
				<summary>{zh ? '参考资料' : 'Sources'} · {result.search.sources?.length ?? 0}</summary>
				{#each result.search.sources ?? [] as item}
					{const link = $derived(safeLink(item.url))}
					{#if link}
						<p>
							<a target="_blank" rel="noopener noreferrer" href={link.href}>{item.title || link.hostname}</a>
						</p>
					{/if}
				{/each}
			</details>
		{/if}
	{/if}
</div>

<style>
	.ar-probe {
		display: grid;
		gap: 8px;
		grid-template-columns: minmax(0, 1fr);
	}
	.ar-probe button {
		justify-self: start;
	}
	.ar-probe code {
		overflow-wrap: anywhere;
	}
	.ar-probe details {
		max-height: 26dvh;
		overflow: auto;
	}
</style>
