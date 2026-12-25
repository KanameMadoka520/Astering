import {inject, provide, shallowRef, watch, type InjectionKey} from 'vue'
import {captureClientRequestContext, isClientRequestContextCurrent} from '@/client/requestContext'
import {CommandTrace, outcome, type TraceResult, type VoiceTrace} from '@/helpers/navigation/trace'
import type {useCommandInput} from './useCommandInput'

function createBuffer() {
	const rows = shallowRef<VoiceTrace[]>([])
	return {
		rows,
		clear() { rows.value = [] },
		add(row: VoiceTrace) { rows.value = [row, ...rows.value.slice(0, 11)] },
	}
}

const tracesKey: InjectionKey<ReturnType<typeof createBuffer>> = Symbol('voiceTraces')

// Owned by the current authenticated layout. Survives closing the command
// bar, never a reload, logout, site switch, or a change of identity.
export function provideVoiceTraces() {
	const buffer = createBuffer()
	provide(tracesKey, buffer)
	return buffer.clear
}

export function useVoiceTraces(speech: ReturnType<typeof useCommandInput>) {
	const owner = captureClientRequestContext()
	const buffer = inject(tracesKey, createBuffer, true)
	let item: CommandTrace | undefined

	function finish(result: TraceResult, choices?: number) {
		if (item && isClientRequestContextCurrent(owner)) buffer.add(item.finish(result, performance.now(), choices))
		item = undefined
	}

	function submit(selection = false) {
		item ??= new CommandTrace('typed', speech.mode.value)
		if (selection) item.via('selection')
		item.submit(performance.now())
	}

	watch(speech.stage, value => {
		if (value === 'requesting') {
			item = new CommandTrace(speech.source.value === 'personal' ? 'personal' : speech.siteEngine.value, speech.mode.value)
		}
		if (value === 'transcribing') item?.commit(performance.now(), speech.silence.value)
	}, {immediate: true, flush: 'sync'})
	watch(speech.spoken, spoken => { if (spoken) item?.speaking(performance.now()) }, {flush: 'sync'})
	watch(() => Boolean(speech.partial.value), active => { if (active) item?.caption(performance.now()) }, {flush: 'sync'})
	watch(speech.speechError, problem => {
		if (problem) finish(outcome(problem))
	}, {flush: 'sync'})

	return {
		buffer,
		submit,
		finish,
		get current() { return item },
	}
}
