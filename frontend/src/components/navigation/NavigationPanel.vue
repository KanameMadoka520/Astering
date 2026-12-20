<script setup lang="ts">
import {computed, nextTick, onMounted, ref, watch} from 'vue'
import {useI18n} from 'vue-i18n'

import BaseButton from '@/components/base/BaseButton.vue'
import {queryClient} from '@/client/queryClient'
import {projectsQuery} from '@/client/queries/projects'
import {useCommandNavigation} from '@/composables/navigation/useCommandNavigation'
import {getProjectTitle} from '@/helpers/getProjectTitle'
import {useIsMobile} from '@/composables/useIsMobile'
import {useVisualViewport} from '@/composables/useVisualViewport'
import NavigationMark from './NavigationMark.vue'

const props = defineProps<{previous?: string}>()
const {t} = useI18n({useScope: 'global'})
const {
	page,
	speech,
	phase,
	problem,
	choices,
	selection,
	text,
	allowAssistant,
	submit,
	choose,
	cancel,
	edit,
	clear,
	record,
} = useCommandNavigation(() => props.previous)
const {
	enabled,
	autoStart,
	stage,
	level,
	elapsed,
	source,
	local,
	personal,
	assistant,
	loading,
	failed,
	supported,
	speechError,
	reload,
} = speech

const mobile = useIsMobile()
const {viewport} = useVisualViewport()
const compact = computed(() => selection.value?.prompt || issue.value || (!enabled.value && !loading.value) ||
	viewport.value.height <= 520)
const input = ref<HTMLInputElement>()
const options = ref<HTMLDetailsElement>()
const list = ref<HTMLElement>()
const composing = ref(false)
const step = computed(() => stage.value || phase.value)
const listening = computed(() => stage.value === 'listening')
const offerPersonal = computed(() => supported && !loading.value && !local.value && personal.value && source.value === 'local')
const issue = computed(() => problem.value ?? speechError.value)
const prompt = computed(() => selection.value?.prompt)
const micTitle = computed(() => listening.value ? t('voiceNav.stop')
	: step.value ? t('voiceNav.abort') : t('voiceNav.listen'))
const note = computed(() => {
	if (listening.value && choices.value.length === 1) return t('voiceNav.listenConfirm')
	if (listening.value && choices.value.length > 1) return t('voiceNav.listenChoice')
	if (listening.value) return t('voiceNav.listenHint')
	if (step.value) return micTitle.value
	if (!supported) return t('voiceNav.errors.unsupported')
	if (loading.value && !enabled.value) return t('voiceNav.loadingEngines')
	if (failed.value) return t('voiceNav.checkFailed')
	if (offerPersonal.value) return t('voiceNav.personalSummary')
	if (!enabled.value) return t('voiceNav.hintText')
	return t(source.value === 'personal' ? 'voiceNav.personalSummary' : 'voiceNav.hint')
})
const suggestAssistant = computed(() => assistant.value && text.value.trim() && !step.value &&
	(issue.value === 'unrecognized' || issue.value === 'provider' || prompt.value === 'noMatch' || prompt.value === 'choose'))
const projectExample = computed(() => {
	const projects = queryClient.getQueryData(projectsQuery().queryKey)?.projects
	const sample = projects?.find(item =>
		!item.is_archived && item.title && item.title.length <= 18 && item.views.some(view => view.view_kind === 'kanban'),
	)
	return sample ? t('voiceNav.exampleProject', {project: getProjectTitle(sample)}) : t('voiceNav.exampleBoard')
})
const exampleGroup = ref(0)
const examples = computed(() => [
	[
		{icon: 'calendar', label: t(page.value?.kind === 'calendar' ? 'voiceNav.exampleTurn' : 'voiceNav.exampleCalendar')},
		{icon: 'table', label: page.value?.kind === 'board' ? t('voiceNav.exampleColumn') : projectExample.value},
		{icon: 'compass', label: t('voiceNav.exampleCompass')},
		{icon: 'book-open', label: t('voiceNav.exampleNotes')},
	],
	[
		{icon: 'clock', label: t('voiceNav.exampleOverdue')},
		{icon: 'folder', label: t('voiceNav.exampleDrive')},
		{icon: 'calendar-check', label: t('voiceNav.exampleTime')},
		{icon: 'history', label: t('voiceNav.exampleHistory')},
	],
	[
		{icon: 'sliders', label: t('voiceNav.examplePreferences')},
		{icon: 'bolt', label: t('voiceNav.exampleAutomations')},
		{icon: 'microphone', label: t('voiceNav.exampleSpeech')},
		{icon: 'hard-drive', label: t('voiceNav.exampleStorage')},
	],
] as const)

function example(value: string) {
	if (step.value) return
	edit(value)
	submit()
}

function submitText() {
	if (composing.value || step.value || !text.value.trim()) return
	if (mobile.value) input.value?.blur()
	submit()
}

function startOver() {
	clear()
	input.value?.focus({preventScroll: true})
}

function onRecord() {
	if (options.value) options.value.open = false
	record()
}

function startPersonal() {
	if (step.value || !offerPersonal.value) return
	source.value = 'personal'
	onRecord()
}

function focusChoice(event: KeyboardEvent) {
	if (composing.value || event.isComposing || !choices.value.length) return
	const buttons = list.value?.querySelectorAll<HTMLButtonElement>('[data-navigation-choice]')
	if (!buttons?.length) return
	event.preventDefault()
	const index = Array.from(buttons).indexOf(document.activeElement as HTMLButtonElement)
	if (event.key === 'ArrowUp') {
		if (index === 0) input.value?.focus()
		else buttons[index < 0 ? buttons.length - 1 : index - 1].focus()
	} else {
		buttons[(index + 1) % buttons.length].focus()
	}
}

watch(selection, async result => {
	if (!result) return
	await nextTick()
	list.value?.scrollIntoView({block: 'nearest'})
})
onMounted(() => {
	if (!mobile.value && !autoStart.value) input.value?.focus({preventScroll: true})
})
</script>

<template>
	<div class="nav-body">
		<div
			class="nav-intro"
			:class="{'is-compact': compact}"
		>
			<div class="nav-sound">
				<BaseButton
					v-if="enabled || step || loading"
					class="nav-speak"
					data-navigation-record
					:class="{'is-listening': listening, 'is-busy': step && !listening}"
					:aria-label="micTitle"
					:aria-disabled="!enabled && !step"
					:title="micTitle"
					:style="{'--voice-level': level}"
					@click="onRecord"
				>
					<NavigationMark v-if="!step" />
					<Icon
						v-else
						:icon="listening ? 'stop' : 'times'"
					/>
				</BaseButton>
				<span
					v-if="listening"
					aria-hidden="true"
					class="nav-timer"
				>{{ t('voiceNav.timer', {seconds: Math.floor(elapsed)}) }}</span>
			</div>
			<div
				class="nav-prompt"
				role="status"
			>
				<h3>{{ step ? t('voiceNav.step.' + step) : prompt ? t('voiceNav.prompt.' + prompt) : t('voiceNav.ask') }}</h3>
				<p v-if="!issue">
					<template v-if="!step && choices.length && enabled">
						{{ t(choices.length === 1 ? 'voiceNav.narrowOne' : 'voiceNav.narrow') }}
					</template>
					<template v-else>
						{{ note }}
					</template>
				</p>
			</div>
		</div>
		<BaseButton
			v-if="offerPersonal && !step"
			class="nav-again"
			data-navigation-personal
			@click="startPersonal"
		>
			{{ t('voiceNav.startPersonal') }}
		</BaseButton>
		<form
			class="nav-search"
			@submit.prevent="submitText"
			@keydown.down="focusChoice"
			@keydown.up="focusChoice"
		>
			<input
				ref="input"
				data-navigation-input
				type="text"
				autocomplete="off"
				spellcheck="false"
				maxlength="240"
				enterkeyhint="go"
				:placeholder="t('voiceNav.placeholder')"
				:aria-label="t('voiceNav.placeholder')"
				:value="text"
				@input="edit(($event.target as HTMLInputElement).value)"
				@compositionstart="composing = true"
				@compositionend="composing = false"
			>
			<button
				v-if="text && !step"
				type="button"
				class="nav-clear"
				:aria-label="t('voiceNav.clear')"
				@click="startOver"
			>
				<Icon icon="times" />
			</button>
			<button
				v-if="step"
				type="button"
				class="nav-abort"
				data-navigation-cancel
				@click="cancel"
			>
				{{ t('voiceNav.cancel') }}
			</button>
			<button
				v-else
				type="submit"
				class="nav-go"
				data-navigation-submit
				:aria-disabled="!text.trim()"
				:aria-label="t('voiceNav.submit')"
				:title="t('voiceNav.submit')"
			>
				<Icon icon="arrow-up" />
			</button>
		</form>

		<div
			v-if="issue"
			role="alert"
			class="nav-problem"
		>
			{{ t('voiceNav.errors.' + issue) }}
		</div>

		<div
			v-if="choices.length"
			ref="list"
			class="nav-options"
			@keydown.down="focusChoice"
			@keydown.up="focusChoice"
		>
			<BaseButton
				v-for="(choice, index) in choices"
				:key="index"
				class="nav-choice"
				:data-navigation-choice="index + 1"
				:aria-disabled="Boolean(phase)"
				@click="choose(choice)"
			>
				<span class="nav-index">{{ index + 1 }}</span>
				<span class="nav-target">
					<strong>{{ choice.label || t('voiceNav.pages.' + choice.page) }}</strong>
					<small v-if="choice.label || choice.detail">
						{{ [t('voiceNav.pages.' + choice.page), choice.detail].filter(Boolean).join(' · ') }}
					</small>
				</span>
				<Icon icon="chevron-right" />
			</BaseButton>
		</div>
		<div
			v-if="suggestAssistant"
			class="nav-consult"
		>
			<BaseButton
				data-navigation-ask
				@click="submit(true)"
			>
				<Icon icon="compass" /> {{ t('voiceNav.askAssistant') }}
			</BaseButton>
			<small>{{ t('voiceNav.assistantOnce') }}</small>
		</div>

		<div
			v-if="!prompt"
			:inert="Boolean(step)"
			class="nav-examples"
		>
			<p>
				{{ t('voiceNav.examples') }}
				<BaseButton
					class="nav-swap"
					data-navigation-swap
					@click="exampleGroup = (exampleGroup + 1) % examples.length"
				>
					{{ t('voiceNav.moreExamples') }}
				</BaseButton>
			</p>
			<div aria-live="polite">
				<BaseButton
					v-for="sample in examples[exampleGroup]"
					:key="sample.icon"
					:data-navigation-example="sample.icon"
					:title="sample.label"
					@click="example(sample.label)"
				>
					<Icon :icon="sample.icon === 'clock' || sample.icon === 'calendar-check' ? ['far', sample.icon] : sample.icon" />
					<span>{{ sample.label }}</span>
				</BaseButton>
			</div>
		</div>
		<BaseButton
			v-else
			class="nav-again"
			:aria-disabled="Boolean(step)"
			@click="startOver"
		>
			{{ t('voiceNav.tryAnother') }}
		</BaseButton>
		<details
			ref="options"
			:inert="Boolean(step)"
			class="nav-prefs"
			data-navigation-options
		>
			<summary>
				<Icon icon="sliders" />
				<span>{{ t('voiceNav.openOptions') }}</span>
				<small v-if="!loading">
					{{ enabled ? t('voiceNav.' + source) : t('voiceNav.noMic') }}
				</small>
				<Icon icon="chevron-down" />
			</summary>
			<div class="nav-prefs-body">
				<label
					v-if="local && personal && supported"
					class="nav-source"
				>
					{{ t('voiceNav.source') }}
					<select
						v-model="source"
						data-navigation-source
					>
						<option value="local">{{ t('voiceNav.local') }}</option>
						<option value="personal">{{ t('voiceNav.personal') }}</option>
					</select>
				</label>
				<p v-if="enabled || offerPersonal">
					{{ t(offerPersonal || source === 'personal' ? 'voiceNav.personalHelp' : 'voiceNav.localHelp') }}
				</p>
				<p v-else-if="!loading">
					{{ t(supported ? 'voiceNav.noEngine' : 'voiceNav.errors.unsupported') }}
				</p>
				<BaseButton
					v-if="failed || !loading && !local"
					@click="reload()"
				>
					{{ t('voiceNav.retry') }}
				</BaseButton>
				<label v-if="local && source === 'local' && supported">
					<input
						v-model="autoStart"
						type="checkbox"
						data-navigation-auto
					>
					<span>{{ t('voiceNav.autoStart') }}<small>{{ t('voiceNav.autoStartHelp') }}</small></span>
				</label>
				<label v-if="assistant">
					<input
						v-model="allowAssistant"
						type="checkbox"
						data-navigation-assistant
					>
					<span>{{ t('voiceNav.assistant') }}<small>{{ t('voiceNav.assistantHint') }}</small></span>
				</label>
				<p>{{ t('voiceNav.privacy') }}</p>
			</div>
		</details>
	</div>
</template>

<style lang="scss" scoped>
.nav-body {
	--ink: color-mix(in srgb, var(--primary) 75%, var(--text-primary));

	padding: 0 clamp(1rem, 5vw, 1.5rem) var(--space-3);

	p, h3 {
		margin: 0;
	}

	button, input, select {
		font: inherit;
	}

	[inert] {
		opacity: .52;
	}
}

.nav-intro {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--space-4);
	padding-block: var(--space-4) var(--space-5);
	text-align: center;
}

.nav-sound {
	position: relative;
	flex-shrink: 0;

	&:empty {
		display: none;
	}
}

.nav-timer {
	position: absolute;
	inset-inline-start: calc(100% + 24px);
	inset-block-start: 50%;
	transform: translateY(-50%);
	color: var(--text-secondary);
	font-size: var(--text-xs);
	font-variant-numeric: tabular-nums;
	white-space: nowrap;
}

.nav-speak {
	position: relative;
	display: grid;
	place-items: center;
	block-size: 4.5rem;
	inline-size: 4.5rem;
	border-radius: var(--radius-full);
	color: var(--text-on-accent);
	background: linear-gradient(145deg, #398dff 10%, #1c62eb 58%, #514ae6);
	box-shadow: 0 0 0 .45rem var(--surface-selected), 0 6px 20px hsla(var(--primary-hsl), .24);
	transition:
		transform var(--motion-base) var(--ease-standard),
		box-shadow var(--motion-base);

	svg {
		inline-size: 2rem;
	}

	&:hover {
		transform: scale(1.05);
	}

	&:active {
		transform: scale(.95);
	}

	&[aria-disabled="true"] {
		box-shadow: none;
		background: var(--surface-active);
		color: var(--text-secondary);
	}

	&.is-listening {
		box-shadow:
			0 0 0 calc(.4rem + .45rem * var(--voice-level)) var(--surface-selected-strong),
			0 0 0 calc(.75rem + .9rem * var(--voice-level)) var(--surface-selected);
		transition-duration: 95ms;

		svg {
			inline-size: 1.25rem;
			block-size: 1.25rem;
		}
	}

	&.is-busy::before {
		content: '';
		position: absolute;
		inset: -.45rem;
		border: 3px solid transparent;
		border-block-start-color: var(--primary);
		border-inline-end-color: var(--primary);
		border-radius: inherit;
		animation: orbit 1s linear infinite;
	}
}

@keyframes orbit {
	to {
		transform: rotate(360deg);
	}
}

.nav-prompt {
	display: grid;
	gap: var(--space-1);
	overflow-wrap: anywhere;

	h3 {
		font-size: var(--text-xl);
		font-weight: 650;
		line-height: var(--leading-tight);
	}

	p {
		font-size: var(--text-md);
		line-height: 1.5;
		color: var(--text-secondary);

		@media (width <= 460px) {
			min-block-size: 3em;
		}
	}
}

.nav-intro.is-compact {
	flex-direction: row;
	text-align: start;
	padding-block: var(--space-3) var(--space-4);
	padding-inline: var(--space-1);

	.nav-speak {
		inline-size: 2.75rem;
		block-size: 2.75rem;

		svg {
			inline-size: 1.375rem;
		}
	}

	.nav-timer {
		display: none;
	}

	h3 {
		font-size: var(--text-lg);
	}

	p {
		font-size: var(--text-sm);
	}
}

.nav-search {
	display: flex;
	align-items: center;
	gap: var(--space-1);
	padding: .375rem;
	background: var(--surface-sunken);
	border: 1px solid var(--border-default);
	border-radius: 1rem;

	&:focus-within {
		border-color: var(--primary);
		box-shadow: 0 0 0 3px var(--surface-selected);
	}

	input {
		border: 0;
		background: transparent;
		color: var(--text-primary);
		font-size: 1rem;
		flex: 1;
		inline-size: 0;
		min-inline-size: 0;
		block-size: 2.5rem;
		padding-inline-start: var(--space-2);

		&::placeholder {
			color: var(--text-secondary);
		}

		&:focus-visible {
			outline: none;
			box-shadow: none;
		}
	}

	button {
		display: grid;
		place-items: center;
		min-inline-size: 2.25rem;
		block-size: 2.5rem;
		border-radius: .75rem;
		background: transparent;
		border: 0;
		color: var(--text-secondary);
		cursor: pointer;

		&:hover {
			background: var(--surface-hover);
		}
	}

	.nav-go {
		inline-size: 2.5rem;
		background: var(--primary);
		color: var(--text-on-accent);

		&[aria-disabled="true"] {
			cursor: default;
			background: var(--surface-active);
			color: var(--text-secondary);
		}
	}

	.nav-abort {
		color: var(--ink);
		font-size: var(--text-md);
	}
}

.nav-problem, .nav-prefs-body {
	padding: var(--space-3);
	border-radius: var(--radius-lg);
	font-size: var(--text-md);
	line-height: 1.5;
}

.nav-problem {
	background: var(--surface-selected);
	margin-block-start: var(--space-3);
}

.nav-examples {
	margin-block-start: var(--space-2);

	p {
		display: flex;
		align-items: center;
		justify-content: space-between;
		color: var(--text-secondary);
		font-size: var(--text-sm);
	}

	.nav-swap {
		color: var(--ink);
		padding-inline: var(--space-2);
		min-block-size: 2.5rem;
		border-radius: var(--radius-md);

		&:hover {
			background: var(--surface-selected);
		}
	}

	div {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: var(--space-2);
	}

	div button {
		display: flex;
		gap: var(--space-2);
		align-items: center;
		padding: var(--space-2) var(--space-3);
		min-block-size: 2.875rem;
		border-radius: var(--radius-lg);
		font-size: var(--text-md);
		border: 1px solid var(--border-subtle);
		transition:
			background-color var(--motion-fast),
			border-color var(--motion-fast);

		svg {
			color: var(--ink);
			inline-size: 1rem;
			flex: none;
		}

		span {
			overflow-wrap: anywhere;
			line-height: 1.35;
			text-align: start;
			text-wrap: balance;
		}

		&:hover {
			background: var(--surface-selected);
			border-color: var(--surface-selected-strong);
		}
	}
}

.nav-options {
	margin-block-start: var(--space-3);
	max-block-size: min(17rem, 36dvh);
	overflow: auto;
	overscroll-behavior: contain;
	border: 1px solid var(--border-subtle);
	border-radius: var(--radius-lg);
}

.nav-choice {
	display: flex;
	inline-size: 100%;
	min-block-size: 3.25rem;
	padding: var(--space-3);
	gap: var(--space-3);
	align-items: center;
	text-align: start;
	transition: background-color var(--motion-fast);

	& + & {
		border-block-start: 1px solid var(--border-subtle);
	}

	&:hover, &:focus-visible {
		background: var(--surface-selected);
	}

	svg {
		margin-inline-start: auto;
		color: var(--text-secondary);
		font-size: var(--text-xs);
	}
}

.nav-index {
	display: grid;
	place-items: center;
	inline-size: 1.6rem;
	block-size: 1.6rem;
	font-size: var(--text-sm);
	border-radius: var(--radius-md);
	flex: none;
	background: var(--surface-selected);
	color: var(--ink);
}

.nav-target {
	display: grid;
	gap: var(--space-1);
	overflow-wrap: anywhere;
	font-size: var(--text-base);

	small {
		color: var(--text-secondary);
	}
}

.nav-again, .nav-consult button, .nav-prefs button {
	display: inline-flex;
	gap: var(--space-2);
	align-items: center;
	justify-content: center;
	font-size: var(--text-md);
	color: var(--ink);
	min-block-size: 2.5rem;
}

.nav-consult {
	display: grid;
	text-align: center;
	font-size: var(--text-md);
	color: var(--text-secondary);
}

.nav-prefs {
	color: var(--text-secondary);
	font-size: var(--text-sm);
	border-block-start: 1px solid var(--border-subtle);
	margin-block-start: var(--space-4);

	summary {
		display: flex;
		gap: var(--space-2);
		align-items: center;
		justify-content: flex-start;
		list-style: none;
		min-block-size: 2.875rem;
		cursor: pointer;

		&::-webkit-details-marker {
			display: none;
		}

		span {
			flex: 1;
		}

		small {
			color: var(--ink);
			font-size: var(--text-xs);
			text-align: end;
		}
	}

	&[open] summary svg:last-child {
		transform: rotate(180deg);
	}
}

.nav-prefs-body {
	background: var(--surface-sunken);
	display: grid;
	gap: var(--space-3);
	color: var(--text-primary);

	label {
		display: flex;
		gap: var(--space-2);
		cursor: pointer;
		align-items: flex-start;
	}

	.nav-source {
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
	}

	select {
		max-inline-size: 100%;
		min-block-size: 2.5rem;
		border: 1px solid var(--border-default);
		background: var(--surface);
		border-radius: var(--radius-md);
		color: var(--text-primary);
		padding-inline: var(--space-2);
	}

	input {
		flex: none;
		inline-size: 1.125rem;
		block-size: 1.125rem;
		margin-block-start: .125rem;
		accent-color: var(--primary);
	}

	small, p {
		display: block;
		font-size: var(--text-sm);
		color: var(--text-secondary);
	}
}

@media (width <= 380px) {
	.nav-examples div button {
		padding-inline: var(--space-2);
		font-size: var(--text-sm);
	}
}

@media (prefers-reduced-motion: reduce) {
	.nav-speak.is-listening {
		transition: none;
	}

	.nav-speak.is-busy::before {
		animation: none;
	}
}
</style>
