<script lang="ts">
	import { untrack } from 'svelte'
	import { wellnessSave } from '@sdk/sdk.gen'
	import type { WellnessPreferences } from '@sdk/types.gen'
	import { ArrowUpRight, Check, Droplet, PencilLine, RefreshCcw } from '@lucide/svelte'
	import portrait from '../conversations/portrait'
	import type { Journal } from './types'
	import { explain, label, presets } from './model'
	import Sharing from './Sharing.svelte'
	import History from './History.svelte'
	let { journal }: { journal: Journal } = $props()
	let zh = $derived(journal.lang === 'zh-CN')
	let model = $derived(journal.settings.model)
	const copy = () => ({ ...journal.settings.preferences })
	let base = $state(untrack(copy))
	let prefs = $state(untrack(copy))
	let goal = $state<number | undefined>(untrack(() => prefs.water_goal || undefined))
	let changed = $derived(
		(goal || 0) !== base.water_goal || prefs.preset !== base.preset || prefs.preference !== base.preference,
	)
	let sending = $state(false),
		error = $state('')
	let custom = $state(false)
	const hints: Record<WellnessPreferences['preset'], [string, string]> = {
		balanced: ['看一餐的搭配和可以补充的食材。', 'Look at balance and foods you might add.'],
		energy: ['关注份量、烹调方式和热量区间。', 'Focus on portions, cooking methods and calorie ranges.'],
		protein: ['关注蛋白质来源和搭配。', 'Consider protein sources and combinations.'],
		variety: ['看看有哪些食物种类和可替换选项。', 'Look at food groups and alternatives.'],
		custom: ['使用你写下的固定偏好。', 'Use your own instructions.'],
	}
	function reset() {
		base = copy()
		prefs = copy()
		goal = prefs.water_goal || undefined
		error = ''
		custom = prefs.preset === 'custom'
	}
	$effect(() => {
		if (!changed && !sending && journal.settings.preferences.revision > base.revision) reset()
	})
	$effect(() =>
		journal.nav.guard(
			(leaving) =>
				(!changed && !sending) ||
				(!leaving &&
					!sending &&
					window.confirm(zh ? '分析偏好还没有保存，确定离开？' : 'Leave without saving your preferences?')),
		),
	)
	async function save(event: SubmitEvent) {
		event.preventDefault()
		if (sending || !changed) return
		sending = true
		error = ''
		try {
			const body = { ...prefs, water_goal: goal || 0, preference: prefs.preference.trim() }
			const { data } = await wellnessSave({ client: journal.session.client, body })
			journal.session.check()
			base = { ...body, revision: data.revision }
			prefs = { ...base }
			journal.refresh()
			journal.notice(zh ? '个人偏好已保存' : 'Preferences saved')
		} catch (e) {
			error = explain(e, zh)
			journal.refresh()
		} finally {
			sending = false
		}
	}
</script>

<div class="wj-settings">
	<form onsubmit={save} class="wj-card wj-form">
		<fieldset disabled={sending}>
			<div class="wj-group-name">
				<Droplet size={20} />
				<h2>{zh ? '每日饮水目标' : 'Daily water goal'}</h2>
			</div>
			<label class="wj-field">
				<span>{zh ? '个人目标（毫升）' : 'Personal goal (mL)'}</span>
				<input
					type="number"
					step="1"
					min="100"
					max="10000"
					inputmode="numeric"
					placeholder={zh ? '留空不设置目标' : 'Leave blank for no goal'}
					bind:value={goal}
				/>
			</label>
			<div class="wj-row">
				<button type="button" class="wj-chip" aria-pressed={!goal} onclick={() => (goal = undefined)}>
					{zh ? '不设目标' : 'Off'}
				</button>
				{#each [1200, 1500, 2000, 2500] as ml}
					<button type="button" class="wj-chip" aria-pressed={goal === ml} onclick={() => (goal = ml)}>
						{ml}
					</button>
				{/each}
			</div>
			<small>
				{zh
					? '只用于你自己的打卡进度和趋势对照。修改目标不会改动实际饮水记录。'
					: 'Your goal is a reference for progress and trends. Updates never change your actual logs.'}
			</small>
			<div class="wj-group-name wj-divider">
				<img src={portrait} width="30" height="30" alt="" />
				<h2>{zh ? '阿罗娜分析偏好' : 'Arona preferences'}</h2>
			</div>
			<button class="wj-connection" type="button" onclick={() => journal.nav.go('/user/settings/ai')}>
				<div>
					<small>{zh ? '我的默认模型' : 'My default model'}</small>
					<strong>{model?.model || (zh ? '选择模型接入' : 'Choose an AI connection')}</strong>
				</div>
				{#if model}<span>
						{model.supports_image ? (zh ? '文字与图片' : 'Text + images') : zh ? '仅文字' : 'Text only'}
					</span>{/if}
				<ArrowUpRight size={17} />
			</button>
			<div class="wj-options">
				{#each presets as preset}
					<label class={{ on: prefs.preset === preset }}>
						<input type="radio" name="wellness-preset" value={preset} bind:group={prefs.preset} />
						<span><b>{label(preset, zh)}</b><small>{hints[preset][zh ? 0 : 1]}</small></span>
					</label>
				{/each}
			</div>
			{#if prefs.preset === 'custom' || custom}
				<label class="wj-field">
					<span>{zh ? '自定义提示词' : 'Your instructions'} · {prefs.preference.length}/800</span>
					<textarea
						rows="4"
						bind:value={prefs.preference}
						maxlength="800"
						required={prefs.preset === 'custom'}
						placeholder={zh
							? '例如，偏好家常中餐，建议尽量用常见食材。估算前先说明用了哪些份量假设。'
							: 'For example, suggest everyday ingredients and explain portion assumptions.'}></textarea>
				</label>
			{:else if prefs.preference}
				<button type="button" class="wj-link" onclick={() => (custom = true)}>
					<PencilLine size={15} />{zh ? '编辑已存提示词' : 'Edit saved instructions'}
				</button>
			{/if}
			<small>
				{zh
					? '只有点“阿罗娜分析”才把这顿饭和选中的偏好发给你的模型。自定义提示词仅在选择“自定义”时生效。分析会作为评论发布，避免写入不愿分享的隐私。'
					: 'Only “Ask Arona” sends this meal and the selected preference to your model. Your instructions apply in Custom mode. The result is a comment, so leave out sensitive details.'}
			</small>
		</fieldset>
		{#if error}<p class="wj-feedback error" role="alert">{error}</p>{/if}
		{#if journal.settings.preferences.revision > base.revision && changed}
			<div class="wj-feedback" role="alert">
				{zh ? '其他设备更新了设置。' : 'Settings changed elsewhere.'}
				<button type="button" class="wj-link" onclick={reset}>
					<RefreshCcw size={14} />{zh ? '读取最新设置' : 'Load latest'}
				</button>
			</div>
		{/if}
		<div class="wj-form-actions">
			{#if changed}<button class="wj-btn" type="button" onclick={reset} disabled={sending}>
					{zh ? '撤销修改' : 'Reset'}
				</button>{/if}
			<button
				type="submit"
				class="wj-btn solid"
				disabled={sending || !changed || (prefs.preset === 'custom' && !prefs.preference.trim())}
			>
				<Check size={17} />
				{sending
					? zh
						? '保存中…'
						: 'Saving…'
					: changed
						? zh
							? '保存个人偏好'
							: 'Save preferences'
						: zh
							? '已保存'
							: 'Saved'}
			</button>
		</div>
	</form>
	<div class="wj-secondary">
		<Sharing {journal} />
		<History {journal} />
	</div>
</div>
