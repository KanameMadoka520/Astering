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
import VoiceWave from '@/components/voice/VoiceWave.vue'
import NavigationMark from './NavigationMark.vue'
import ControlSettings from './ControlSettings.vue'
import VoiceDiagnostics from './VoiceDiagnostics.vue'

const props = defineProps<{previous?: string}>()
const {t} = useI18n({useScope: 'global'})
const {
	page,
	aliases,
	traceBuffer,
	speech,
	session,
	condensed,
	anticipating,
	tentativePage,
	phase,
	problem,
	draftAvailable,
	draftLink,
	openDraft,
	choices,
	selection,
	reviewing,
	text,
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
	mode,
	partial,
	connecting,
	personalModel,
	showSettings,
	supported,
	speechError,
} = speech
const {last, reading, running} = session
const modes = ['single', 'continuous', 'manual'] as const

const mobile = useIsMobile()
const {viewport} = useVisualViewport()
const compact = computed(() => selection.value?.prompt || issue.value || (!enabled.value && !loading.value) ||
	viewport.value.height <= 520)
const input = ref<HTMLInputElement | HTMLTextAreaElement>()
const list = ref<HTMLElement>()
const composing = ref(false)
const step = computed(() => stage.value || phase.value)
const listening = computed(() => stage.value === 'listening')
const status = computed(() => {
	if (reviewing.value) return t('voiceNav.reviewNow')
	if (reading.value) return t('voiceNav.reading')
	if (anticipating.value) return t('voiceNav.understandingNow')
	if (tentativePage.value) return t('voiceNav.maybePage', {page: t('voiceNav.pages.' + tentativePage.value)})
	if (listening.value && connecting.value) return t('voiceNav.connecting')
	if (listening.value && running.value && !speech.spoken.value) return t('voiceNav.standby')
	if (step.value) return t('voiceNav.step.' + step.value)
	if (condensed.value && last.value) return t('voiceNav.paused')
	return prompt.value ? t('voiceNav.prompt.' + prompt.value) : t('voiceNav.ask')
})
const offerPersonal = computed(() => supported && !loading.value && !local.value && personal.value && source.value === 'local')
const serviceHint = computed(() => {
	const model = personalModel.value
	if (!model && speech.hasOptions.value) return t('voiceNav.chooseSpeech')
	const owner = model?.shared_by ? ' · ' + t('aiSharing.by', {username: model.shared_by}) : ''
	return t('voiceNav.personalSummary') + (model ? ' · ' + model.model : '') + owner
})
const issue = computed(() => problem.value ?? (condensed.value && speechError.value === 'silent'
	? undefined : speechError.value))
const prompt = computed(() => selection.value?.prompt)
const captionsHidden = ref(false)
const canFold = computed(() => condensed.value && !reviewing.value && !choices.value.length && !issue.value && Boolean(step.value || running.value))
const foldTitle = computed(() => t(captionsHidden.value ? 'voiceNav.expandCaption' : 'voiceNav.collapseCaption'))
// The dock can shrink to just the live indicator, stop and pause controls.
// Never keep choices, errors or text that needs approval inside a closed row.
watch(canFold, allowed => {
	if (!allowed) captionsHidden.value = false
})
watch([partial, captionsHidden], ([value, hidden]) => {
	const el = input.value
	if (!el || !value || hidden || el === document.activeElement) return
	// Programmatic input updates normally keep the first words in view.
	el.scrollLeft = el.scrollWidth
}, {flush: 'post'})
const micTitle = computed(() => listening.value ? t('voiceNav.stop')
	: step.value ? t('voiceNav.abort') : t('voiceNav.listen'))
const note = computed(() => {
	if (listening.value && choices.value.length === 1) return t('voiceNav.listenConfirm')
	if (listening.value && choices.value.length > 1) return t('voiceNav.listenChoice')
	if (listening.value && running.value && !speech.spoken.value) return t('voiceNav.standbyHelp')
	if (listening.value) return t(mode.value === 'manual' ? 'voiceNav.manualHint' : 'voiceNav.listenHint')
	if (step.value) return micTitle.value
	if (!supported) return t('voiceNav.errors.unsupported')
	if (loading.value && !enabled.value) return t('voiceNav.loadingEngines')
	if (failed.value) return t('voiceNav.checkFailed')
	if (offerPersonal.value) return serviceHint.value
	if (!enabled.value) return t('voiceNav.hintText')
	if (source.value === 'personal') return serviceHint.value
	return t('voiceNav.hints.' + mode.value)
})
const promptHint = computed(() => {
	if (reviewing.value) return t('voiceNav.reviewHint')
	if (selection.value?.narrowDocument && !choices.value.length && !issue.value) {
		return t(selection.value.narrowDocument.projectId ? 'voiceNav.narrowInProject' : 'voiceNav.narrowDocument')
	}
	if (issue.value || (condensed.value && !choices.value.length)) return ''
	if (!step.value && choices.value.length && enabled.value) {
		return t(choices.value.length === 1 ? 'voiceNav.narrowOne' : 'voiceNav.narrow')
	}
	return note.value
})
const suggestAssistant = computed(() => assistant.value && text.value.trim() && !step.value && issue.value !== 'clarify' && issue.value !== 'pick' &&
	!selection.value?.narrowDocument?.projectId && !selection.value?.narrowDocument?.lookup &&
	!selection.value?.narrowDocument?.focus && !selection.value?.narrowProject?.focus && selection.value?.narrowProject?.page !== 'task' &&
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
	page.value?.kind === 'notes' && page.value.note() ? [
		{icon: 'eye', label: t('voiceNav.examplePreview')},
		{icon: 'arrow-down', label: t('voiceNav.exampleScroll')},
		{icon: 'microphone', label: t('voiceNav.exampleTranscript')},
		{icon: 'chevron-right', label: t('voiceNav.exampleNextNote')},
	] as const : [
		{icon: 'calendar', label: t(page.value?.kind === 'calendar' ? 'voiceNav.exampleTurn' : 'voiceNav.exampleCalendar')},
		{icon: 'table', label: page.value?.kind === 'board' ? t('voiceNav.exampleColumn') : projectExample.value},
		{icon: 'compass', label: t(page.value?.kind === 'table' ? 'voiceNav.pan.right' : 'voiceNav.exampleCompass')},
		{icon: 'book-open', label: t(page.value?.kind === 'notes' ? 'voiceNav.exampleFirstNote' : 'voiceNav.exampleNotes')},
	] as const,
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
	[
		{icon: 'book-open', label: t('voiceNav.exampleYesterday')},
		{icon: 'microphone', label: t('voiceNav.exampleRecordings')},
		{icon: 'star', label: t('voiceNav.examplePinned')},
		{icon: 'table', label: t('voiceNav.exampleSharing')},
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

function confirmReview(event: KeyboardEvent) {
	if (event.isComposing || composing.value) return
	event.preventDefault()
	submitText()
}

async function startOver() {
	clear()
	await nextTick()
	input.value?.focus({preventScroll: true})
}

function onRecord() {
	showSettings.value = false
	record()
}

function startPersonal() {
	if (step.value || !offerPersonal.value) return
	source.value = 'personal'
	if (!enabled.value) {
		showSettings.value = true
		return
	}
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
	if (!result || condensed.value) return
	await nextTick()
	list.value?.scrollIntoView({block: 'nearest'})
})
onMounted(() => {
	if (!mobile.value && !autoStart.value && !showSettings.value) input.value?.focus({preventScroll: true})
})
</script>

<template>
	<div
		class="nav-body"
		:class="{'in-session': condensed}"
	>
		<div
			class="nav-intro"
			:class="{'is-compact': compact || condensed}"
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
					@click="onRecord"
				>
					<NavigationMark v-if="!step" />
					<Icon
						v-else
						:icon="listening ? 'stop' : 'times'"
					/>
				</BaseButton>
				<span
					v-if="listening && !condensed"
					aria-hidden="true"
					class="nav-timer"
				>{{ t('voiceNav.timer', {seconds: Math.floor(elapsed)}) }}</span>
			</div>
			<div
				class="nav-prompt"
				role="status"
			>
				<BaseButton
					v-if="condensed"
					class="nav-status"
					data-navigation-captions
					:aria-expanded="canFold ? !captionsHidden : undefined"
					:aria-label="canFold ? status + ' · ' + foldTitle : status"
					:title="canFold ? foldTitle : undefined"
					:disabled="!canFold"
					@click="captionsHidden = !captionsHidden"
				>
					<VoiceWave
						v-if="listening"
						:level="() => level"
						:active="listening"
					/>
					<strong :class="{'nav-tentative': tentativePage && !anticipating}">{{ status }}</strong>
					<time
						v-if="listening"
						aria-hidden="true"
						:title="t('voiceNav.timer', {seconds: Math.floor(elapsed)})"
					>{{ t('voiceNav.elapsed', {seconds: Math.floor(elapsed)}) }}</time>
					<Icon
						v-if="canFold"
						class="nav-fold"
						icon="chevron-down"
					/>
				</BaseButton>
				<h3 v-else>
					{{ status }}
				</h3>
				<p
					v-if="!condensed && promptHint"
					data-navigation-hint
				>
					{{ promptHint }}
				</p>
			</div>
			<BaseButton
				v-if="condensed"
				class="nav-expand"
				data-navigation-expand
				:aria-label="t(running ? 'voiceNav.pauseSession' : 'voiceNav.expand')"
				:title="t(running ? 'voiceNav.pauseSession' : 'voiceNav.expand')"
				@click="cancel"
			>
				<Icon :icon="running ? 'pause' : 'sliders'" />
			</BaseButton>
		</div>
		<div
			v-if="last && !captionsHidden"
			class="nav-receipt"
			role="status"
			data-navigation-receipt
		>
			<span>{{ last.raw }}</span>
			<strong>{{ last.message }}</strong>
			<small v-if="last.muted">{{ t('voiceNav.unavailable') }}</small>
		</div>
		<div
			v-if="!condensed && !prompt"
			class="nav-modes"
			role="group"
			:aria-label="t('voiceNav.gesture')"
		>
			<button
				v-for="item in modes"
				:key="item"
				type="button"
				:data-navigation-mode="item"
				:aria-pressed="item === mode"
				:aria-label="t('voiceNav.modes.' + item)"
				:title="t('voiceNav.hints.' + item)"
				@click="mode = item"
			>
				{{ t('voiceNav.modes.' + item) }}
			</button>
		</div>
		<BaseButton
			v-if="offerPersonal && !step"
			class="nav-again"
			data-navigation-personal
			@click="startPersonal"
		>
			{{ t(speech.hasOptions.value && !personalModel ? 'voiceNav.chooseSpeech' : 'voiceNav.startPersonal') }}
		</BaseButton>
		<p
			v-if="condensed && promptHint"
			class="nav-action-hint"
			data-navigation-hint
			role="status"
		>
			{{ promptHint }}
		</p>
		<form
			v-show="!captionsHidden"
			class="nav-search"
			@submit.prevent="submitText"
			@keydown.down="focusChoice"
			@keydown.up="focusChoice"
		>
			<span
				v-if="partial"
				class="nav-live"
				data-navigation-interim
			>{{ t('voiceNav.interim') }}</span>
			<textarea
				v-if="reviewing"
				ref="input"
				v-model="text"
				data-navigation-input
				rows="2"
				maxlength="240"
				enterkeyhint="go"
				autocomplete="off"
				:aria-label="t('voiceNav.reviewNow')"
				@keydown.enter="confirmReview"
				@compositionstart="composing = true"
				@compositionend="composing = false"
			/>
			<input
				v-else
				ref="input"
				data-navigation-input
				type="text"
				autocomplete="off"
				spellcheck="false"
				maxlength="240"
				enterkeyhint="go"
				:placeholder="listening ? note : t(condensed ? 'voiceNav.nextInput' : 'voiceNav.placeholder')"
				:aria-label="t(condensed ? 'voiceNav.nextInput' : 'voiceNav.placeholder')"
				:value="partial || text"
				:data-live-transcript="Boolean(partial)"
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
			{{ t(draftAvailable ? 'voiceNav.needsChat' : 'voiceNav.errors.' + issue) }}
		</div>
		<div
			v-if="draftAvailable"
			class="nav-consult nav-drafts"
		>
			<BaseButton
				v-if="draftLink"
				data-navigation-draft-link
				@click="openDraft(true)"
			>
				<Icon icon="link" />
				<span>{{ t('voiceNav.takeDraftLink', {source: draftLink.label}) }}</span>
			</BaseButton>
			<BaseButton
				data-navigation-draft
				@click="openDraft()"
			>
				<Icon icon="pen" />
				<span>{{ t(draftLink ? 'voiceNav.takeDraftText' : 'voiceNav.takeDraft') }}</span>
			</BaseButton>
			<small>{{ t('voiceNav.draftHint') }}</small>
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
			v-if="!prompt && !condensed && !showSettings && !draftAvailable"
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
			v-else-if="prompt && !condensed"
			class="nav-again"
			:aria-disabled="Boolean(step)"
			@click="startOver"
		>
			{{ t('voiceNav.tryAnother') }}
		</BaseButton>
		<ControlSettings
			v-if="!condensed"
			:speech="speech"
			:aliases="aliases"
			:issue="issue"
		>
			<VoiceDiagnostics :buffer="traceBuffer" />
		</ControlSettings>
	</div>
</template>

<style lang="scss" scoped>
.nav-body {
	--ink: color-mix(in srgb, var(--primary) 75%, var(--text-primary));

	padding: 0 clamp(1rem, 5vw, 1.5rem) var(--space-3);

	p, h3 {
		margin: 0;
	}

	button, input, select, textarea {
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
	padding-block: .625rem .875rem;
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
	background:
		radial-gradient(ellipse at 18% 0, #8ee8fa, transparent 56%),
		radial-gradient(ellipse at 94% 93%, #ab83fd, transparent 64%),
		linear-gradient(145deg, #258bf8 20%, #2451e8 70%);
	box-shadow:
		0 0 0 .36rem color-mix(in srgb, var(--surface) 36%, transparent),
		0 0 0 .42rem #81acff4a,
		0 6px 20px #337bfc3d,
		inset 0 2px 6px #ffffff57;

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
		box-shadow: 0 3px 12px #1566e840;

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
		font-size: var(--text-sm);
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

.nav-modes {
	display: flex;
	padding: .2rem;
	margin-block-end: .75rem;
	background: color-mix(in srgb, var(--surface-sunken) 71%, transparent);
	border-radius: var(--radius-full);

	button {
		flex: 1;
		font-weight: 570;
		border: 0;
		border-radius: inherit;
		font-size: var(--text-sm);
		color: var(--text-secondary);
		min-block-size: 2.35rem;
		background: transparent;
		cursor: pointer;
		transition: color var(--motion-fast), background-color var(--motion-fast);
	}

	button[aria-pressed="true"] {
		box-shadow: var(--shadow-sm);
		background: var(--surface-raised);
		color: var(--ink);
	}
}

.nav-status {
	display: flex;
	align-items: center;
	gap: .375rem;
	min-block-size: 2.5rem;
	inline-size: 100%;
	border-radius: var(--radius-control);
	text-align: start;
	font-size: var(--text-sm);
	font-weight: 580;
	line-height: 1.35;
	color: var(--ink);

	.nav-tentative {
		min-inline-size: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.nav-fold {
		flex: none;
		inline-size: .75rem;
		color: var(--text-tertiary);

		@media (prefers-reduced-motion: no-preference) {
			transition: transform var(--motion-fast) var(--ease-standard);
		}
	}

	&[aria-expanded="true"] .nav-fold {
		transform: rotate(180deg);
	}

	&:enabled:hover {
		background: var(--surface-hover);
	}

	time {
		color: var(--text-secondary);
		font-size: var(--text-xs);
		font-variant-numeric: tabular-nums;
		font-weight: 450;
		white-space: nowrap;
	}
}

.nav-receipt {
	display: flex;
	align-items: baseline;
	flex-wrap: wrap;
	gap: .25rem .675rem;
	font-size: var(--text-xs);
	overflow-wrap: anywhere;
	padding: 0 .5rem .5rem;
	color: var(--text-secondary);

	strong {
		color: var(--ink);
	}

	span, strong {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
}

.in-session {
	padding: .4rem .5rem .5rem;

	.nav-intro {
		flex-direction: row;
		gap: .75rem;
		padding: 0 2.625rem .28rem 0;
		min-block-size: 2.625rem;
		text-align: start;
	}

	.nav-prompt {
		flex: 1;
		min-inline-size: 0;
	}

	.nav-speak {
		box-shadow: none;
	}

	.nav-expand {
		border-radius: 50%;
		display: grid;
		place-items: center;
		inline-size: 2.625rem;
		block-size: 2.625rem;
		flex: none;
		color: var(--text-secondary);

		&:hover {
			background: var(--surface-hover);
		}
	}

	.nav-search {
		border: 0;
		border-radius: 1.125rem;
		padding: .125rem .375rem;
		background: color-mix(in srgb, var(--surface) 77%, transparent);

		input, button {
			min-inline-size: 0;
			block-size: 2.25rem;
			padding-inline: .5rem;
		}
	}

	@media (width < 400px) {
		.nav-intro, .nav-status {
			gap: .375rem;
		}

		.voice-wave {
			font-size: min(.73rem, 3vw);
		}

		// Avoid breaking a word between the waveform and the timer.
		// Keep the full label above the meter, within the same tap target.
		.nav-status:has(.voice-wave) {
			display: grid;
			grid-template-columns: max-content minmax(0, 1fr) max-content;
			row-gap: 0;
			min-inline-size: 0;

			strong {
				grid-area: 1 / 1 / 2 / 3;
				font-size: var(--text-sm);
				line-height: 1.25;
			}

			.voice-wave {
				grid-area: 2 / 1;
				block-size: 1rem;
			}

			time {
				grid-area: 2 / 2;
			}

			.nav-fold {
				grid-area: 1 / 3 / 3;
			}
		}
	}
}

.nav-action-hint {
	padding: .125rem .5rem .375rem;
	color: var(--text-secondary);
	font-size: var(--text-sm);
	line-height: 1.4;
}

.nav-live {
	flex: none;
	padding: .125rem .45rem;
	border-radius: 1rem;
	background: var(--surface-selected);
	color: var(--ink);
	font-size: .75rem;
	font-weight: 600;
	line-height: 1.5;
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

	input, textarea {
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

	textarea {
		field-sizing: content;
		resize: none;
		line-height: 1.4;
		block-size: auto;
		min-block-size: 2rem;
		max-block-size: clamp(3.5rem, 26dvh, 8rem);
		padding-block: .35rem;
		overflow-wrap: anywhere;
		overscroll-behavior: contain;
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

.nav-problem {
	padding: var(--space-3);
	border-radius: var(--radius-lg);
	font-size: var(--text-md);
	line-height: 1.5;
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

.nav-again, .nav-consult button {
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

.nav-drafts {
	grid-template-columns: minmax(0, 1fr);
	gap: var(--space-2);
	margin-block-start: var(--space-3);
	text-align: start;

	button {
		display: grid;
		grid-template-columns: 1.125rem minmax(0, 1fr);
		text-align: start;
		min-block-size: max(46px, 2.875rem);
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--border-subtle);
		border-radius: var(--radius-lg);
		line-height: 1.4;
		overflow-wrap: anywhere;
		transition: background-color var(--motion-fast);

		svg {
			justify-self: center;
		}

		&:hover, &:focus-visible {
			background: var(--surface-selected);
		}
	}

	small {
		line-height: 1.5;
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
