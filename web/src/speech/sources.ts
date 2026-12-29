import type { NavigationCapabilities, VoiceChoice, VoiceOptions } from '@sdk/types.gen'
import { notesLiveConnections, voiceControlOptions } from '@sdk/sdk.gen'
import type { Session } from '../core/session'
import { speechDirectoryHeaders } from '../core/liveSpeech'
import { liveCommands, liveDictation } from './captions'
import type { Recognizer } from './record'

export function siteRecognizers(caps: NavigationCapabilities, zh: boolean): Recognizer[] {
	if (!caps.local) return []
	const common = { id: '', stream: !!caps.streaming, rate: 16000 }
	const list: Recognizer[] = [{ ...common, name: zh ? '本站 · 均衡' : 'Site · Balanced', engine: 'balanced' }]
	if (caps.alternate) list.push({ ...common, name: zh ? '本站 · 清晰' : 'Site · Clear', engine: 'clear' })
	return list
}

export async function voiceDirectory(session: Session, signal: AbortSignal, personal: boolean) {
	const base = { client: session.client, signal, headers: speechDirectoryHeaders }
	const fetchLive = () =>
		notesLiveConnections(base).then(
			({ data }) => data,
			() => undefined,
		)
	// A shared speech service can be selected without a personal default.
	// Don't request dictation compatibility on a text-only account.
	const pending = personal ? fetchLive() : undefined
	const { data }: { data: VoiceOptions } = await voiceControlOptions(base)
	signal.throwIfAborted()
	const speech: (VoiceChoice & { connection_version?: string; expires_at?: string })[] = (
		data.speech ?? []
	).filter((c) => c.id)
	const live = await (pending ?? (speech.some((c) => c.streaming) ? fetchLive() : undefined))
	const list: Recognizer[] = speech.map((c) => ({
		id: c.id!,
		name: [c.name, c.model, c.shared_by].filter(Boolean).join(' · ') || c.id!,
		model: c.model,
		version: c.connection_version,
		expiresAt: c.expires_at ? Date.parse(c.expires_at) : undefined,
		stream: !!c.streaming,
		rate: c.sample_rate || 16000,
		multiple: liveDictation(c, live),
		commands: liveCommands(c, live),
	}))
	return { list, profiles: data.profiles ?? [], defaultSpeech: data.default_speech }
}
