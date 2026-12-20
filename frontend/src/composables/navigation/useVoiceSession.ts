import {computed, onScopeDispose, ref, shallowRef, watch} from 'vue'
import {useI18n} from 'vue-i18n'
import {readAloud, readingOwner, stopReading} from '@/composables/voice/readAloud'
import {arrival, condensed, narration, panelOpen} from './launcher'
import type {useCommandInput} from './useCommandInput'

type Receipt = {raw: string, message: string, canReturn: boolean, muted?: boolean}

export function useVoiceSession(speech: ReturnType<typeof useCommandInput>, valid: () => boolean) {
	const {locale} = useI18n({useScope: 'global'})
	const last = shallowRef<Receipt>()
	const continuous = computed(() => speech.mode.value === 'continuous')
	const running = ref(false)
	const reading = computed(() => readingOwner.value === narration)
	let generation = 0

	function pause() {
		generation++
		running.value = false
		if (panelOpen.value) stopReading(narration)
	}

	function expand() {
		pause()
		condensed.value = false
	}

	// Execute only one turn at a time. Stop capturing before any playback,
	// then re-arm once for the next turn if the same session is still active.
	async function success(receipt: Receipt) {
		const token = ++generation
		if (continuous.value) {
			last.value = receipt
			condensed.value = true
		} else {
			panelOpen.value = false
			arrival.value = receipt
		}
		if (speech.announce.value) {
			const playback = await readAloud(receipt.message, narration, locale.value)
			if (playback === 'stopped' && token === generation) {
				// Losing audio focus (for example to a phone call) must not
				// turn a stopped announcement into an open microphone.
				pause()
				return
			}
			if (playback === 'unavailable') {
				const shown = continuous.value ? last : arrival
				if (shown.value === receipt) shown.value = {...receipt, muted: true}
			}
			if (playback === 'done' && running.value && token === generation) {
				// Don't let the tail of the loudspeaker become the next command.
				await new Promise(resolve => setTimeout(resolve, 220))
			}
		}
		if (token === generation && running.value && continuous.value && valid()) speech.start()
	}

	watch(speech.stage, value => {
		if (value !== 'requesting') return
		running.value = continuous.value
		speech.showSettings.value = false
		condensed.value = true
	}, {immediate: true, flush: 'sync'})
	watch(speech.speechError, value => {
		if (!value) return
		if (continuous.value && value === 'silent' && last.value) pause()
		else expand()
	}, {flush: 'sync'})
	watch(speech.announce, value => { if (!value) stopReading(narration) })
	onScopeDispose(pause)

	return {
		last,
		continuous,
		running,
		reading,
		pause,
		expand,
		success,
	}
}
