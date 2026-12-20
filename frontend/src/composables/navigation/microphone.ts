import {computed, ref, watch, type Ref} from 'vue'

const busy = ref(0)
export const microphoneInUse = computed(() => busy.value > 0)
export const voiceControlActive = ref(false)

export function markSpeechSession(active: Readonly<Ref<boolean>>) {
	watch(active, (recording, _, cleanup) => {
		if (!recording) return
		busy.value++
		cleanup(() => { busy.value-- })
	}, {
		immediate: true,
		flush: 'sync',
	})
}
