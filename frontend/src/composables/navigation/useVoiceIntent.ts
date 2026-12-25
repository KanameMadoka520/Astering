import {computed, onScopeDispose, ref, shallowRef, watch} from 'vue'
import {useRoute} from 'vue-router'
import {interpretCommand, type NavigationResult} from '@/client/queries/navigation'
import {isEmptyTranscript} from '@/helpers/navigation/utterance'
import {phraseShape} from '@/helpers/navigation/turnTiming'
import {correctedCommand, parseCommand, unclearOpening, type Command, type Destination} from '@/helpers/navigation/parse'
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
	if (command.kind === 'open' && (command.target.current || command.target.inProject ||
		command.target.lookup || command.target.focus)) return false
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
	// Local parsing can follow every caption, including when the assistant
	// is disabled. Preview *only* a public UI label. Never resolve a name,
	// fetch private data or navigate until the final words arrive.
	const tentativePage = computed(() => {
		const words = speech.partial.value
		if (!words || speech.stage.value !== 'listening' || !canPreview() ||
			speech.mode.value === 'manual' || phraseShape(words) === 'unfinished') return undefined
		const command = parseCommand(words, today(), page.value?.kind)
		return command.kind === 'open' && !conversational(words, command) ? command.target.page : undefined
	})
	let preview: Preview | undefined
	let attempted = false
	let settle: ReturnType<typeof setTimeout> | undefined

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
		clearTimeout(settle)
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
			...(page.value ? {surface: page.value.kind} : {}),
			...(recent.length ? {recent} : {}),
		})
	}

	// Classify a stable, meaningful caption while the user is still speaking.
	// A correction aborts the request. This is read-only speculation: route
	// lookup and navigation still require a matching, final ASR result.
	function predict() {
		const input = normalized(correctedCommand(speech.partial.value))
		if (attempted || speech.stage.value !== 'listening' || !speech.spoken.value || !speech.threshold.value ||
			!speech.allowAssistant.value || !speech.assistant.value || !speech.hasOptions.value ||
			speech.staleProfile.value || !canPreview() || input.length < 5 || isEmptyTranscript(input) ||
			unclearOpening(input) || phraseShape(speech.partial.value) === 'unfinished') return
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
	}

	watch([speech.partial, speech.stage], ([words, stage]) => {
		clearTimeout(settle)
		if (stage === 'requesting') {
			attempted = false
			clearPreview()
		}
		if (stage !== 'listening') return
		if (preview && preview.input !== normalized(correctedCommand(words))) clearPreview()
		if (!words || attempted || !speech.allowAssistant.value || !canPreview()) return
		const shape = phraseShape(words)
		if (shape === 'sentence') predict()
		else if (shape === 'open') settle = setTimeout(predict, 260)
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
		reusesPreview: (input: string) => preview?.input === normalized(input),
		tentativePage,
		previous,
		remember,
		recall,
		clearHistory,
		clearPreview,
		classify,
	}
}
