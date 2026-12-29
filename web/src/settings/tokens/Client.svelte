<script lang="ts">
	import { localize } from '../../i18n/messages.svelte'
	import { Check, Copy } from '@lucide/svelte'
	let { zh, url }: { zh: boolean; url: string } = $props()
	let client = $state('codex'),
		copied = $state(false),
		failed = $state(false)
	const clients = ['Codex', 'Claude Code', 'Claude Desktop', 'Mistral', 'HTTP', 'ChatGPT']
	let intro = $derived.by(() => {
		switch (client) {
			case 'codex':
				return zh
					? '将密钥保存在本机环境变量 ASTERING_MCP_TOKEN。下面两种配置方式任选其一。'
					: 'Store the secret in ASTERING_MCP_TOKEN on your device. Choose one of these two configurations.'
			case 'claude code':
				return zh
					? '先在本机设置 ASTERING_MCP_TOKEN，在可信终端中执行。避免将密钥直接写进命令历史。'
					: 'Set ASTERING_MCP_TOKEN on your device before using a trusted terminal. Keep secrets out of shell history.'
			case 'claude desktop':
				return zh
					? '在客户端添加远程连接，填入端点，并在支持自定义认证头的位置设置 Bearer 令牌。'
					: 'Add a remote connection with this endpoint and supply a Bearer token if custom headers are supported.'
			case 'mistral':
				return zh
					? '添加自定义连接器后，单独填写端点与刚创建的令牌。'
					: 'Create a custom connector and enter the endpoint and new token separately.'
			case 'chatgpt':
				return zh
					? '这里提供的是个人 Bearer 令牌。仅接受 OAuth 的连接器不能直接使用它。'
					: 'This page issues personal Bearer tokens. OAuth-only connectors cannot use them directly.'
			default:
				return zh
					? '选择流式 HTTP 传输方式。将占位符替换为刚创建的令牌，注意保护密钥。'
					: 'Select Streamable HTTP. Replace the placeholder privately with the new token.'
		}
	})
	let code = $derived.by(() => {
		if (!url) return ''
		if (client === 'codex')
			return "codex mcp add astering --url '" + url + "' --bearer-token-env-var ASTERING_MCP_TOKEN"
		if (client === 'claude code')
			return (
				"claude mcp add --transport http astering '" +
				url +
				'\' --header "Authorization: Bearer $ASTERING_MCP_TOKEN"'
			)
		if (client === 'chatgpt' || client === 'mistral') return ''
		return 'Authorization: Bearer <ASTERING_MCP_TOKEN>'
	})
	async function copy(value: string) {
		copied = failed = false
		try {
			await navigator.clipboard.writeText(value)
			copied = true
		} catch {
			failed = true
		}
	}
</script>

<div class="guide">
	<div class="url">
		<input
			type="text"
			aria-label={localize('user.settings.mcp.endpoint', zh ? 'MCP 接入地址' : 'MCP endpoint')}
			value={url}
			readonly
			onfocus={(e) => e.currentTarget.select()}
		/>
		<button class="action frame" onclick={() => copy(url)}>
			<Copy size={16} />{localize('misc.copy', zh ? '复制地址' : 'Copy URL')}
		</button>
	</div>
	<label>
		{zh ? '客户端设置方法' : 'Client instructions'}
		<select bind:value={client} onchange={() => (copied = failed = false)}>
			{#each clients as name}<option value={name.toLowerCase()}>{name}</option>{/each}
		</select>
	</label>
	<p>{intro}</p>
	{#if code}<code>{code}</code>
		<button class="action frame" onclick={() => copy(code)}>
			<Copy size={16} />{localize('misc.copy', zh ? '复制示例' : 'Copy example')}
		</button>{/if}
	{#if client === 'codex'}
		<details>
			<summary>config.toml</summary><code>
				{'[mcp_servers.astering]\nurl = ' +
					JSON.stringify(url) +
					'\nbearer_token_env_var = "ASTERING_MCP_TOKEN"'}
			</code>
		</details>
	{/if}
	{#if copied}<span role="status">
			<Check size={16} />{zh ? '已复制，未包含密钥。' : 'Copied without a secret.'}
		</span>
	{:else if failed}<span role="alert">{zh ? '请手动选择复制。' : 'Select and copy manually.'}</span>{/if}
</div>

<style>
	.guide {
		display: grid;
		gap: 10px;
		overflow-wrap: anywhere;
		min-width: 0;
		font-size: 0.86rem;
	}
	.url {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}
	input,
	select {
		padding: 9px 10px;
		border: 1px solid var(--line);
		background: var(--surface);
		color: var(--ink);
		min-height: 40px;
		min-width: 0;
	}
	input {
		flex: 1;
	}
	label,
	span {
		display: flex;
		gap: 8px;
		align-items: center;
		flex-wrap: wrap;
	}
	code {
		display: block;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		padding: 10px;
		background: var(--paper);
		line-height: 1.55;
		user-select: all;
		direction: ltr;
	}
	details {
		min-width: 0;
	}
	summary {
		cursor: pointer;
		line-height: 2.6;
	}
	p {
		margin: 0;
		line-height: 1.6;
	}
	button {
		justify-self: start;
	}
	@media (max-width: 560px) {
		input,
		select {
			font-size: 1rem;
		}
	}
</style>
