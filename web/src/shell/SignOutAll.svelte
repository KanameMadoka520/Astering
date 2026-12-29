<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { LogOut } from '@lucide/svelte'
	let { zh, busy, action }: { zh: boolean; busy: boolean; action: () => void } = $props()
	let modal: HTMLDialogElement
	const label = $derived(zh ? '退出此浏览器全部账号' : 'Sign out all accounts in this browser')
</script>

<button type="button" class="action all" disabled={busy} onclick={() => modal.showModal()}>
	<LogOut size={17} />{label}
</button>
<dialog bind:this={modal} aria-label={label}>
	<h3>{label}</h3>
	<p>
		{zh
			? '当前登录和这个浏览器记住的所有账号都将退出。其他标签页也会退出，请先保存工作。账号数据和其他设备的登录不受影响。'
			: 'This signs out the current session and all remembered accounts in this browser, including other tabs. Save your work first. Account data and other devices are unaffected.'}
	</p>
	<div>
		<button type="button" class="action" onclick={() => modal.close()}>{localize('misc.cancel', zh ? '取消' : 'Cancel')}</button>
		<button
			type="button"
			class="action all"
			disabled={busy}
			onclick={() => {
				modal.close()
				action()
			}}
		>
			{zh ? '确认全部退出' : 'Confirm sign out all'}
		</button>
	</div>
</dialog>

<style>
	.action.all {
		color: light-dark(#a7271e, #ffa090);
		white-space: normal;
		overflow-wrap: anywhere;
	}
	dialog {
		padding: 1.15rem;
		color: var(--ink);
		background: var(--surface);
		width: min(24rem, calc(100vw - 24px));
		border: 1px solid var(--ink);
		margin: auto;
	}
	dialog::backdrop {
		background: #0b0f1a92;
	}
	h3 {
		margin: 0;
		font-size: 1.1rem;
	}
	p {
		line-height: 1.55;
		font-size: 0.92rem;
	}
	div {
		display: flex;
		flex-wrap: wrap;
		justify-content: end;
		gap: 0.45rem;
	}
</style>
