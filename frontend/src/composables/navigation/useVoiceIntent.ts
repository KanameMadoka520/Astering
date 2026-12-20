import {computed, onScopeDispose, ref, shallowRef, watch} from 'vue'
import {useRoute} from 'vue-router'
import {interpretCommand, type NavigationResult} from '@/client/queries/navigation'
import {isEmptyTranscript} from '@/helpers/navigation/utterance'
import {parseCommand, type Command, type Destination} from '@/helpers/navigation/parse'
import {recallTarget, voiceLocation, type VoiceLocation} from '@/helpers/navigation/recall'
import type {useCommandInput} from './useCommandInput'
import type {useNavigationPage} from './page'

type HistoryItem = VoiceLocation & {text: string}
type Preview = {
	input: string
	controller: AbortController
	response: Promise<NavigationResult | undefined>
}

// Exact commands, navigation within an open page and confirmation never
// need a model. Prefer the selected profile when the request is conversational.
export function conversational(input: string, command: Command) {
	if (command.kind !== 'match' && command.kind !== 'open') return false
	return /刚才|上次|我记得|好像|上面那个|(?:那|这)(?:个|一篇|篇|里面|份|一份|件事)|还是那个|刚刚|帮我找|有没有|可能是|相关的|我之前|上一个项目|之前说|关于|名字里|讲的是|\b(?:that|those|previously|mentioned|related|earlier|again|about|we discussed|same project|where did|take me back to)\b/iu.test(input)
}

function normalized(input: string) {
	return input.trim().replace(/[。！？!?.,，]+$/u, '')
}

export function useVoiceIntent(
	speech: ReturnType<typeof useCommandInput>,
	page: ReturnType<typeof useNavigationPage>,
	today: () => string,
	canPreview: () => boolean,
) {
	const route = useRoute()
	const history = shallowRef<HistoryItem[]>([])
	const previous = computed(() => history.value.map(turn => turn.text))
	const anticipating = ref(false)
	let preview: Preview | undefined
	let attempted = false

	function remember(text: string, page?: Destination) {
		if (!page || !text) return
		const item = {
			...voiceLocation(page, route.params),
			text: speech.allowAssistant.value ? text : '',
		}
		history.value = [...history.value.slice(-3), item]
	}

	function recall(page: Destination, position?: number) {
		return recallTarget(history.value, page, position)
	}

	function clearPreview() {
		preview?.controller.abort()
		preview = undefined
		anticipating.value = false
	}

	function clearHistory() {
		clearPreview()
		history.value = []
	}

	async function request(input: string, signal: AbortSignal) {
		const binding = await speech.getBinding()
		signal.throwIfAborted()
		if (!binding) return
		// Project, task and note IDs stay in this panel. Always construct
		// the outbound fields explicitly, even when a destination repeats.
		const recent = speech.allowAssistant.value ? history.value.map(({text, page}) => ({text, page})) : []
		return interpretCommand('assistant', input, signal, {
			...binding,
			...(recent.length ? {recent} : {}),
		})
	}

	// Start at most one speculative classification per automatic utterance,
	// after a pause. No lookup, route change or other effect until ASR commits
	// exactly the same words. Cancel when words change or the owner goes away.
	watch([speech.partial, speech.silence, speech.stage], ([words, silence, stage]) => {
		if (stage === 'requesting') {
			attempted = false
			clearPreview()
		}
		if (stage !== 'listening' || !words) return
		const input = normalized(words)
		if (preview && preview.input !== input) clearPreview()
		if (attempted || silence < 0.3 || !speech.spoken.value || !speech.threshold.value ||
			!speech.allowAssistant.value || !speech.assistant.value || !speech.hasOptions.value ||
			speech.staleProfile.value || !canPreview() || input.length < 5 || isEmptyTranscript(input)) return
		const command = parseCommand(input, today(), page.value?.kind)
		if (!conversational(input, command) && !(command.kind === 'match' && input.length >= 12)) return
		attempted = true
		const controller = new AbortController()
		anticipating.value = true
		preview = {
			controller,
			input,
			response: request(input, controller.signal).catch(() => undefined).finally(() => {
				if (preview?.controller === controller) anticipating.value = false
			}),
		}
	}, {flush: 'sync'})

	async function classify(input: string, signal: AbortSignal) {
		const existing = preview
		if (!existing || existing.input !== normalized(input)) {
			clearPreview()
			return request(input, signal)
		}
		const abort = () => existing.controller.abort()
		signal.addEventListener('abort', abort, {once: true})
		try {
			const result = await existing.response
			signal.throwIfAborted()
			if (result) return result
			// A failing preview must not automatically bill the user twice.
			throw new Error('Voice interpretation unavailable')
		} finally {
			signal.removeEventListener('abort', abort)
			if (preview === existing) clearPreview()
		}
	}

	watch([speech.profileID, speech.profileConnection, speech.allowAssistant], clearHistory, {flush: 'sync'})
	watch(speech.speechError, value => { if (value) clearPreview() }, {flush: 'sync'})
	onScopeDispose(clearHistory)
	return {
		anticipating,
		previous,
		remember,
		recall,
		clearHistory,
		clearPreview,
		classify,
	}
}
