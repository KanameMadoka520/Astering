<script lang="ts">
	import { SquarePlus, X } from '@lucide/svelte'
	import { hideInstallation, installation, requestInstallation } from './installation.svelte'

	let { zh, settings = false }: { zh: boolean; settings?: boolean } = $props()
	let instructions = $state(false)
	const uid = $props.id()
	const apple =
		/iPhone|iPad|iPod/.test(navigator.userAgent) ||
		(navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
	async function add() {
		if (instructions) {
			instructions = false
			return
		}
		if (!(await requestInstallation())) instructions = true
	}
</script>

{#if installation.available && (settings || !installation.hidden)}
	<section
		class={{ promote: !settings }}
		data-home-install={settings ? 'settings' : 'home'}
		aria-label={zh ? '网页快捷方式' : 'Web app shortcut'}
	>
		<div class="row">
			<button
				class="action"
				onclick={add}
				aria-expanded={instructions}
				aria-controls={instructions ? uid : undefined}
				disabled={installation.busy}
			>
				<SquarePlus size={17} />{zh ? '将 Astering 添加到主屏幕' : 'Add Astering to Home Screen'}
			</button>
			{#if !settings}
				<button
					class="icon-key"
					onclick={hideInstallation}
					aria-label={zh ? '隐藏安装提示' : 'Hide install tip'}
				>
					<X size={16} />
				</button>
			{/if}
		</div>
		{#if instructions}
			<p id={uid} role="status">
				{#if apple}
					{zh
						? '在 Safari 中点“分享”，选择“添加到主屏幕”，再点“添加”。'
						: 'In Safari, tap Share, then Add to Home Screen, then Add.'}
				{:else}
					{zh
						? '在浏览器菜单中选择“安装应用”或“添加到主屏幕”。如果没有这些选项，可先保存为书签。'
						: 'In the browser menu, choose Install app or Add to Home Screen. If neither appears, bookmark this page.'}
				{/if}
			</p>
		{/if}
	</section>
{/if}

<style>
	.promote {
		flex: none;
		padding: 0 8px;
		border-bottom: 1px solid var(--line);
		background: var(--surface);
	}
	.row {
		display: flex;
		align-items: center;
		gap: 4px;
	}
	.action {
		min-width: 0;
		flex: 1;
		text-align: start;
		justify-content: flex-start;
		line-height: 1.25;
		white-space: normal;
	}
	.promote .action {
		background: transparent;
		border: 0;
		font-size: 0.83rem;
	}
	.icon-key {
		flex: none;
	}
	p {
		margin: 0;
		padding: 6px 10px 10px;
		font-size: 0.86rem;
		line-height: 1.45;
	}
	@media (pointer: coarse) {
		button {
			min-block-size: 44px;
		}
		.icon-key {
			min-width: 44px;
		}
	}
</style>
