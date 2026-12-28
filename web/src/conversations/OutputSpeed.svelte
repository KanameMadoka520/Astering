<script lang="ts">
	import type { ModelStep } from '@sdk/types.gen'
	import { speed } from './format'

	let { step, zh }: { step?: ModelStep; zh: boolean } = $props()
	const labels = {
		stream: ['输出速度', 'Output speed'],
		visible: ['可见输出速度', 'Visible output speed'],
		request: ['请求平均速度', 'Request-average speed'],
	}
	const descriptions = {
		stream: [
			'首个输出后报告的 Token 数除以余下的请求时间。',
			'Reported output after the first token, divided by the remaining request time.',
		],
		visible: [
			'仅计算首段可见文字之后的可见 Token。',
			'Only visible output tokens after the first text are counted.',
		],
		request: [
			'报告的全部输出 Token 数除以本次请求的总耗时。',
			'Reported output tokens divided by the full duration of this request.',
		],
		usage: ['供应商未报告完整的输出 Token 数。', 'The provider did not report complete output token counts.'],
		timing: ['本次回复缺少有效的计时。', 'Timing is missing or invalid for this response.'],
		short: [
			'本次回复报告的输出不足以计算速度。',
			'This response reported too few output tokens to measure speed.',
		],
		tools: [
			'本次请求包含工具参数，无法计算文本输出速度。',
			'This request included tool arguments, so text output speed is unavailable.',
		],
	}
	let lang = $derived(zh ? 0 : 1)
	let number = $derived(new Intl.NumberFormat(zh ? 'zh-CN' : 'en', { maximumFractionDigits: 3 }))
	let rounded = $derived(
		new Intl.NumberFormat(zh ? 'zh-CN' : 'en', { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
	)
	let result = $derived(speed(step))
	let label = $derived(labels[result.rate === null ? 'stream' : result.mode][lang])
	let value = $derived(
		result.rate === null ? (zh ? '不可用' : 'Unavailable') : rounded.format(result.rate) + ' tokens/s',
	)
</script>

<details>
	<summary>{label} · {value}</summary>
	<div class="explanation">
		<p>{descriptions[result.rate === null ? result.reason : result.mode][lang]}</p>
		{#if result.rate !== null}
			<p>
				{result.mode === 'request'
					? number.format(result.tokens)
					: '(' + number.format(result.tokens) + ' − 1)'}
				÷ {number.format(result.durationMs / 1000)} s
			</p>
		{/if}
		{#if step?.model}<p>{zh ? '模型' : 'Model'} · {step.model}</p>{/if}
	</div>
</details>

<style>
	details {
		min-inline-size: 0;
		max-inline-size: 100%;
		overflow-wrap: anywhere;
	}
	summary {
		padding-block: 4px;
		cursor: pointer;
	}
	.explanation {
		display: grid;
		gap: 4px;
		border-inline-start: 1px solid var(--line);
		padding: 4px 8px;
		color: var(--ink);
	}
	p {
		margin: 0;
	}
	@media (width <= 768px) {
		summary {
			min-block-size: 44px;
			padding-block: 12px;
		}
	}
</style>
