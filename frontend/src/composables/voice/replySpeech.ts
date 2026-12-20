import {computed, inject, onScopeDispose, provide, ref, watch, type InjectionKey, type Ref} from 'vue'
import {useI18n} from 'vue-i18n'
import type {ChatTurn} from '@/client/generated'
import {finalAnswer} from '@/helpers/aronaTimeline'
import {readAloud, readingOwner, stopReading} from './readAloud'
import {useVoicePreferences} from './preferences'

const speechKey: InjectionKey<{
	current: Readonly<Ref<string>>
	play: (turn: ChatTurn) => void
}> = Symbol('replySpeech')

export function useReplySpeech(turn: () => ChatTurn) {
	const service = inject(speechKey, null)
	return {
		canRead: computed(() => Boolean(service && turn().id && turn().status === 'completed')),
		reading: computed(() => Boolean(service && turn().id && service.current.value === turn().id)),
		read: () => service?.play(turn()),
	}
}

export function provideReplySpeech(
	chat: Readonly<Ref<string>>,
	presenting: Readonly<Ref<boolean>>,
	latest: () => ChatTurn | undefined,
	unavailable: () => void,
) {
	const {locale} = useI18n({useScope: 'global'})
	const {readReplies} = useVoicePreferences()
	const owner = Symbol('reply')
	const id = ref('')
	const current = computed(() => readingOwner.value === owner ? id.value : '')
	const stop = () => stopReading(owner)
	let generation = 0

	async function play(turn: ChatTurn) {
		if (!turn.id || turn.status !== 'completed' || !presenting.value || !chat.value) return
		if (current.value === turn.id) return stop()
		const text = finalAnswer(turn.result, false)
		if (!text) return
		const ticket = ++generation
		id.value = turn.id
		const outcome = await readAloud(text, owner, locale.value)
		if (ticket === generation && outcome === 'unavailable' && presenting.value) unavailable()
	}
	provide(speechKey, {play, current})
	// A transition we actually witnessed, not a loaded conversation, a
	// compacted summary, a tool message, or an answer that arrived while away.
	let waiting = ''
	function reset() {
		generation++
		waiting = ''
		stop()
	}
	watch([chat, presenting, readReplies], reset, {flush: 'sync'})
	watch([
		() => latest()?.request_id || latest()?.id,
		() => latest()?.status,
	], ([key, status]) => {
		if (!presenting.value || !chat.value || !key) return
		if (status === 'running') {
			stop()
			if (readReplies.value) waiting = key
			return
		}
		if (status !== 'completed' || !readReplies.value || waiting !== key) return
		waiting = ''
		const turn = latest()
		if (turn) void play(turn)
	})
	onScopeDispose(reset)
	return {readReplies, playing: current, stop}
}
