import type { NavigationResult, VoiceAlias } from '@sdk/types.gen'
import { aliasTarget, mightBeAlias, safeAlias } from './language/aliases'
import type { Surface } from './language/controls'
import { isDestination } from './language/destinations'
import { assistantRequest, sensitiveSpeech } from './language/draft'
import {
	correctedCommand,
	parseCommand,
	unclearOpening,
	type Command,
	type Destination,
} from './language/parse'
import { phraseShape } from './language/turnTiming'
import { isEmptyTranscript } from './language/utterance'

// Keep .81's distinction between a resource name and a reference to a prior
// turn. An explicit local context, filter or sub-view always takes precedence.
export function conversational(input: string, command: Command) {
	if (command.kind !== 'match' && command.kind !== 'open') return false
	if (
		command.kind === 'open' &&
		(command.target.current || command.target.inProject || command.target.lookup || command.target.focus)
	)
		return false
	return /刚才|上次|我记得|好像|上面那个|(?:那|这)(?:个|一篇|篇|里面|份|一份|件事)|还是那个|刚刚|帮我找|有没有|可能是|相关的|我之前|上一个项目|之前说|关于|名字里|讲的是|\b(?:that|those|previously|mentioned|related|earlier|again|about|we discussed|same project|where did|take me back to)\b/iu.test(
		input,
	)
}

export type PreviewHint = { status: 'matching' | 'ready' | 'failed'; page?: Destination }

type Context = {
	today: string
	scope: string
	surface?: Surface
	aliases: VoiceAlias[]
	// Only present after the user opts in for the current model binding.
	interpret?: (text: string, signal: AbortSignal) => Promise<NavigationResult>
	show: (hint?: PreviewHint) => void
}

type Flight = {
	key: string
	scope: string
	controller: AbortController
	response: Promise<{ data: NavigationResult } | { error: unknown }>
}

function key(text: string) {
	return correctedCommand(text.trim())
		.trim()
		.replace(/[。！？!?.,，]+$/u, '')
		.trim()
}

// One preview per utterance. This object cannot resolve a resource or route,
// and its only UI output is an allowlisted destination and a coarse status.
export class IntentPreview {
	private flight?: Flight
	private attempted?: string
	private settle?: ReturnType<typeof setTimeout>

	flush() {
		clearTimeout(this.settle)
		this.settle = undefined
	}
	private cancel() {
		this.flush()
		this.flight?.controller.abort()
		this.flight = undefined
	}
	reset() {
		this.cancel()
		this.attempted = undefined
	}
	finalize(input: string) {
		this.flush()
		if (this.flight && this.flight.key !== key(input)) this.cancel()
	}
	caption(partial: string, context: Context) {
		this.flush()
		const input = partial.trim()
		const shape = phraseShape(input)
		const eligible =
			input.length > 0 &&
			input.length <= 240 &&
			shape !== 'unfinished' &&
			!sensitiveSpeech(input) &&
			!assistantRequest(input) &&
			!unclearOpening(input) &&
			!isEmptyTranscript(input)
		const text = eligible ? key(input) : ''
		if (text && this.flight?.key === text && this.flight.scope === context.scope && context.interpret) return
		this.cancel()
		context.show()
		if (!text) return
		const cmd = parseCommand(input, context.today, context.surface)
		if (cmd.kind !== 'open' && cmd.kind !== 'match') return
		const aliases = context.aliases.filter(safeAlias)
		const shortcut = aliasTarget(aliases, input)
		const complex = conversational(input, cmd)
		if (shortcut || (cmd.kind === 'open' && !complex)) {
			const page = shortcut?.page ?? (cmd.kind === 'open' ? cmd.target.page : undefined)
			if (page) context.show({ status: 'ready', page })
			return
		}
		const request = context.interpret
		if (
			!request ||
			this.attempted ||
			text.length < 5 ||
			mightBeAlias(aliases, input) ||
			(!complex && !(cmd.kind === 'match' && text.length >= 12))
		)
			return
		const start = () => {
			this.attempted = text
			const controller = new AbortController()
			const response = Promise.resolve()
				.then(() => {
					controller.signal.throwIfAborted()
					return request(input, controller.signal)
				})
				.then(
					(data) => ({ data }),
					(error: unknown) => ({ error }),
				)
			this.flight = { key: text, scope: context.scope, controller, response }
			context.show({ status: 'matching' })
			void response.then((result) => {
				if (controller.signal.aborted || this.flight?.controller !== controller) return
				if ('error' in result) {
					context.show({ status: 'failed' })
					return
				}
				const page = result.data.intent?.page
				context.show({
					status: 'ready',
					page: page && !result.data.suggest_only && isDestination(page) ? page : undefined,
				})
			})
		}
		if (shape === 'sentence') start()
		else if (shape === 'open') this.settle = setTimeout(start, 260)
	}

	// Only a matching final transcript may consume the result. A failed
	// speculation must never cause a second bill for the same phrase.
	take(final: string, scope: string, signal: AbortSignal) {
		this.flush()
		const match = this.attempted && this.attempted === key(final)
		if (!match) {
			this.cancel()
			return
		}
		const flight = this.flight
		this.flight = undefined
		return (async () => {
			if (!flight || flight.scope !== scope) {
				flight?.controller.abort()
				throw new DOMException('Preview no longer available', 'AbortError')
			}
			const abort = () => flight.controller.abort()
			if (signal.aborted) abort()
			signal.addEventListener('abort', abort, { once: true })
			try {
				const result = await flight.response
				signal.throwIfAborted()
				if ('error' in result) throw result.error
				return result.data
			} finally {
				signal.removeEventListener('abort', abort)
			}
		})()
	}
}
