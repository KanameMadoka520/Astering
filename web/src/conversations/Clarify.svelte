<script lang="ts">
	let {
		zh,
		choices,
		lock,
		onanswer,
		onstop,
	}: {
		zh: boolean
		choices: string[]
		lock: boolean
		onanswer: (answer: string) => void
		onstop: () => void
	} = $props()
	let answer = $state('')
	function send() {
		if (!lock && answer.trim()) onanswer(answer.trim())
	}
</script>

<div class="ar-composer">
	{#if choices.length}
		<div class="ar-choices">
			{#each choices as item}
				<button class="action" disabled={lock} aria-pressed={answer === item} onclick={() => (answer = item)}>
					{item}
				</button>
			{/each}
		</div>
	{/if}
	<textarea
		rows="2"
		bind:value={answer}
		readonly={lock}
		maxlength="12000"
		placeholder={zh ? '回复阿罗娜的问题…' : 'Answer Arona’s question…'}
		aria-label={zh ? '回复问题' : 'Answer question'}
		onkeydown={(e) => {
			if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || e.shiftKey || e.altKey) return
			if (matchMedia('(pointer:coarse)').matches && !e.ctrlKey && !e.metaKey) return
			e.preventDefault()
			send()
		}}></textarea>
	<div class="ar-row">
		<button class="action" disabled={lock} onclick={onstop}>{zh ? '停止执行' : 'Stop run'}</button>
		<button class="action solid" disabled={lock || !answer.trim()} onclick={send}>
			{zh ? '回复并继续' : 'Answer and continue'}
		</button>
	</div>
</div>

<style>
	.ar-choices {
		display: flex;
		flex-wrap: wrap;
		gap: 0.35rem;
		overflow: auto;
		max-height: min(20dvh, 9rem);
		padding: 0.3rem;
	}
	.ar-choices button {
		white-space: normal;
		height: auto;
		min-height: 2.1rem;
		overflow-wrap: anywhere;
		max-width: 100%;
		text-align: left;
	}
	.ar-choices [aria-pressed='true'] {
		box-shadow: inset 0 0 0 2px currentColor;
	}
	.ar-row {
		justify-content: space-between;
	}
</style>
