<script lang="ts">
	import {
		Droplet,
		Plus,
		CupSoda,
		Utensils,
		CornerUpLeft,
		Check,
		ArrowUpRight,
		RefreshCcw,
	} from '@lucide/svelte'
	import type { WellnessReceipt, WellnessNew } from '@sdk/types.gen'
	import { wellnessCreate, wellnessDelete } from '@sdk/sdk.gen'
	import { calendarDateLabel } from '../calendar/calendar'
	import { creationKey } from '../core/creation'
	import { calories, defaultMeal, destination, explain, label, timeIn, weekOf } from './model'
	import { indexSummaries, mealKinds } from './trends'
	import type { Journal, DaySummary, MealKind } from './types'
	import Plate from './Plate.svelte'
	import LogWithArona from './LogWithArona.svelte'
	import Vessel from './Vessel.svelte'
	let {
		journal,
		today,
		day,
		days,
		select,
		onDrink,
		open,
	}: {
		journal: Journal
		today: string
		day: string
		days: DaySummary[]
		select: (date: string) => void
		onDrink: () => void
		open: (kind: MealKind | 'water') => void
	} = $props()
	let zh = $derived(journal.lang === 'zh-CN')
	let goal = $derived(journal.settings.preferences.water_goal)
	let stats = $derived(indexSummaries(days))
	let current = $derived(stats.get(day))
	let volume = $derived(current?.water_ml ?? 0),
		count = $derived(current?.water_count ?? 0)
	let meals = $derived(current?.meal_count ?? 0)
	let coverage = $derived(current?.kcal_count ?? 0)
	let percent = $derived(goal ? Math.round((volume / goal) * 100) : 0)
	let pending = $state(0),
		last = $state<{ record: WellnessReceipt; date: string; ml: number }>()
	let attempt = $state<WellnessNew>()
	let failure = $state('')
	async function drink(ml: number) {
		if (pending) return
		const { session, settings, refresh } = journal
		const date = day
		if (!attempt || attempt.water_ml !== ml || !attempt.local_time.startsWith(date)) {
			attempt = {
				client_id: creationKey(),
				kind: 'water',
				water_ml: ml,
				local_time: date + 'T' + timeIn(settings.timezone),
			}
		}
		pending = ml
		failure = ''
		try {
			const { data } = await wellnessCreate({ client: session.client, body: attempt })
			session.check()
			attempt = undefined
			last = { record: data, date, ml }
			if (date === day) onDrink()
			refresh()
		} catch (e) {
			failure = explain(e, zh)
		} finally {
			pending = 0
		}
	}
	async function undo() {
		if (!last || pending) return
		const { session, refresh } = journal
		pending = -1
		failure = ''
		try {
			await wellnessDelete({
				client: session.client,
				path: { id: last.record.id },
				query: { revision: last.record.revision },
			})
			last = undefined
			refresh()
		} catch (e) {
			failure = explain(e, zh)
			refresh()
		} finally {
			pending = 0
		}
	}
	function meal() {
		open(defaultMeal(timeIn(journal.settings.timezone)))
	}
</script>

<div class="wj-week" aria-label={zh ? '本周记录' : 'Journal week'}>
	{#each weekOf(day) as date}
		{const item = $derived(stats.get(date))}
		<button
			class={{ active: day === date, today: today === date }}
			aria-pressed={day === date}
			disabled={date > today || date < '1900-01-01'}
			title={date +
				' · ' +
				(item?.water_ml ?? 0) +
				' mL · ' +
				(item?.meal_count ?? 0) +
				(zh ? ' 餐' : ' meals')}
			onclick={() => select(date)}
		>
			<span>{calendarDateLabel(date, journal.lang, { weekday: 'short' })}</span>
			<b>{Number(date.slice(8))}</b>
			<div class="wj-pips" aria-hidden="true">
				<i class={{ on: !!item?.meal_count }}></i><i class={{ on: !!item?.water_count }}></i>
			</div>
		</button>
	{/each}
</div>
{#key day}<LogWithArona {journal} {day} />{/key}
<div class="wj-meters">
	<section class="wj-meter water">
		<div class="wj-meter-line">
			<div>
				<h2>
					<Droplet size={17} />{zh ? '饮水量' : 'Water intake'}<span>{count} {zh ? '次' : 'logs'}</span>
				</h2>
				<div class="wj-reading"><b>{volume.toLocaleString(journal.lang)}</b> <span>mL</span></div>
				<button
					class="wj-target"
					onclick={() => journal.nav.go(destination('settings', day === today ? undefined : day))}
				>
					{#if goal}
						{#if volume >= goal}<Check size={14} />{/if}
						{zh ? '目标' : 'Goal'}
						{goal} mL · {percent}%
					{:else}{zh ? '设置每日饮水目标' : 'Set a daily water goal'}{/if}
					<ArrowUpRight size={14} />
				</button>
			</div>
			<Vessel amount={volume} {goal} />
		</div>
		{#if goal}<div class="wj-water-line"><span style:width={Math.min(100, percent) + '%'}></span></div>{/if}
		<div class="wj-fast">
			{#each [150, 250, 500] as ml}
				<button
					class="wj-quick"
					disabled={pending !== 0}
					onclick={() => drink(ml)}
					aria-label={zh ? `记录 ${ml} 毫升饮水` : `Log ${ml} mL water`}
				>
					{#if pending === ml}<RefreshCcw class="wj-spin" size={15} />{:else}<Plus size={14} />{/if}
					{ml}<small>mL</small>
				</button>
			{/each}
			<button class="wj-quick more" onclick={() => open('water')}>
				<CupSoda size={16} />{zh ? '自定' : 'Other'}
			</button>
		</div>
	</section>
	<section class="wj-meter meals">
		<div class="wj-meter-line">
			<div>
				<h2><Utensils size={17} />{zh ? '餐食记录' : 'Meals'}<span>{meals} {zh ? '餐' : 'logs'}</span></h2>
				<div class={['wj-reading', { range: current?.kcal_low !== current?.kcal_high }]}>
					<b>{calories(current?.kcal_low ?? null, current?.kcal_high ?? null)}</b><span>kcal</span>
				</div>
				<p>
					{meals
						? zh
							? `已计入 ${coverage} / ${meals} 餐热量`
							: `Calories for ${coverage} of ${meals} meals`
						: zh
							? '手填热量或请阿罗娜估算'
							: 'Enter calories or ask Arona'}
				</p>
			</div>
			<Plate day={current} />
		</div>
		<div class="wj-meal-actions">
			<div class="wj-slots">
				{#each mealKinds as kind}
					{const value = $derived(current?.[kind] ?? 0)}
					<button
						class={{ on: value > 0 }}
						onclick={() => open(kind)}
						aria-label={zh ? '记录' + label(kind, zh) : 'Log ' + label(kind, zh)}
					>
						<i>{value || ''}</i>{label(kind, zh)}
					</button>
				{/each}
			</div>
			<button class="wj-btn colored" onclick={meal}><Plus size={17} />{zh ? '记一餐' : 'Log meal'}</button>
		</div>
	</section>
</div>
{#if failure}
	<div class="wj-feedback error" role="alert">
		{failure}
		{#if attempt?.water_ml}<button class="wj-btn" onclick={() => drink(attempt?.water_ml || 0)}>
				{zh ? '重试' : 'Retry'}
			</button>{/if}
	</div>
{:else if last && last.date === day && volume >= last.ml}
	<div class="wj-inline-receipt" role="status">
		<Check size={15} />{zh ? '刚刚记录' : 'Just logged'}
		{last.ml} mL
		<button class="wj-link" onclick={undo} disabled={pending !== 0}>
			<CornerUpLeft size={14} />{zh ? '撤销这次饮水' : 'Undo this drink'}
		</button>
	</div>
{/if}
