<script lang="ts">
	import { untrack } from 'svelte'
	import type { Card } from '../board/hierarchy'
	import type { BoardModel } from '../board/model.svelte'
	import { localize } from '../i18n/messages.svelte'
	import { dateKeys, type Clock } from './schedule'
	import { fieldLabel } from './labels'
	import Drawer from '../board/Drawer.svelte'
	let { board, task, clock, dismiss }: { board: BoardModel; task: Card; clock: Clock; dismiss: () => void } =
		$props()
	const original = untrack(() => task)
	let draft = $state(untrack(() => clock.draft(original)))
	let key = $derived('task:' + task.id)
	let busy = $derived(board.pending.has(key))
	let changes = $derived(clock.changes(draft, original))
	let error = $derived(board.errors.get(key))
	let zh = $derived(board.props.lang === 'zh-CN')
	async function save() {
		if (!board.editable(original) || !changes || busy || !Object.keys(changes).length) return
		const patch = changes
		const saved = await board.run(key, () => board.props.onupdate(original, patch), 'saved')
		if (saved) dismiss()
	}
	function close() {
		if (!busy) dismiss()
	}
</script>

<Drawer title={zh ? '安排时间' : 'Schedule'} closeLabel={board.t('close')} dismiss={close}>
	<strong>{task.title}</strong>
	<p>{clock.zone}</p>
	<form
		onsubmit={(e) => {
			e.preventDefault()
			save()
		}}
	>
		{#each dateKeys as key}
			<label>
				{fieldLabel(key, board.props.lang)}
				{#if task.all_day && key !== 'due_date'}
					<input
						type="date"
						class="ba-field"
						required
						min="1970-01-01"
						max="9998-12-30"
						bind:value={draft[key]}
						readonly={busy}
					/>
				{:else}
					<input
						type="datetime-local"
						class="ba-field"
						step="1"
						min="1970-01-01T00:00:00"
						max="9998-12-31T23:59:59"
						bind:value={draft[key]}
						readonly={busy}
					/>
				{/if}
			</label>
		{/each}
		<p>
			{task.all_day
				? zh
					? '全天任务包括所选首日和末日。截止时间单独设置。'
					: 'All-day tasks include both dates. Due time is independent.'
				: zh
					? '清空时间并保存可取消对应安排。'
					: 'Clear a field and save to remove that date.'}
		</p>
		{#if !changes}<div role="alert" class="ba-issue">
				{zh
					? '请检查时间顺序，避开夏令时跳过或重复的时刻。'
					: 'Check the time range and avoid skipped or ambiguous local times.'}
			</div>{/if}
		{#if error}<div role="alert" class="ba-issue">{board.t(error)}</div>{/if}
		<div class="ba-row">
			<button class="ba-control ba-solid" disabled={busy || !changes || !Object.keys(changes).length}>
				{board.t(busy ? 'saving' : 'save')}
			</button>
			<button class="ba-control" type="button" disabled={busy} onclick={close}>{board.t('cancel')}</button>
		</div>
	</form>
</Drawer>

<style>
	form,
	label {
		display: grid;
		min-width: 0;
		gap: 7px;
	}
	form {
		gap: 16px;
	}
	p {
		color: var(--muted);
		font-size: 0.875rem;
	}
</style>
