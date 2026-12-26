import { writable, type Writable } from 'svelte/store'
import type { Session } from '../core/session'
import { getNativeAndroidClientInfo, requestNativeAndroid, deviceMicrophoneInUse } from './bridge'

const choices = new WeakMap<Session, Writable<boolean>>()
export function replyReading(session: Session) {
	const found = choices.get(session)
	if (found) return found
	const key = JSON.stringify(['voice-control', location.origin + '/api/v2', session.user.id])
	let enabled = false
	try {
		enabled = JSON.parse(localStorage.getItem(key) ?? '{}')?.readReplies === true
	} catch {
		/* Disclosure requires explicit consent. */
	}
	const value = writable(enabled)
	value.subscribe((next) => {
		if (next === enabled || session.guest || session.signal.aborted) return
		enabled = next
		try {
			const current = JSON.parse(localStorage.getItem(key) ?? '{}')
			localStorage.setItem(key, JSON.stringify({ ...current, readReplies: next }))
		} catch {
			/* Memory preference for this login. */
		}
	})
	choices.set(session, value)
	return value
}
export type PlaybackResult = 'done' | 'stopped' | 'unavailable'
let active: { owner: symbol; life: AbortController } | undefined
let microphones = 0
export function microphoneInUse() {
	return microphones > 0 || deviceMicrophoneInUse()
}
export function holdMicrophone() {
	microphones++
	stopReading()
	let held = true
	return () => {
		if (held) {
			held = false
			microphones--
		}
	}
}
export function stopReading(owner?: symbol) {
	if (!active || (owner !== undefined && active.owner !== owner)) return
	const old = active
	active = undefined
	old.life.abort()
}
// Text policy and device-only selection adapted from .81 composables/voice/readAloud.ts.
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
	const text = lines
		.join('\n')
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
	const voices = synth
		.getVoices()
		.filter((v) => v.localService && v.lang.toLowerCase().split(/[-_]/u)[0] === lang.split('-')[0])
	return (
		voices.find((v) => v.lang.toLowerCase() === lang.toLowerCase()) ??
		voices.find((v) => v.default) ??
		voices[0]
	)
}

async function deviceVoice(synth: SpeechSynthesis, lang: string, signal: AbortSignal) {
	const voice = preferredVoice(synth, lang)
	if (voice || signal.aborted || synth.getVoices().length) return voice
	await new Promise<void>((resolve) => {
		const done = () => {
			synth.removeEventListener('voiceschanged', done)
			signal.removeEventListener('abort', done)
			clearTimeout(timeout)
			resolve()
		}
		const timeout = setTimeout(done, 1000)
		synth.addEventListener('voiceschanged', done)
		signal.addEventListener('abort', done, { once: true })
	})
	return preferredVoice(synth, lang)
}

function utter(synth: SpeechSynthesis, voice: SpeechSynthesisVoice, text: string, signal: AbortSignal) {
	return new Promise<boolean>((resolve) => {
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
		signal.addEventListener('abort', stop, { once: true })
		try {
			synth.speak(item)
		} catch {
			done(false)
		}
	})
}

export async function readAloud(account: Session, text: string, owner: symbol): Promise<PlaybackResult> {
	if (account.guest || account.signal.aborted || document.hidden || microphoneInUse()) return 'stopped'
	const chunks = speechChunks(text)
	if (!chunks.length) return 'unavailable'
	stopReading()
	const life = new AbortController()
	active = { owner, life }
	const signal = AbortSignal.any([life.signal, account.signal])
	const stop = () => stopReading(owner)
	const visible = () => {
		if (document.hidden) stop()
	}
	document.addEventListener('visibilitychange', visible)
	window.addEventListener('pagehide', stop)
	let stopDevice: (() => void) | undefined
	const language = chunks.some((chunk) => /\p{Script=Han}/u.test(chunk)) ? 'zh-CN' : 'en-US'
	try {
		const sid = account.deviceSid
		if (sid) {
			if (!(await getNativeAndroidClientInfo())?.capabilities.speechPlayback) return 'unavailable'
			if (signal.aborted || account.deviceSid !== sid) return 'stopped'
			stopDevice = () => {
				// clearSession already stops the device on account loss. A late stop
				// must never be delivered to a new login on the same handset.
				if (!account.signal.aborted && account.deviceSid === sid)
					void requestNativeAndroid('stopSpeech', { sid }).catch(() => {})
			}
			signal.addEventListener('abort', stopDevice, { once: true })
			for (const chunk of chunks) {
				if (signal.aborted || document.hidden || microphoneInUse() || account.deviceSid !== sid)
					return 'stopped'
				await requestNativeAndroid('speak', { text: chunk, language, sid }, 90000, signal)
			}
		} else {
			const synth = globalThis.speechSynthesis
			if (!synth || !globalThis.SpeechSynthesisUtterance) return 'unavailable'
			const voice = await deviceVoice(synth, language, signal)
			if (!voice) return signal.aborted ? 'stopped' : 'unavailable'
			for (const chunk of chunks) {
				if (signal.aborted || document.hidden || microphoneInUse()) return 'stopped'
				if (!(await utter(synth, voice, chunk, signal))) return signal.aborted ? 'stopped' : 'unavailable'
			}
		}
		return signal.aborted ? 'stopped' : 'done'
	} catch (error) {
		if (
			signal.aborted ||
			(error instanceof Error &&
				['cancelled', 'foreground_required', 'session_changed'].includes(error.message))
		)
			return 'stopped'
		stop()
		return 'unavailable'
	} finally {
		if (stopDevice) signal.removeEventListener('abort', stopDevice)
		window.removeEventListener('pagehide', stop)
		document.removeEventListener('visibilitychange', visible)
		if (active?.life === life) active = undefined
	}
}
