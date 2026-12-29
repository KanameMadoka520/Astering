import { navigationTranscribe, tcyAiTranscribe } from '@sdk/sdk.gen'
import type { Session } from '../core/session'
import type { Recognizer } from './record'
import { asBase64, isEmptyTranscript } from './language/utterance'
import { encodeWav } from './language/wav'

const maximum = 16 * 1024 * 1024
export class AudioIssue extends Error {
	constructor(readonly kind: 'length' | 'empty' | 'size' | 'unsupported' | 'connection') {
		super(kind)
	}
}

// .81 tcyAudio.ts conversion rules. Send generic filenames so that user,
// patient or project names in a selected path never reach a provider.
export function preparation(file: Pick<File, 'size' | 'name' | 'type'>, speech: Recognizer, protocol = '') {
	if (!file.size) throw new AudioIssue('empty')
	if (file.size > maximum) throw new AudioIssue('size')
	const ext = /\.(aac|flac|m4a|mp3|mp4|ogg|wav|webm)$/i.exec(file.name)?.[1]?.toLowerCase()
	if (!ext && !file.type.startsWith('audio/')) throw new AudioIssue('unsupported')
	if (speech.engine) return { rate: 16000, seconds: 15, filename: 'recording.wav' }
	const stream =
		speech.stream ||
		[
			'openai-realtime',
			'dashscope-asr',
			'qwen-asr-realtime',
			'volcengine-asr',
			'elevenlabs-realtime',
			'soniox-realtime',
		].includes(protocol)
	if (stream)
		return {
			rate: protocol === 'openai-realtime' || speech.rate === 24000 ? 24000 : 16000,
			seconds: 600,
			filename: 'recording.wav',
		}
	const chat = ['openai-audio', 'mimo-asr', 'dashscope-file-asr', 'sensevoice'].includes(protocol)
	if (!ext || (chat && !['wav', 'mp3'].includes(ext)))
		return { rate: 16000, seconds: 180, filename: 'recording.wav' }
	if (protocol === 'gemini' && file.size > 14 * 1024 * 1024) throw new AudioIssue('size')
	return { rate: 0, seconds: 0, filename: 'recording.' + ext }
}
export function outputLength(rate: number, duration: number, seconds: number) {
	if (!Number.isFinite(duration) || duration <= 0) throw new AudioIssue('empty')
	if (duration > seconds) throw new AudioIssue('length')
	const size = Math.ceil(duration * rate)
	if (44 + size * 2 > maximum) throw new AudioIssue('size')
	return size
}
export async function convertAudio(file: File, rate: number, seconds: number, signal: AbortSignal) {
	if (!rate) return file
	const bytes = await file.arrayBuffer()
	signal.throwIfAborted()
	try {
		const decoder = new OfflineAudioContext(1, 1, rate)
		const decoded = await decoder.decodeAudioData(bytes)
		signal.throwIfAborted()
		const frames = outputLength(rate, decoded.duration, seconds)
		const renderer = new OfflineAudioContext(1, frames, rate)
		const source = renderer.createBufferSource()
		source.buffer = decoded
		source.connect(renderer.destination)
		source.start()
		const rendered = await renderer.startRendering()
		signal.throwIfAborted()
		const mono = rendered.getChannelData(0)
		const wav = encodeWav(mono, rate)
		mono.fill(0)
		return wav
	} catch (e) {
		signal.throwIfAborted()
		if (e instanceof AudioIssue) throw e
		throw new AudioIssue('unsupported')
	}
}
export async function recognize(
	session: Session,
	signal: AbortSignal,
	speech: Recognizer,
	dictate: boolean,
	blob: Blob,
	filename = 'command.wav',
	ready?: () => void,
) {
	const audio = await asBase64(blob)
	signal.throwIfAborted()
	ready?.()
	const common = {
		client: session.client,
		signal: AbortSignal.any([signal, AbortSignal.timeout(ready ? 120000 : 45000)]),
	}
	const binding = { connection_version: speech.version }
	const selection = { ...binding, follow_default: speech.followsDefault || undefined }
	const { data: result } =
		dictate && !speech.engine
			? await tcyAiTranscribe({
					...common,
					body: { filename, audio, connection_id: speech.id, cleanup: false, ...selection },
				})
			: await navigationTranscribe({
					...common,
					body: speech.engine
						? { audio, site_engine: speech.engine, source: 'local' }
						: { audio, connection_id: speech.id, source: 'personal', ...binding },
				})
	signal.throwIfAborted()
	session.check()
	return result.text ?? ''
}
export async function upload(
	session: Session,
	signal: AbortSignal,
	speech: Recognizer,
	protocol: string | undefined,
	file: File,
	ready: () => void,
) {
	const generation = session.connectionChanges
	const { rate, seconds, filename } = preparation(file, speech, protocol)
	const converted = await convertAudio(file, rate, seconds, signal)
	signal.throwIfAborted()
	const result = await recognize(session, signal, speech, true, converted, filename, () => {
		if (generation !== session.connectionChanges) throw new AudioIssue('connection')
		ready()
	})
	if (isEmptyTranscript(result)) throw new AudioIssue('empty')
	return result.trim()
}
