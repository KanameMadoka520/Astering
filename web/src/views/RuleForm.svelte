<script lang="ts">
	import { untrack } from 'svelte'
	import type { Rule } from './rule'
	let {
		zh,
		rule,
		apply,
		search = false,
	}: { zh: boolean; rule: Rule; apply: (value: Rule) => void; search?: boolean } = $props()
	let query = $state(untrack(() => rule.q))
	let expression = $state(untrack(() => rule.expression))
	let include = $state(untrack(() => rule.includeNulls))
	let composing = false
	function submit(e: SubmitEvent) {
		e.preventDefault()
		if (composing) return
		apply({
			q: search ? query.trim() : rule.q,
			expression: expression.trim(),
			includeNulls: !!expression.trim() && include,
		})
	}
</script>

<form
	class="query-form"
	onsubmit={submit}
	oncompositionstart={() => (composing = true)}
	oncompositionend={() => (composing = false)}
>
	{#if search}
		<label>
			{zh ? '在整个视图中搜索' : 'Search the entire view'}
			<input type="search" class="ba-field" maxlength="250" bind:value={query} />
		</label>
	{/if}
	<label>
		{zh ? '筛选条件' : 'Filter expression'}
		<input
			class="ba-field"
			type="text"
			spellcheck="false"
			autocapitalize="off"
			autocomplete="off"
			placeholder="done = true"
			bind:value={expression}
		/>
	</label>
	<div class="examples">
		<button class="ba-control" type="button" onclick={() => (expression = 'done = true')}>
			{zh ? '已完成' : 'Completed'}
		</button>
		<button class="ba-control" type="button" onclick={() => (expression = 'due_date < now')}>
			{zh ? '截止时间已过' : 'Past due date'}
		</button>
	</div>
	<label class="missing">
		<input type="checkbox" disabled={!expression.trim()} bind:checked={include} />{zh
			? '包含筛选字段为空的任务'
			: 'Include tasks with missing values'}
	</label>
	<small>
		{zh
			? '在地址中保留搜索词和筛选条件，分享链接前请检查。'
			: 'Search terms and filters are part of the URL. Check them before sharing.'}
	</small>
	<button class="ba-control ba-solid" type="submit">{zh ? '显示结果' : 'Show results'}</button>
</form>

<style>
	.query-form,
	.query-form label {
		display: grid;
		min-width: 0;
		gap: 6px;
		color: var(--ink);
		font: 500 0.875rem var(--font);
	}
	.query-form {
		gap: 12px;
	}
	small {
		color: var(--muted);
		line-height: 1.55;
	}
	.examples,
	.query-form label.missing {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
	}
	.query-form label.missing {
		min-height: 40px;
	}
	.query-form input.ba-field {
		min-width: 0;
		width: 100%;
		font-size: 1rem;
	}
</style>
