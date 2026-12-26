<script lang="ts">
	import { Globe } from '@lucide/svelte'
	import { tcyAiTest } from '@sdk/sdk.gen'
	import type { AiTextResponseBody } from '@sdk/types.gen'
	import type { Session } from '../core/session'
	import { diagnose, type Entry } from './model-settings'
	import { safeLink, seconds } from './format'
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
	const draft = $derived.by(() => {
		const connection: Entry = { ...form }
		if (connection.api_key || !preserve) delete connection.copy_key_from
		return connection
	})
	$effect(() => {
		void draft
		void session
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
	<p>
		{zh
			? '按当前填写的配置搜索 “Astering official documentation”。不发送会话或项目。测试会产生请求，服务商可能收费。'
			: 'Searches for “Astering official documentation” with this draft. No chats or projects are sent. Provider charges may apply.'}
	</p>
	<button
		type="button"
		class="action"
		data-probe-search
		disabled={busy || loading || !form.name?.trim() || !form.base_url?.trim() || !form.model?.trim()}
		onclick={test}
	>
		<Globe size={16} />
		{loading ? (zh ? '搜索中…' : 'Searching…') : zh ? '测试联网搜索' : 'Test web search'}
	</button>
	{#if error}<div class="issue" role="alert">{error}</div>{/if}
	{#if result?.search}
		<div data-probe-result role="status" class={result.search.verified ? 'ar-saved' : 'ar-warning'}>
			{result.search.verified
				? zh
					? '已验证搜索调用'
					: 'Search verified'
				: zh
					? '缺少服务商搜索凭据，无法确认已联网。'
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
	.ar-probe details {
		max-height: 26dvh;
		overflow: auto;
	}
</style>
