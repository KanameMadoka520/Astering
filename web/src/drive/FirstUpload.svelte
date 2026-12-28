<script lang="ts">
	import { Plus } from '@lucide/svelte'
	let { zh, busy, choose }: { zh: boolean; busy: boolean; choose: () => void } = $props()
</script>

<section class="first">
	<svg viewBox="0 0 280 112" fill="none" aria-hidden="true">
		<g stroke="currentColor" opacity=".34">
			<path d="M5 22h270M5 90h270M55 8v96M225 8v96" stroke-dasharray="3 4" />
			<path d="M10 15v14m-7-7h14m253 61v14m-7-7h14M42 78h28m140-44h28" />
			<ellipse cx="139" cy="82" rx="91" ry="17" />
		</g>
		<g stroke="currentColor" stroke-linejoin="round" stroke-width="1.5">
			<path d="m93 64 42-24 57 29-44 27Z" fill="var(--dim)" opacity=".8" />
			<path d="M94 61V21l11-6 18 10 5 10 36 20v38l-12 6Z" fill="var(--surface)" />
			<path d="M95 21l22 12 5 10 31 16 11-5M152 60v38" />
			<path d="m106 50 2-38 49 25 4 41Z" fill="var(--paper)" />
			<path d="m112 22 32 17m-32-11 19 10M127 60l15-36 37 18-21 45Z" fill="var(--surface)" />
			<path d="m147 37 21 10m-23-6 14 7m-16-2 17 9" />
			<path d="m95 62 12-10 10-17 55 31 12-6-20 33-12 6Z" fill="var(--accent)" />
			<path d="m95 62 16-27 56 31-15 33Z" fill="var(--surface)" />
			<path d="m112 45 21 12-5 9-21-12Z" fill="currentColor" />
			<path d="m130 77 5-9m-1 11 5-9m-1 11 5-9m-1 11 5-9" />
		</g>
		<path d="M190 6q0 17 15 18-15 2-15 18-2-16-16-18 15-1 16-18" fill="var(--blue)" />
		<path d="M76 25v14m-7-7h14m114 34h10m-5-5v10" stroke="currentColor" stroke-width="1.5" />
	</svg>
	<h2>{zh ? '还没有文件' : 'No files yet'}</h2>
	<p class="hint">
		{zh
			? '上传一次，就能在任务、项目和对话中重复使用。'
			: 'Upload once and reuse files in tasks, projects and conversations.'}
	</p>
	<button class="action solid" disabled={busy} onclick={choose}>
		<Plus size={17} />{zh ? '选择文件' : 'Choose files'}
	</button>
</section>

<style>
	.first {
		display: grid;
		place-items: center;
		gap: 10px;
		text-align: center;
		padding: 14px;
		margin: auto;
		max-width: 100%;
	}
	svg {
		width: min(18rem, 75cqw);
		height: clamp(64px, 15dvh, 130px);
	}
	h2 {
		font: 760 clamp(1.05rem, 2cqw, 1.4rem)/1.2 var(--display);
		margin: 0;
	}
	p.hint {
		max-width: 38ch;
		text-wrap: balance;
	}
	.action {
		min-height: 44px;
	}
</style>
