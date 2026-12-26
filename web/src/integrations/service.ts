import * as sdk from '@sdk/sdk.gen'
import type { BotUserUpdateBodyWritable, WebhookWritable } from '@sdk/types.gen'
import { Failure, type Session } from '../core/session'
import { botRow, events, hookRow, sameBot, type Bot } from './model'
function check(s: Session, project?: number) {
	s.check()
	if (s.guest || !s.user.id || (project !== undefined && (!Number.isSafeInteger(project) || project < 1)))
		throw new Failure(403)
}
const fresh = { gcTime: 0, staleTime: 0, retry: false, refetchOnWindowFocus: false }
export function hooks(s: Session, project: number | undefined, page: number) {
	return {
		...fresh,
		queryKey: ['hooks', project ?? 'user', page],
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			check(s, project)
			const props = { client: s.client, signal, query: { page, per_page: 20 } }
			const { data } = project
				? await sdk.webhooksList({ ...props, path: { project } })
				: await sdk.userWebhooksList(props)
			check(s, project)
			const items = (data.items ?? [])
				.map((row) => hookRow(row, project))
				.filter((item) => item !== undefined)
			return { items, pages: data.total_pages ?? 1, total: data.total ?? items.length }
		},
	}
}
export function catalog(s: Session, project?: number) {
	return {
		...fresh,
		queryKey: ['hook-events', project ? 'project' : 'user'],
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			check(s, project)
			const props = { client: s.client, signal }
			const { data } = project ? await sdk.webhooksEventsList(props) : await sdk.userWebhooksEvents(props)
			check(s, project)
			return events(data)
		},
	}
}
export async function save(
	s: Session,
	project: number | undefined,
	webhook: number | undefined,
	settings?: WebhookWritable,
) {
	check(s, project)
	const client = s.client
	if (!settings) {
		if (!webhook) throw new Failure(422)
		if (project) await sdk.webhooksDelete({ client, path: { project, webhook } })
		else await sdk.userWebhooksDelete({ client, path: { webhook } })
	} else if (webhook) {
		const body = { events: settings.events, target_url: settings.target_url }
		if (project) await sdk.webhooksUpdate({ client, path: { project, webhook }, body })
		else await sdk.userWebhooksUpdate({ client, path: { webhook }, body })
	} else {
		if (project) await sdk.webhooksCreate({ client, path: { project }, body: settings })
		else await sdk.userWebhooksCreate({ client, body: settings })
	}
	check(s, project)
}
export function bots(s: Session, page: number, q: string) {
	return {
		...fresh,
		queryKey: ['owned-bots', page, q],
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			check(s)
			const { data } = await sdk.botsList({ client: s.client, signal, query: { page, per_page: 20, q } })
			check(s)
			const items = (data.items ?? [])
				.map((row) => botRow(row, s.user.id))
				.filter((item) => item !== undefined)
			return { items, pages: data.total_pages ?? 1, total: data.total ?? items.length }
		},
	}
}
export async function read(s: Session, bot: number, signal?: AbortSignal) {
	check(s)
	if (!Number.isSafeInteger(bot) || bot < 1) throw new Failure(404)
	const { data, response } = await sdk.botsRead({ client: s.client, signal, path: { bot } })
	check(s)
	const row = botRow(data, s.user.id)
	if (!row || row.id !== bot) throw new Failure(404)
	return { row, version: response.headers.get('etag') }
}
export function one(s: Session, bot: number) {
	return {
		...fresh,
		queryKey: ['owned-bot', bot],
		queryFn: async ({ signal }: { signal: AbortSignal }) => (await read(s, bot, signal)).row,
	}
}
export async function change(
	s: Session,
	original: Bot | undefined,
	body: BotUserUpdateBodyWritable | undefined,
) {
	check(s)
	const client = s.client
	if (original) {
		const { row, version } = await read(s, original.id, s.signal)
		if (!sameBot(original, row)) throw new Failure(412)
		const args = { client, path: { bot: row.id }, headers: version ? { 'If-Match': version } : {} }
		if (!body) await sdk.botsDelete(args)
		else await sdk.botsUpdate({ ...args, body })
	} else if (body) await sdk.botsCreate({ client, body })
	else throw new Failure(422)
	check(s)
}
