<script lang="ts">
	import { Users } from '@lucide/svelte'
	import type { Connection, ShareControl } from '@sdk/types.gen'
	import { revokeOnly } from './model-settings'

	let {
		lang,
		entries,
		controls,
		busy,
		onmanage,
	}: {
		lang: 'zh-CN' | 'en'
		entries: Connection[]
		controls: ShareControl[]
		busy: boolean
		onmanage: (entry: Connection, control: ShareControl) => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let category = $state('all')
	let search = $state('')
	let term = $derived(search.trim().toLocaleLowerCase(lang))
	let outgoing = $derived(
		entries.flatMap((entry) => {
			const control = controls.find(({ connection_id }) => connection_id === entry.id)
			return control?.count ? [{ entry, control }] : []
		}),
	)
	let total = $derived(outgoing.reduce((sum, { control }) => sum + (control.count ?? 0), 0))
	let filtered = $derived(
		outgoing.filter(
			({ entry }) =>
				(category === 'all' || entry.kind === category) &&
				(!term || [entry.name, entry.model].some((value) => value?.toLocaleLowerCase(lang).includes(term))),
		),
	)
</script>

<section class="ar-unit" data-outgoing-shares aria-labelledby="outgoing-grants">
	<header class="ar-ui-row">
		<h2 id="outgoing-grants"><Users size={18} />{zh ? '我共享的连接' : 'Connections you share'}</h2>
		<p data-grant-total>{zh ? `有效授权 ${total} 项` : `Active grants: ${total}`}</p>
	</header>
	{#if outgoing.length}
		<div class="ar-ui-fields">
			<label>
				<span id="outgoing-share-category">{zh ? '连接类别' : 'Connection category'}</span>
				<select aria-labelledby="outgoing-share-category" bind:value={category}>
					<option value="all">{zh ? '全部连接' : 'All connections'}</option>
					<option value="chat">{zh ? '语言模型' : 'Language'}</option>
					<option value="transcription">{zh ? '语音识别' : 'Speech'}</option>
				</select>
			</label>
			<label>
				{zh ? '搜索连接名称或模型' : 'Search by connection name or model'}
				<input type="search" bind:value={search} />
			</label>
		</div>
		<ul>
			{#each filtered as { entry, control } (entry.id)}
				<li class="ar-ui-row" data-share-row>
					<div>
						<h3>{entry.name}</h3>
						<p>
							{entry.model} · {entry.kind === 'chat'
								? zh
									? '语言模型'
									: 'Language'
								: zh
									? '语音识别'
									: 'Speech'}
						</p>
						<p>
							{#if control.next_expiry}
								{zh ? '最近到期' : 'Next expiry'} · {new Date(control.next_expiry).toLocaleString(lang)}
							{:else}
								{zh ? '有效至手动撤销' : 'Until revoked'}
							{/if}
						</p>
					</div>
					<button class="action" disabled={busy} onclick={() => onmanage(entry, control)}>
						{revokeOnly(control)
							? zh
								? '管理旧授权'
								: 'Review prior grants'
							: zh
								? '管理授权'
								: 'Manage grants'}
						· {control.count}
					</button>
				</li>
			{:else}
				<li>{zh ? '没有匹配的共享连接。' : 'No shared connections match.'}</li>
			{/each}
		</ul>
	{:else}
		<p>{zh ? '你尚未共享任何连接。' : 'You have no active connection grants.'}</p>
	{/if}
</section>

<style>
	ul {
		display: grid;
		gap: 0;
		list-style: none;
		padding: 0;
		margin: 0;
	}
	li {
		border-top: 1px solid var(--line);
		padding-block: 10px;
	}
	li > div {
		min-width: 0;
	}
</style>
