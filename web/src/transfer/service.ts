import * as sdk from '@sdk/sdk.gen'
import { Failure, type Session } from '../core/session'
import { downloadBlob } from '../drive/service'
import { ArchiveEnd, archiveHead, authorize, type OAuth, type Provider, type Source } from './model'
import type { MigrationCredentialsBodyWritable, MigrationMigrateBodyWritable } from '@sdk/types.gen'

function check(s: Session, signal: AbortSignal) {
	s.check()
	signal.throwIfAborted()
	if (s.guest || !s.user.id) throw new Failure(403)
}
const query = { retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: true }
export function archive(s: Session) {
	return {
		...query,
		queryKey: ['export-status'],
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			check(s, signal)
			const { data } = await sdk.userExportStatus({ client: s.client, signal })
			check(s, signal)
			return data?.id ? data : null
		},
	}
}
export async function request(s: Session, password: string, signal: AbortSignal) {
	check(s, signal)
	await sdk.userExportRequest({ client: s.client, body: { password }, signal })
	check(s, signal)
}
type Writer = {
	write: (data: Uint8Array<ArrayBuffer>) => Promise<void>
	close: () => Promise<void>
	abort: () => Promise<void>
}
type Picker = (options: {
	suggestedName: string
	types: { description: string; accept: Record<string, string[]> }[]
}) => Promise<{ createWritable: () => Promise<Writer> }>
const picker = (window as Window & { showSaveFilePicker?: Picker }).showSaveFilePicker
export const streamToFile = typeof picker === 'function'
export async function download(
	s: Session,
	password: string,
	signal: AbortSignal,
	progress: (received: number, total: number | undefined) => void,
	disk: boolean,
) {
	check(s, signal)
	const name = 'astering-export.zip'
	const handle =
		disk && picker
			? await picker.call(window, {
					suggestedName: name,
					types: [{ description: 'ZIP', accept: { 'application/zip': ['.zip'] } }],
				})
			: undefined
	check(s, signal)
	const result = await sdk.userExportDownload({
		client: s.client,
		signal,
		body: { password },
		parseAs: 'stream',
	})
	const { response } = result
	check(s, signal)
	const reader = response.body?.getReader()
	if (!reader) throw new Failure(502)
	let writer: Writer | undefined
	const expected = response.headers.get('content-encoding')
		? undefined
		: Number(response.headers.get('content-length')) || undefined
	const chunks: BlobPart[] = []
	const magic = new Uint8Array(4)
	const tail = new ArchiveEnd()
	let received = 0,
		last = 0
	try {
		if (handle) writer = await handle.createWritable()
		while (true) {
			const { done, value } = await reader.read()
			check(s, signal)
			if (done) break
			if (received < 4) {
				magic.set(value.subarray(0, 4 - received), received)
				if (received + value.length >= 4 && !archiveHead(magic)) throw new Failure(502)
			}
			tail.append(value)
			received += value.length
			if (writer) await writer.write(value.slice())
			else chunks.push(value.slice())
			if (performance.now() - last > 100) {
				progress(received, expected)
				last = performance.now()
			}
		}
		check(s, signal)
		if (
			received < 22 ||
			!archiveHead(magic) ||
			!tail.complete() ||
			(expected !== undefined && expected !== received)
		)
			throw new Failure(502)
		progress(received, expected)
		if (writer) await writer.close()
		else downloadBlob(s, new Blob(chunks, { type: 'application/zip' }), name)
	} catch (e) {
		await reader.cancel().catch(() => {})
		await writer?.abort().catch(() => {})
		throw e
	} finally {
		reader.releaseLock()
	}
}
const checks = {
	csv: sdk.migrationCsvStatus,
	'microsoft-todo': sdk.migrationMicrosoftTodoStatus,
	planka: sdk.migrationPlankaStatus,
	ticktick: sdk.migrationTicktickStatus,
	todoist: sdk.migrationTodoistStatus,
	trello: sdk.migrationTrelloStatus,
	'vikunja-file': sdk.migrationVikunjaFileStatus,
	wekan: sdk.migrationWekanStatus,
}
const authorizations = {
	todoist: sdk.migrationTodoistAuth,
	trello: sdk.migrationTrelloAuth,
	'microsoft-todo': sdk.migrationMicrosoftTodoAuth,
}
const redirected = {
	todoist: sdk.migrationTodoistMigrate,
	trello: sdk.migrationTrelloMigrate,
	'microsoft-todo': sdk.migrationMicrosoftTodoMigrate,
}
const files = {
	ticktick: sdk.migrationTicktickMigrate,
	'vikunja-file': sdk.migrationVikunjaFileMigrate,
	wekan: sdk.migrationWekanMigrate,
}
export function status(s: Session, provider: Provider) {
	return {
		...query,
		queryKey: ['migration', provider],
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			check(s, signal)
			const { data } = await checks[provider]({ client: s.client, signal })
			check(s, signal)
			return data ?? null
		},
	}
}
export async function auth(s: Session, provider: OAuth, signal: AbortSignal) {
	check(s, signal)
	const { data } = await authorizations[provider]({ client: s.client, signal })
	check(s, signal)
	const endpoint = authorize(provider, data.url)
	if (!endpoint) throw new Failure(422)
	return endpoint
}
export async function inspect(s: Session, file: File, signal: AbortSignal) {
	check(s, signal)
	const { data } = await sdk.migrationCsvDetect({ client: s.client, signal, body: { import: file } })
	check(s, signal)
	if (!data?.columns?.length) throw new Failure(422)
	return data
}
export async function preview(s: Session, file: File, config: string, signal: AbortSignal) {
	check(s, signal)
	const { data } = await sdk.migrationCsvPreview({ client: s.client, signal, body: { config, import: file } })
	check(s, signal)
	return data
}
export type Start =
	| { kind: 'csv'; config: string; file: File }
	| { kind: 'file'; source: Source; file: File }
	| { kind: 'oauth'; source: OAuth; body: MigrationMigrateBodyWritable }
	| { kind: 'credentials'; body: MigrationCredentialsBodyWritable }
export async function start(s: Session, input: Start, signal: AbortSignal) {
	check(s, signal)
	const args = { client: s.client, signal }
	switch (input.kind) {
		case 'csv':
			await sdk.migrationCsvMigrate({ ...args, body: { import: input.file, config: input.config } })
			break
		case 'file':
			await files[input.source]({ ...args, body: { import: input.file } })
			break
		case 'credentials':
			await sdk.migrationPlankaMigrate({ ...args, body: input.body })
			break
		case 'oauth':
			await redirected[input.source]({ ...args, body: input.body })
			break
	}
	check(s, signal)
}
export function imported(s: Session) {
	if (s.signal.aborted) return
	for (const name of [
		'projects',
		'board',
		'views',
		'tasks',
		'upcoming',
		'calendar-tasks',
		'history',
		'project-history',
		'project-timeline',
		'drive',
		'labels',
	]) {
		void s.cache.invalidateQueries({ queryKey: [name] })
	}
}
