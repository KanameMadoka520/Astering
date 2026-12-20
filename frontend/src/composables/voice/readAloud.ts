import {shallowRef, watch} from 'vue'
import {captureClientRequestContext, isClientRequestContextCurrent} from '@/client/requestContext'
import {getToken, getTokenSessionID, onAuthIdentityChanged} from '@/helpers/auth'
import {getNativeAndroidClientInfo, isNativeAndroid, requestNativeAndroid} from '@/helpers/nativeAndroid'
import {microphoneInUse, voiceControlActive} from '@/composables/navigation/microphone'

export type PlaybackResult = 'done' | 'stopped' | 'unavailable'
export const readingOwner = shallowRef<symbol>()
let session: AbortController | undefined

export function stopReading(owner?: symbol) {
	if (owner !== undefined && owner !== readingOwner.value) return
	const previous = session
	session = undefined
	readingOwner.value = undefined
	previous?.abort()
}

// Keep labels and prose. Don't feed code blocks, data URLs or link targets to
// a speech engine. Short sentences work on devices with small TTS queues.
export function speechChunks(source: string): string[] {
	const parts = source.replace(/\r/g, '').split('\n')
	const lines: string[] = []
	let fence = ''
	for (const part of parts) {
		const bound = /^\s*(```+|~~~+)/u.exec(part)
		if (bound) {
			if (!fence) fence = bound[1]
			else if (bound[1].startsWith(fence) && !part.slice(bound[0].length).trim()) fence = ''
		} else if (!fence) {
			lines.push(part)
		}
	}
	const text = lines.join('\n')
		.replace(/!\[[^[\]\n]*\]\((?:[^()\n]|\([^()\n]*\))*\)/gu, ' ')
		.replace(/\[([^[\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/gu, '$1')
		.replace(/<[^<>\n]{1,2048}>|(?:https?:\/\/|data:[\w.+-]+\/|mailto:)\S+/giu, ' ')
		.replace(/^[\t ]*(?:#{1,6}|>+|[+*-])\s+/gmu, '')
		.replace(/[`*|_~]/gu, '')
		.replace(/[^\S\n]+/gu, ' ')
	const chunks: string[] = []
	let chunk = ''
	function emit() {
		if (chunk.trim()) chunks.push(chunk.trim())
		chunk = ''
	}
	let han = false
	for (const char of text.trim().replace(/ *\n[ \n]*/gu, '\n')) {
		if (char === '\n') {
			chunk = chunk.trimEnd()
			if (!chunk) continue
			if (!/[.!?。！？:：,，]$/u.test(chunk)) chunk += han ? '。' : '.'
			han = false
			chunk += ' '
		} else {
			han ||= /\p{Script=Han}/u.test(char)
			chunk += char
		}
		if (chunk.length >= 178 || (chunk.length >= 80 && /[\s,，、。：！？.!?]/u.test(char))) emit()
	}
	emit()
	return chunks
}

function preferredVoice(synth: SpeechSynthesis, lang: string) {
	const voices = synth.getVoices().filter(v => v.localService && v.lang.toLowerCase().split(/[-_]/u)[0] === lang.split('-')[0])
	return voices.find(v => v.lang.toLowerCase() === lang.toLowerCase()) ?? voices.find(v => v.default) ?? voices[0]
}

async function deviceVoice(synth: SpeechSynthesis, lang: string, signal: AbortSignal) {
	const voice = preferredVoice(synth, lang)
	if (voice || signal.aborted || synth.getVoices().length) return voice
	await new Promise<void>(resolve => {
		const done = () => {
			synth.removeEventListener('voiceschanged', done)
			signal.removeEventListener('abort', done)
			clearTimeout(timeout)
			resolve()
		}
		const timeout = setTimeout(done, 1000)
		synth.addEventListener('voiceschanged', done)
		signal.addEventListener('abort', done, {once: true})
	})
	return preferredVoice(synth, lang)
}

function utter(synth: SpeechSynthesis, voice: SpeechSynthesisVoice, text: string, signal: AbortSignal) {
	return new Promise<boolean>(resolve => {
		const item = new SpeechSynthesisUtterance(text)
		const done = (ok: boolean) => {
			clearTimeout(timer)
			item.onend = item.onerror = null
			signal.removeEventListener('abort', stop)
			resolve(ok)
		}
		function stop() {
			done(false)
			synth.cancel()
		}
		const timer = setTimeout(stop, 90000)
		item.voice = voice
		item.lang = voice.lang
		item.onend = () => done(true)
		item.onerror = () => done(false)
		signal.addEventListener('abort', stop, {once: true})
		try {
			synth.speak(item)
		} catch {
			done(false)
		}
	})
}

export async function readAloud(text: string, owner: symbol, locale: string): Promise<PlaybackResult> {
	const context = captureClientRequestContext()
	const occupied = () => microphoneInUse.value || voiceControlActive.value
	if (!context.identity || document.hidden || occupied()) return 'stopped'
	const chunks = speechChunks(text)
	if (!chunks.length) return 'unavailable'
	stopReading()
	const current = new AbortController()
	const {signal} = current
	const active = () => !signal.aborted && !document.hidden && !occupied() && isClientRequestContextCurrent(context)
	session = current
	readingOwner.value = owner
	const stop = () => stopReading(owner)
	const onHidden = () => { if (document.hidden) stop() }
	const onChange = onAuthIdentityChanged(stop)
	const unwatch = watch(occupied, busy => { if (busy) stop() }, {flush: 'sync'})
	document.addEventListener('visibilitychange', onHidden)
	window.addEventListener('pagehide', stop)
	// Default voices on some systems use a cloud service. Always require a
	// device voice, even if the only alternative is to leave playback off.
	const lang = chunks.some(chunk => /\p{Script=Han}/u.test(chunk)) ? (locale.startsWith('zh-TW') ? 'zh-TW' : 'zh-CN')
		: locale.startsWith('zh') ? 'en-US' : locale
	let native = false
	try {
		if (isNativeAndroid()) {
			native = Boolean((await getNativeAndroidClientInfo())?.capabilities.speechPlayback)
		}
		if (!active()) return 'stopped'
		if (native) {
			const sid = getTokenSessionID(getToken())
			if (!sid) return 'unavailable'
			signal.addEventListener('abort', () => {
				void requestNativeAndroid('stopSpeech', {sid}).catch(() => {})
			}, {once: true})
			for (const chunk of chunks) {
				if (!active()) return 'stopped'
				await requestNativeAndroid('speak', {
					text: chunk,
					language: lang,
					sid,
				}, 90000)
			}
		} else {
			const synth = window.speechSynthesis
			if (!synth || !window.SpeechSynthesisUtterance) return 'unavailable'
			const voice = await deviceVoice(synth, lang, signal)
			if (!voice) return signal.aborted ? 'stopped' : 'unavailable'
			for (const chunk of chunks) {
				if (!active()) return 'stopped'
				if (!await utter(synth, voice, chunk, signal)) return signal.aborted ? 'stopped' : 'unavailable'
			}
		}
		return active() ? 'done' : 'stopped'
	} catch (error) {
		const cancelled = signal.aborted || (native && error instanceof Error &&
			['cancelled', 'foreground_required', 'session_changed'].includes(error.message))
		if (!cancelled && native) stop()
		return cancelled ? 'stopped' : 'unavailable'
	} finally {
		unwatch()
		onChange()
		document.removeEventListener('visibilitychange', onHidden)
		window.removeEventListener('pagehide', stop)
		if (session === current) {
			session = undefined
			readingOwner.value = undefined
		}
	}
}
