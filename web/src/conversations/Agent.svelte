<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import Deferred from '../shell/Deferred.svelte'
	import { openView } from '../core/viewLoader'
	import { chooseRemotes, precondition, stopTarget } from './precondition'
	import { continuation, scopeFailure } from './recovery'
	import ReportButton from './ReportButton.svelte'
	import { diagnosticStop, tokenCount } from './report'
	import Control from '../speech/Control.svelte'
	import { Tidier } from '../speech/tidy.svelte'
	import TidyStatus from '../speech/TidyStatus.svelte'
	import { tcyAiCleanup } from '@sdk/sdk.gen'
	import DelegateAccess from './DelegateAccess.svelte'
	import AttachmentMenu from './AttachmentMenu.svelte'
	import { conflict, sourceImages, sentIds, type SourceImage } from './delegation'
	import McpPicker from './McpPicker.svelte'
	import Clarify from './Clarify.svelte'
	import LimitDraft from './LimitDraft.svelte'
	import { deletionPlan, grantPlan } from './evidence'
	import type { Level } from './receipts'
	import { renameReview } from './renameReview'
	import { boardProposal } from './boardProposal'
	import { createQuery } from '@tanstack/svelte-query'
	import { ArrowUp, Check, ChevronDown, Pause, RotateCw, Square, X } from '@lucide/svelte'
	import { flushSync, onDestroy, onMount, tick, untrack, type Snippet } from 'svelte'
	import Welcome from './Welcome.svelte'
	import { outgoing, type Start } from './welcome'
	import { canReadText, isImage } from './format'
	import type { Navigation } from '../core/navigation.svelte'
	import type { AssistantOptions, AssistantProfile, Conversation, ReviewInputWritable } from '@sdk/types.gen'
	import { Failure, type Session } from '../core/session'
	import {
		defaultChatProfile,
		chatOptions,
		models,
		profiles,
		selectedProfile,
		preferredProfile,
		selectedModel,
		unsupported,
	} from './live'
	import { saveChatProfile, savedChatProfile, type ChatProfile } from '../core/chatProfiles'
	import { legacyCount, dismissLegacy, recoverText } from './legacyDraft'
	import { guardDeparture, takeRefresh } from './refreshDraft'
	import { issue, refreshDraft, settings, observe, record } from './api'
	import { pageHints } from './companion'
	import { approvalTitle } from './approval'
	import { composition, transferable } from './composition.svelte'
	import { retainComposerPosition, showDraftEnd } from './composer-position'
	import Steering from './Steering.svelte'
	import type { Item as Unconfirmed } from './steering.svelte'
	import { deliver } from './steering-delivery'
	let {
		nav,
		begin,
		attachments,
		recent,
		initialDraft,
		consumed,
		session,
		chat,
		totalTurns = chat.turns?.length ?? 0,
		ensureComplete,
		zh,
		busy,
		visible,
		pick,
		drive,
		create,
	}: {
		nav: Navigation
		begin: () => Promise<string | undefined>
		attachments: Snippet
		recent?: Snippet
		initialDraft?: string
		consumed: () => void
		session: Session
		chat: Conversation
		totalTurns?: number
		ensureComplete?: () => Promise<boolean>
		zh: boolean
		busy: boolean
		visible: boolean
		pick: () => void
		drive: () => void
		create: () => void
	} = $props()
	const services = createQuery(() => ({
		...settings(session),
		refetchOnMount: totalTurns === 0 ? ('always' as const) : true,
	}))
	let id = $derived(chat.id!)
	let list = $derived(models(services.data))
	let choices = $derived(profiles(services.data, zh))
	const draft = untrack(() => composition(session, id, initialDraft))
	let manager = $state(false)
	let configReady = $state(false)
	let managerButton = $state<HTMLButtonElement>()
	let external = $state<ReturnType<typeof McpPicker>>()
	let configTrigger: HTMLButtonElement | undefined
	let profileButton = $state<HTMLButtonElement>()
	let stored = $state<ChatProfile | null>()
	$effect(() => {
		let active = true
		void savedChatProfile(session, id).then((value) => {
			if (active) stored = value
		})
		return () => {
			active = false
		}
	})
	let revision = $derived(services.data?.preferences?.revision ?? 0)
	let requested = $derived(preferredProfile(draft.preset || draft.initialProfile, stored))
	let profile = $derived(
		selectedProfile(choices, requested, services.data?.preferences?.default_profile, draft.applied),
	)
	let unavailable = $derived(!!services.data && !profile)
	let conversationOnly = $derived(profile?.id === 'chat' && !draft.applied)
	let withoutTools = $derived(unavailable || conversationOnly)
	let options = $derived(chatOptions(profile?.options, withoutTools ? [] : draft.remotes))
	let wellness = $derived(options.tool_modules?.wellness ?? 'off')
	let wellnessWrite = $derived(options.mode === 'write' && wellness === 'write')
	let context = $derived(pageHints(nav, options.project_id, options.tool_modules))
	let group = $derived(!withoutTools && (draft.nextGroup ?? options.enable_subagents ?? false))
	let policy = $derived(withoutTools ? 'off' : (draft.nextSearch ?? options.search_mode ?? 'auto'))
	let model = $derived(
		profile &&
			selectedModel(
				list,
				draft.connection || draft.initialConnection,
				options.connection_id,
				services.data?.assistant,
			),
	)
	// A draft holds the displayed provider until it is sent or cleared. With
	// no explicit override, the next turn follows the synced account default.
	$effect(() => {
		if (draft.pending || draft.attempt) return
		if (!draft.text && !chat.draft_attachments?.length) {
			draft.releaseSelection()
			return
		}
		if (!services.isFetching && stored !== undefined && model && profile?.id)
			draft.bindSelection(profile.id, model.id)
	})
	let stamps = $derived(precondition(services.data, withoutTools ? [] : draft.remoteStamps))
	let last = $derived(chat.turns?.at(-1))
	let running = $derived(last?.status === 'running' ? last.id : undefined)
	let watching = $derived(chat.compacting ? last?.id : running)
	let childStamp = $derived(JSON.stringify([profile?.id, model?.id, policy, options, stamps]))
	let childImages = $derived(
		group && !draft.pending && (!watching || draft.grant)
			? sourceImages(chat, totalTurns - (chat.turns?.length ?? 0))
			: new Map<string, SourceImage>(),
	)
	let childStale = $derived(
		!withoutTools &&
			!!draft.grant &&
			(!group ||
				conflict(draft.grant, childStamp, childImages, draft.remoteStamps, !!model?.images, draft.remotes)),
	)
	let grants = $derived(!withoutTools ? draft.grant?.scope : undefined)
	let fileIds = $derived(sentIds(chat, grants))
	let readable = $derived(
		(chat.draft_attachments ?? []).filter((file) => !!file.id && !file.missing && canReadText(file)),
	)
	let textRecipient = $derived(
		model && JSON.stringify([model.id, stamps['x-astering-settings-version'] ?? '']),
	)
	let textGrant = $state.raw<{ recipient: string; files: string[] }>()
	let previewIds = $derived(
		textGrant && textGrant.recipient === textRecipient
			? readable.map((file) => file.id!).filter((id) => textGrant?.files.includes(id))
			: [],
	)
	$effect(() => {
		const recipient = textRecipient
		if (!textGrant) return
		if (textGrant.recipient !== recipient) textGrant = undefined
		else {
			const files = textGrant.files.filter((id) => readable.some((file) => file.id === id))
			if (files.length !== textGrant.files.length) textGrant = { ...textGrant, files }
		}
	})
	function previewText(id: string, enabled: boolean) {
		const recipient = textRecipient
		if (!recipient || lock || running) return
		const files = previewIds.filter((file) => file !== id)
		if (enabled) files.push(id)
		textGrant = { recipient, files }
	}
	let canCompact = $derived(
		!watching &&
			!!last &&
			!['awaiting_input', 'awaiting_approval', 'paused'].includes(last.status ?? '') &&
			(chat.compactions?.at(-1)?.through ?? 0) < totalTurns,
	)
	let compact = $derived(chat.compact_progress)
	let compactFailure = $derived(
		chat.compact_error === 'OUTPUT_LIMIT' || chat.compact_error === 'MODEL_OUTPUT_LIMIT'
			? zh
				? '模型达到了摘要输出上限。'
				: 'The summary reached the model’s output limit.'
			: chat.compact_error === 'STOPPED'
				? zh
					? '已停止压缩。'
					: 'Summary stopped.'
				: zh
					? '上次压缩未完成。'
					: 'The last summary failed.',
	)
	let compactStop = $derived(diagnosticStop(compact?.steps?.at(-1)?.stop_reason))
	let compactInput = $derived(tokenCount(compact?.usage, 'input'))
	let compactOutput = $derived(tokenCount(compact?.usage, 'output'))
	let notReported = $derived(zh ? '未报告' : 'Not reported')
	let resume = $derived(continuation(last, zh))
	let boundary = $derived(
		last?.status === 'failed' && scopeFailure(last.result?.error_code, zh)
			? last.result?.error_code
			: undefined,
	)
	// A tab can lose grants even without an active workspace socket. Refresh
	// only the affected picker. Never retry a request with fresh credentials.
	$effect(() => {
		const code = boundary
		if (!code) return
		untrack(() => {
			if (session.signal.aborted) return
			if (code === 'MCP_CONNECTION_CHANGED')
				void session.cache.invalidateQueries({ queryKey: ['arona', 'mcp'] })
			else void services.refetch({ cancelRefetch: false })
		})
	})
	let operation = $derived(
		!resume.locked && last?.status === 'awaiting_approval' ? last.result?.pending : undefined,
	)
	const boardLabels = {
		order: ['调整任务顺序', 'Reorder tasks'],
		create: ['新建栏目', 'New column'],
		update: ['修改栏目', 'Edit column'],
		links: ['调整看板规则', 'Board rules'],
		repeat: ['重复任务返回位置', 'Return column'],
		move: ['移动任务', 'Move task'],
	}
	let edited = $state('')
	let openedProposal = $state<string>()
	let deletion = $derived(operation && deletionPlan(operation))
	let grant = $derived(operation && grantPlan(operation))
	let editableGrant = $derived(
		grant && ['share_project', 'update_project_share'].includes(operation?.tool ?? ''),
	)
	let accessEdit = $state<{ id: string; arguments: string; level: Level }>()
	let board = $derived(operation && boardProposal(operation))
	let rename = $derived(operation && renameReview(operation))
	let reviewTitle = $derived(
		rename && (operation?.id !== openedProposal || edited === operation?.arguments)
			? zh
				? '修改任务标题'
				: 'Rename task'
			: board
				? boardLabels[board.change.kind][zh ? 0 : 1]
				: deletion
					? zh
						? '删除栏目'
						: 'Remove column'
					: grant
						? zh
							? '核对项目权限'
							: 'Review project access'
						: approvalTitle(operation, zh),
	)
	let paused = $derived(last?.status === 'paused')
	let full = $derived(!running && totalTurns >= 200)
	let incompatible = $derived(!running && model && !model.images && chat.draft_attachments?.some(isImage))
	let unsupportedProfile = $derived(
		!running && unsupported({ ...options, search_mode: policy }, !!model?.search),
	)
	let pending = $derived(draft.pending),
		lost = $state(false)
	let dialog = $state<HTMLDialogElement>(),
		review = $state<HTMLDialogElement>(),
		box = $state<HTMLTextAreaElement>()
	let lock = $derived(pending || busy)
	export function focusComposer() {
		if (visible && !lock) box?.focus({ preventScroll: true })
	}
	const earlier = $derived(draft.keepEarlier && draft.attempt && draft.text !== draft.attempt.text)
	let allow = $derived(
		!lock &&
			!chat.compacting &&
			!earlier &&
			stored !== undefined &&
			(draft.text.trim().length > 0 || (!running && fileIds.length > 0)) &&
			(running
				? !unavailable && !draft.queue.full
				: !!model && !full && !unsupportedProfile && !incompatible && !childStale && fileIds.length <= 16),
	)
	let alive = true
	let recovering = $state(false)
	let verification: AbortController | undefined
	let savedCount = $state(untrack(() => legacyCount(session, id)))
	let idle = $derived(
		!lock &&
			!watching &&
			!draft.text &&
			!chat.draft_attachments?.length &&
			!paused &&
			!operation &&
			!resume.stop &&
			last?.status !== 'awaiting_input' &&
			!full,
	)
	async function recoverOldDraft() {
		if (!savedCount || recovering || !idle) return
		const actor = session
		const prior = id
		const stable = () => alive && actor === session && !actor.signal.aborted && prior === id && idle
		recovering = true
		verification = new AbortController()
		const signal = AbortSignal.any([actor.signal, verification.signal, AbortSignal.timeout(30000)])
		try {
			const text = await recoverText(
				actor,
				prior,
				savedCount,
				() => record(actor, prior).queryFn({ signal }),
				stable,
			)
			if (!stable()) return
			if (!text) {
				savedCount = legacyCount(actor, prior)
				draft.failure = zh
					? '内容或状态已变化。请先核对当前会话。'
					: 'The draft or conversation changed. Check this conversation first.'
				return
			}
			draft.text = text
			dismissLegacy(actor, prior)
			savedCount = 0
			await tick()
			if (alive) fit()
		} catch {
			if (stable())
				draft.failure = zh
					? '暂时无法核对会话权限，旧草稿已保留。'
					: 'Could not verify access to this conversation. Your old draft is preserved.'
		} finally {
			recovering = false
			verification = undefined
		}
	}
	function ignoreOldDraft() {
		dismissLegacy(session, id)
		savedCount = 0
	}
	let connections = $derived([
		...(services.data?.connections ?? []),
		...(services.data?.shared_connections ?? []),
	])
	let cleanModel = $derived(
		connections.find((c) => c.id && c.kind === 'chat' && c.id === services.data?.cleanup),
	)
	let selectedCleaner = $derived(
		cleanModel?.id
			? {
					id: cleanModel.id,
					name: [cleanModel.name, cleanModel.model].filter(Boolean).join(' · ') || cleanModel.id,
					scope: JSON.stringify(cleanModel),
				}
			: undefined,
	)
	const tidy = new Tidier({
		read: () => draft.text,
		replace: (next) => {
			draft.text = next
			void tick().then(fit)
		},
		writable: () => alive && !session.signal.aborted && !lock,
		limit: () => (running ? 64000 : 12000),
		model: () => selectedCleaner,
		protocol: (target) => connections.find((c) => c.id === target && c.kind === 'transcription')?.protocol,
		request: async (text, expected_id, signal) => {
			const { data } = await tcyAiCleanup({
				client: session.client,
				body: { text, expected_id },
				signal: AbortSignal.any([signal, session.signal, AbortSignal.timeout(90000)]),
			})
			session.check()
			return data.text
		},
	})
	$effect(() => {
		const original = selectedCleaner?.scope
		return () => {
			if (untrack(() => selectedCleaner?.scope) !== original) tidy.changed()
		}
	})

	const recoveryHint = $props.id()
	let canCarry = $state(false)
	let composerEdited = false
	const plainDraft = $derived(
		visible && !lock && !running && !recovering && !paused && !chat.compacting && !fileIds.length,
	)
	$effect(() => {
		if (!plainDraft || !draft.text) return
		const owner = session
		const active = id
		const url = nav.url
		const value = transferable(owner, active)
		return guardDeparture(
			owner,
			url,
			active,
			value,
			() =>
				alive &&
				owner === session &&
				active === id &&
				plainDraft &&
				nav.url === url &&
				transferable(owner, active) === value,
			(value) => (canCarry = value),
		)
	})
	$effect(() => {
		if (draft.restored && draft.restored !== draft.text) draft.restored = ''
	})
	onMount(() => {
		if (draft.text) fit()
		if (initialDraft) consumed()
		if (!initialDraft && !draft.text && visible && nav.url.pathname === '/ai') {
			const owner = session
			const chatId = id
			const page = nav.url
			void takeRefresh(owner, chatId).then(async (text) => {
				if (
					!text ||
					!alive ||
					composerEdited ||
					!visible ||
					page !== nav.url ||
					session !== owner ||
					owner.signal.aborted ||
					chatId !== id ||
					draft.text ||
					draft.pending ||
					draft.attempt ||
					draft.queue.entries.length
				)
					return
				draft.text = draft.restored = text
				await tick()
				if (alive) fit()
			})
		}
	})
	onDestroy(() => {
		alive = false
		verification?.abort()
		tidy.reset()
	})
	function explain(error: unknown, stopping = false) {
		if (error instanceof Failure) {
			if (error.detail === 'mcp_selection_changed')
				return zh
					? '已选 MCP 配置有变。本次未发送，请重新勾选外接工具。'
					: 'A selected MCP server changed. Nothing sent. Select the affected tools again.'
			if (error.detail === 'ai_selection_changed')
				return zh
					? '模板或模型配置有变。本次未发送，请核对后发送。'
					: 'The profile or model changed. Nothing sent. Review your selection before sending.'
			if (error.status === 409 && stopping)
				return zh
					? '会话进度已变化，这次停止请求未生效。请查看最新回复。'
					: 'The conversation moved on. Nothing was stopped. Check the latest reply.'
			if (error.status === 409)
				return zh
					? '会话已更新，请确认最近的回复再操作。'
					: 'The conversation changed. Check the latest reply before continuing.'
			if (error.status === 429)
				return zh ? '当前任务较多，请稍后重试。' : 'Too many active requests. Try again in a moment.'
			if (error.detail === 'mcp_connection_unavailable')
				return zh
					? '外接工具已停用，请检查当前会话的 MCP 选择。'
					: 'An external server is unavailable. Check your MCP selection.'
			if (error.detail === 'search_required_unavailable')
				return zh
					? '当前连接无法搜索，请更改模型或本轮搜索要求。'
					: 'This connection cannot search. Change the model or search mode.'
			if (error.status === 422)
				return zh
					? '请检查模型是否支持图片，以及附件是否仍可读取。'
					: 'Check image support and attachment availability.'
			if (error.status === 400 || error.status === 403)
				return zh
					? '模型不可用，请检查模型设置或共享状态。'
					: 'Check the selected model and its sharing status.'
			if (error.status === 501)
				return zh
					? '此模板需要暂未接入的工具，请切换模板。'
					: 'This profile requires unavailable tools. Choose another profile.'
		}
		return zh
			? '尚未收到确认，请先核对会话。重试同一条消息不会重复发送。'
			: 'No confirmation. Check the conversation before retrying the same message.'
	}
	function dictate(words: string) {
		const next = draft.text && !/\s$/.test(draft.text) ? draft.text + ' ' + words : draft.text + words
		if (lock || next.length > (running ? 64000 : 12000)) return false
		tidy.append(draft.text, next)
		draft.text = next
		void tick().then(fit)
		return true
	}
	let shownVoice = draft.voiceRevision
	$effect(() => {
		const revision = draft.voiceRevision
		if (revision === shownVoice) return
		shownVoice = revision
		untrack(() => {
			tidy.edited()
			const text = draft.text
			void tick().then(() => {
				if (!alive || !box || draft.voiceRevision !== revision || draft.text !== text) return
				fit()
				showDraftEnd(box)
			})
		})
	})
	function trackComposer(node: HTMLTextAreaElement) {
		return retainComposerPosition(node, draft)
	}
	function fit() {
		if (!box) return
		box.style.height = 'auto'
		box.style.height = box.scrollHeight + 2 + 'px'
	}
	function openConfiguration(trigger: HTMLButtonElement) {
		configTrigger = trigger
		// Native focus placement needs the controls before showModal. Keep the
		// picker mounted on subsequent opens so the user's selection survives.
		if (!configReady) flushSync(() => (configReady = true))
		dialog?.showModal()
	}
	function restoreConfigurationFocus() {
		if (manager || dialog?.open) return
		const trigger = configTrigger
		configTrigger = undefined
		if (!alive || session.signal.aborted || !visible || lock || !trigger) return
		// Choosing a model or profile can remove the welcome or unavailable notice.
		const target = trigger.isConnected && !trigger.disabled ? trigger : profileButton
		if (target?.isConnected && !target.disabled) target.focus({ preventScroll: true })
		else focusComposer()
	}
	function closeManager() {
		manager = false
		void tick().then(() => {
			if (!alive || session.signal.aborted || lock || running || !dialog?.isConnected) return
			if (!dialog.open) dialog.showModal()
			managerButton?.focus({ preventScroll: true })
		})
	}
	function chooseProfile(item: AssistantProfile, temporary: boolean, version: number) {
		draft.preset = item.id ?? ''
		draft.profileRevision = version
		draft.applied = temporary ? item : undefined
		resetOverrides()
		void rememberProfile(session, id, item, temporary ? undefined : version)
	}
	function resetOverrides() {
		draft.releaseSelection()
		if (withoutTools) {
			draft.remotes = []
			draft.remoteStamps = []
		}
		draft.nextGroup = undefined
		draft.grant = undefined
		draft.nextSearch = undefined
		draft.connection = ''
	}
	function followAccount() {
		draft.preset = ''
		draft.profileRevision = undefined
		draft.applied = undefined
		stored = null
		resetOverrides()
		void saveChatProfile(session, id, null)
	}
	function rememberProfile(owner: Session, chatId: string, item: AssistantProfile, version?: number) {
		return saveChatProfile(
			owner,
			chatId,
			item.id && version !== undefined ? { id: item.id, revision: version } : null,
		)
	}
	function confirmMessage(request: string | undefined) {
		const attempt = draft.attempt
		if (!attempt || request !== attempt.token) return
		if (!draft.editedAfterSend && draft.text === attempt.text) {
			draft.text = draft.parked ?? ''
			draft.parked = undefined
			if (alive) void tick().then(fit)
		}
		draft.attempt = undefined
		draft.editedAfterSend = false
		draft.keepEarlier = false
		textGrant = undefined
		draft.failure = ''
		draft.nextSearch = undefined
		draft.nextGroup = undefined
		draft.grant = undefined
	}
	function stop() {
		const target = stopTarget(chat)
		if (target) return perform({ stop: target })
		if (id && !session.signal.aborted) {
			draft.failure = explain(new Failure(409), true)
			void refreshDraft(session, id)
		}
	}
	async function perform(command: Parameters<typeof issue>[2]) {
		const owner = session
		if (lock || owner.signal.aborted) return
		let active = id
		const sending = 'send' in command
		draft.pending = true
		draft.sending = sending
		draft.failure = ''
		try {
			if (ensureComplete) {
				const ready = await ensureComplete()
				if (!alive || owner !== session || owner.signal.aborted || id !== active) return
				if (!ready) {
					draft.failure = zh
						? '未能读取完整记录，本次操作未发出。请重试。'
						: 'The full conversation could not be loaded. The action was not sent. Try again.'
					return
				}
			}
			if (!active) {
				if (!('send' in command)) return
				const created = await begin()
				if (!created || owner.signal.aborted || owner !== session) return
				active = created
				if (draft.preset && profile)
					void rememberProfile(owner, active, profile, draft.applied ? undefined : draft.profileRevision)
			}
			if ('stop' in command && 'running' in command.stop) draft.queue.stop(command.stop.running.id)
			await issue(owner, active, command)
			if (owner.signal.aborted || owner !== session) return
			if ('send' in command) confirmMessage(command.send.request_id)
			if (alive) review?.close()
		} catch (e) {
			if (owner.signal.aborted || owner !== session) return
			draft.failure =
				!active && e instanceof Failure && e.status === 400
					? zh
						? '无法创建对话，请先检查会话数量是否已达上限。'
						: 'Could not start a chat. Check your conversation limit.'
					: explain(e, 'stop' in command)
			// The landing composer may have been promoted to a new route. Its
			// successor still needs the corrected catalog on a stale selection.
			if (e instanceof Failure) {
				if ([400, 403].includes(e.status) || e.detail === 'ai_selection_changed')
					void owner.cache.invalidateQueries({ queryKey: settings(owner).queryKey })
				if (e.detail === 'mcp_selection_changed' || e.detail === 'mcp_connection_unavailable')
					void owner.cache.invalidateQueries({ queryKey: ['arona', 'mcp'] })
			}
			if (active) void refreshDraft(session, active)
		} finally {
			if (sending && draft.attempt && !owner.signal.aborted) {
				draft.keepEarlier = draft.text !== draft.attempt.text
			}
			draft.sending = false
			draft.pending = false
		}
	}
	function startSummary() {
		if (!canCompact || lock || !model) return
		dialog?.close()
		void perform({ compact: model.id })
	}
	function restoreEarlier() {
		if (lock || !earlier || !draft.attempt) return
		draft.parked = draft.text
		draft.text = draft.attempt.text
		draft.editedAfterSend = false
		draft.keepEarlier = false
		tidy.reset()
		void tick().then(() => {
			fit()
			box?.focus()
		})
	}
	function keepNewer() {
		if (lock) return
		if (draft.parked !== undefined) {
			draft.text = draft.parked
			draft.parked = undefined
		}
		draft.attempt = undefined
		draft.editedAfterSend = false
		draft.keepEarlier = false
		draft.failure = ''
		tidy.reset()
		void tick().then(() => {
			fit()
			box?.focus()
		})
	}
	function choose(value: Start) {
		if (lock || draft.text || chat.turns?.length || !list.length) return
		draft.text = value.prompt[zh ? 0 : 1]
		box?.focus()
		void tick().then(() => {
			fit()
			box?.setSelectionRange(draft.text.length, draft.text.length)
		})
	}
	function submit() {
		if (!allow) return
		tidy.reset()
		const reads = previewIds.filter((id) => fileIds.includes(id))
		const onlyMetadata =
			!reads.length &&
			chat.draft_attachments?.length === fileIds.length &&
			!chat.draft_attachments?.some(isImage)
		const message = outgoing(draft.text, running ? 0 : fileIds.length, zh, onlyMetadata)
		if (running) {
			if (draft.queue.enqueue(id, running, message, deliver(session, id))) {
				draft.text = ''
				if (box) box.style.height = 'auto'
			}
			return
		}
		if (profile?.id) draft.bindSelection(profile.id, model!.id)
		const body = {
			...options,
			...context,
			search_mode: policy,
			enable_subagents: group,
			message,
			connection_id: model!.id,
			attachment_ids: fileIds,
			...(reads.length ? { read_text_attachment_ids: reads } : {}),
			...(group && grants ? { subagent_access: grants } : {}),
		}
		const headers = stamps
		// Preconditions change when a picker refreshes. They are never a
		// reason to run the same unconfirmed message under a new request ID.
		const request = JSON.stringify(body)
		const token = draft.attempt?.request === request ? draft.attempt.token : crypto.randomUUID()
		draft.attempt = { request, token, text: draft.text }
		draft.editedAfterSend = draft.parked !== undefined
		if (draft.parked !== undefined) {
			draft.text = draft.parked
			draft.parked = undefined
			void tick().then(fit)
		}
		const payload = { ...body, request_id: token }
		void perform({ send: payload, headers })
	}
	async function takeBack(item: Unconfirmed) {
		const actor = session,
			original = id
		const active = () => alive && actor === session && !actor.signal.aborted && original === id
		if (!active() || draft.text || lock || recovering || !idle) return
		recovering = true
		verification = new AbortController()
		const signal = AbortSignal.any([actor.signal, verification.signal, AbortSignal.timeout(12000)])
		try {
			const state = await record(actor, original).queryFn({ signal })
			if (!active()) return
			draft.queue.observe(state)
			if (!idle || !draft.queue.entries.includes(item)) {
				void refreshDraft(actor, original)
				return
			}
			tidy.reset()
			draft.text = item.message
			draft.queue.remove(item.request_id)
			await tick()
			if (active()) {
				fit()
				box?.focus()
			}
		} catch {
			if (active())
				draft.failure = zh
					? '未能核对送达记录。补充指令仍在队列里。'
					: 'Could not verify delivery. The instruction is still in the queue.'
		} finally {
			recovering = false
			verification = undefined
		}
	}
	function decide(decision: ReviewInputWritable['decision']) {
		const body: ReviewInputWritable = { turn_id: last?.id, decision }
		if (operation) {
			if (!openedProposal || openedProposal !== operation.id) return
			body.operation_id = openedProposal
		}
		if (decision === 'edit') body.arguments = edited
		void perform({ review: body })
	}
	function onKey(e: KeyboardEvent) {
		if (!running && !list.length) return
		if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || e.shiftKey || e.altKey) return
		if (matchMedia('(pointer:coarse)').matches && !e.ctrlKey && !e.metaKey) return
		e.preventDefault()
		submit()
	}
	function changeAccess(level: Level) {
		if (lock || !operation?.id || operation.id !== openedProposal || !editableGrant || !grant) return
		if (level !== 'read' && level !== 'write' && level !== 'admin') return
		const args = JSON.parse(operation.arguments ?? '')
		const value =
			level === grant.desired ? (operation.arguments ?? '') : JSON.stringify({ ...args, permission: level })
		accessEdit = { id: operation.id, arguments: value, level }
		edited = value
	}
	$effect(() => {
		const turn = watching,
			key = id,
			account = session
		lost = false
		if (!turn) return
		const compact = !!chat.compacting
		return untrack(() => observe(account, key, turn, compact, (value) => (lost = value)))
	})
	$effect(() => {
		const current = chat
		const sending = draft.pending
		untrack(() => {
			draft.queue.observe(current, !ensureComplete)
			// The server may have accepted the send before a proxy dropped its
			// response. A matching persisted receipt is enough to confirm it.
			const request = draft.attempt?.token
			if (
				!sending &&
				request &&
				!session.signal.aborted &&
				current.turns?.some((turn) => turn.request_id === request)
			)
				confirmMessage(request)
		})
	})
	$effect(() => {
		if (!operation || operation.id !== openedProposal) review?.close()
	})
</script>

{#if !chat.turns?.length}
	<Welcome
		{zh}
		busy={lock}
		drafting={!!draft.text || !!chat.draft_attachments?.length}
		enabled={!!list.length}
		configured={!!model}
		configure={openConfiguration}
		loaded={services.isSuccess}
		{choose}
		settings={() => nav.go('/user/settings/ai')}
		recent={!id ? recent : undefined}
	/>
{/if}
<div class="ar-draft">
	{@render attachments()}
	{#if chat.draft_attachments?.some((file) => !isImage(file))}
		<p class="ar-meta" data-arona-file-metadata>
			{localize(
				'aronaFiles.metadata',
				zh
					? '普通文件默认只向模型提供名称、类型、大小和用于操作的附件标识。'
					: 'By default, ordinary files share only their name, type, size and an attachment ID for actions.',
			)}
		</p>
	{/if}
	{#if readable.length}
		<fieldset class="ar-file-text" disabled={lock || !!running || !model}>
			<legend>
				{localize('aronaFiles.preview', zh ? '允许模型读取纯文本片段' : 'Let the model read a text excerpt')}
			</legend>
			<p class="ar-meta" id={recoveryHint + '-attachment-preview'}>
				{localize(
					'aronaFiles.previewNotice',
					zh
						? '勾选后，发送消息时会将所选附件的文本片段（每个最多 64 KB）提供给当前模型。'
						: 'When you send, the current model receives a text excerpt of up to 64 KB from each selected attachment.',
				)}
			</p>
			{#each readable as file (file.id)}
				<label>
					<input
						type="checkbox"
						checked={previewIds.includes(file.id!)}
						aria-describedby={recoveryHint + '-attachment-preview'}
						onchange={(event) => previewText(file.id!, event.currentTarget.checked)}
					/>
					<bdi>{file.name}</bdi>
				</label>
			{/each}
		</fieldset>
	{/if}

	{#if draft.restored && draft.restored === draft.text}
		<p class="ar-row ar-waiting" role="status" data-restored-text>
			{zh
				? '已恢复之前的草稿，尚未发送。请核对模型和权限。'
				: 'Draft restored. Check the model and permissions before sending.'}
		</p>
	{/if}
	<Steering
		{zh}
		{running}
		queue={draft.queue}
		disabled={lock || recovering}
		restore={idle ? takeBack : undefined}
	/>
	{#if savedCount && idle}
		<div class="ar-row ar-waiting" data-legacy-draft>
			<span>
				{zh
					? '此标签页留有旧版草稿，' + savedCount + ' 字。只取回文字，仍需手动发送。'
					: 'Old draft in this tab · ' + savedCount + ' characters. Text only. You choose when to send.'}
			</span>
			<button class="action" disabled={recovering} onclick={recoverOldDraft}>
				{recovering ? (zh ? '正在核对…' : 'Checking…') : zh ? '取回草稿' : 'Restore text'}
			</button>
			<button
				class="icon-key"
				disabled={recovering}
				onclick={ignoreOldDraft}
				aria-label={zh ? '本次登录不再提示' : 'Dismiss for this login'}
			>
				<X size={15} />
			</button>
		</div>
	{/if}
	{#if services.isError && !services.data}
		<div class="ar-warning" role="status">
			<span>{zh ? '无法加载模型设置。' : 'Could not load model settings.'}</span>
			{#if services.error instanceof Failure}
				<small>HTTP {services.error.status} · /api/v2/ai/settings</small>
			{/if}
		</div>
	{/if}
	{#if draft.failure && !review?.open}
		<div class="ar-warning" role="alert">
			{draft.failure}<button
				class="icon-key"
				onclick={() => (draft.failure = '')}
				aria-label={zh ? '关闭' : 'Dismiss'}
			>
				<X size={15} />
			</button>
		</div>
	{/if}
	{#if earlier || draft.parked !== undefined}
		<div class="ar-send-recovery">
			<small role="status">
				{earlier
					? zh
						? '上一条消息尚未确认。新草稿已保留。'
						: 'The earlier message is unconfirmed. Your newer draft is still here.'
					: zh
						? '正在编辑上一条消息，新草稿已暂存。'
						: 'Editing the earlier message. Your newer draft is saved here.'}
			</small>
			{#if earlier}
				<button class="action" disabled={lock} onclick={restoreEarlier}>
					{zh ? '恢复上一条消息' : 'Restore earlier message'}
				</button>
			{/if}
			<button class="action" disabled={lock} onclick={keepNewer}>
				{zh ? '放弃上一份本机草稿' : 'Discard earlier local draft'}
			</button>
		</div>
	{/if}
	{#if lost}
		<div role="status" class="ar-meta">
			{zh ? '正在重新连接，后台任务继续执行。' : 'Reconnecting. The run continues in the background.'}
		</div>
	{/if}
	{#if resume.message && !chat.compacting}
		<div class="ar-resume" role="status">{resume.message}</div>
	{/if}
	{#if boundary && !chat.compacting && !list.length && !services.isFetching}
		<div class="ar-row ar-waiting">
			<button class="action" disabled={lock} onclick={() => nav.go('/user/settings/ai')}>
				{zh ? '管理可用模型' : 'Manage available models'}
			</button>
		</div>
	{:else if resume.retry && !chat.compacting}
		<div class="ar-row ar-waiting">
			<span>
				{last?.status === 'stopped'
					? zh
						? '还有插话未处理。'
						: 'Follow-up instructions are pending.'
					: resume.recheck
						? zh
							? '原模型可用时可继续。'
							: 'Resume with the original model.'
						: zh
							? '模型响应中断，已完成的操作保留。'
							: 'The model response stopped. Completed changes remain.'}
			</span>
			<button class="action" disabled={lock} onclick={() => decide('retry')}>
				<RotateCw size={15} />{localize('sharing.retry', zh ? '重试' : 'Retry')}
			</button>
		</div>
	{/if}
	{#if chat.compacting}
		<div class="ar-row ar-waiting">
			<span role="status">
				{zh ? '正在压缩上下文' : 'Summarizing context'}
				{#if chat.compact_progress}
					· {chat.compact_progress.batch ?? '—'}/{chat.compact_progress.batches ?? '—'}
				{/if}
				{zh
					? '可以继续编辑，压缩完成后即可发送。'
					: 'You can keep editing and send after the summary is ready.'}
			</span>
			<button class="action" disabled={lock} onclick={stop}>
				<Square size={13} fill="currentColor" />{zh ? '停止压缩' : 'Stop'}
			</button>
		</div>
		{#if chat.compact_text}<small class="ar-compact-text">{chat.compact_text.slice(-200)}</small>{/if}
	{:else if chat.compact_error}
		<div class="ar-compact-failure" data-compact-failure>
			<div role="status">
				<strong>
					{compactFailure}
				</strong>
				<small>{zh ? '对话历史已保留。' : 'Conversation history is preserved.'}</small>
			</div>
			<div class="ar-line">
				{#if canCompact}
					<button class="action" disabled={lock || !model} onclick={startSummary}>
						<RotateCw size={15} />{zh ? '重试压缩' : 'Retry summary'}
					</button>
				{/if}
				<ReportButton {zh} snapshot={{ compact, failed: true }}>
					<strong>{compactFailure}</strong>
					{#if compact?.batch && compact.batches && compact.attempt}
						<small>
							{zh
								? `批次 ${compact.batch}/${compact.batches} · 第 ${compact.attempt}/2 次尝试`
								: `Batch ${compact.batch}/${compact.batches} · Attempt ${compact.attempt}/2`}
						</small>
					{/if}
					<small>
						{zh ? '输入' : 'Input'}
						{compactInput?.toLocaleString(zh ? 'zh-CN' : 'en') ?? notReported}
						· {zh ? '输出' : 'Output'}
						{compactOutput?.toLocaleString(zh ? 'zh-CN' : 'en') ?? notReported}
						{#if compact?.usage?.partial && (compactInput !== undefined || compactOutput !== undefined)}
							· {zh ? '部分请求已报告' : 'Partial totals'}
						{/if}
					</small>
					<small>{zh ? '停止原因' : 'Stop reason'} · {compactStop ?? notReported}</small>
				</ReportButton>
			</div>
		</div>
	{/if}
	{#if !chat.compacting && draft.text && (resume.stop || last?.status === 'awaiting_input' || operation || paused)}
		{#key last?.id}
			<details class="ar-held-draft">
				<summary>{zh ? '已保留未发送的草稿' : 'Unsent draft saved here'}</summary>
				<LimitDraft {zh} text={draft.text} />
			</details>
		{/key}
	{/if}
	{#if !chat.compacting && resume.stop}
		<div class="ar-row ar-waiting">
			<button class="action" disabled={lock} onclick={stop}>
				<Square size={13} fill="currentColor" />{zh ? '结束本回合并保留记录' : 'End turn and keep record'}
			</button>
		</div>
	{:else if !chat.compacting && last?.status === 'awaiting_input'}
		{#key last.id}
			<Clarify
				{zh}
				choices={last.result?.choices ?? []}
				{lock}
				onanswer={(answer) => perform({ review: { turn_id: last?.id, decision: 'answer', answer } })}
				onstop={stop}
			/>
		{/key}
	{:else if !chat.compacting && operation}
		<div class="ar-row ar-waiting ar-paused">
			<strong>{zh ? '等待你审核' : 'Needs review'} · {reviewTitle}</strong>
			{@render pausedActions()}
		</div>
	{:else if !chat.compacting && paused}
		{const budget = $derived(last?.result?.budget)}
		{const locale = $derived(zh ? 'zh-CN' : 'en')}
		<div class="ar-row ar-waiting ar-paused">
			<div role="status">
				<span><Pause size={15} />{zh ? '已达到本段预算上限' : 'Segment limit reached'}</span>
				{#if budget}
					<small class="ar-pause-usage" data-paused-budget>
						{#if budget.rounds != null && budget.round_limit}
							<span>
								{zh ? '模型请求' : 'Model requests'}
								{budget.rounds.toLocaleString(locale)}/{budget.round_limit.toLocaleString(locale)}
							</span>
						{/if}
						{#if budget.operations != null && budget.operation_limit}
							<span>
								{zh ? '工具操作' : 'Tool operations'}
								{budget.operations.toLocaleString(locale)}/{budget.operation_limit.toLocaleString(locale)}
							</span>
						{/if}
					</small>
				{/if}
			</div>
			{@render pausedActions()}
		</div>
	{:else if !chat.compacting && full}
		<div class="ar-row ar-waiting ar-limit-notice">
			<span>
				{zh
					? '已达到本会话的轮数上限。可以从较早的一轮分支，也可以新建对话。'
					: 'This conversation reached its turn limit. Branch from an earlier turn or start a new chat.'}
			</span>
			{#if list.length && (canCompact || chat.compact_error)}
				<button class="action" disabled={lock} onclick={(event) => openConfiguration(event.currentTarget)}>
					{zh ? '压缩与模型' : 'Summary and model'}
				</button>
			{/if}
			<button class="action" onclick={create}>{zh ? '新建对话' : 'New chat'}</button>
		</div>
		{#if draft.text}<LimitDraft {zh} text={draft.text} />{/if}
	{:else}
		{#if !chat.compacting && unavailable}
			<div class="ar-warning" role="status" data-profile-restricted>
				{zh
					? '原模板已不可用，请选择其他模板。'
					: 'This profile is no longer available. Choose another profile.'}
				<button class="action" disabled={lock} onclick={(event) => openConfiguration(event.currentTarget)}>
					{zh ? '重新选择模板' : 'Choose a profile'}
				</button>
			</div>
		{/if}
		{#if !chat.compacting && !running && !pending && (childStale || fileIds.length > 16)}
			<p class="ar-warning" role="status">
				{zh
					? '请打开模板，检查本轮子代理授权和附件数量。'
					: 'Open the profile to review child access and attachment count.'}
			</p>
		{:else if !chat.compacting && (incompatible || unsupportedProfile)}
			<p class="ar-warning">
				{policy === 'required' && !model?.search
					? zh
						? '本轮必须联网，请选择支持搜索的模型或调整本轮策略。'
						: 'This turn needs web search. Select a search-enabled model or change the search mode.'
					: incompatible
						? zh
							? '请选择能读取图片的模型，或移除图片。'
							: 'Choose an image model or remove the images.'
						: zh
							? '模板要求尚未接入的功能，请切换模板。'
							: 'This profile requires unavailable tools. Choose another profile.'}
			</p>
		{/if}
		{#if !chat.compacting && !running && (grants || wellness !== 'off' || context.project_id || (options.approval === 'unattended' && options.mode === 'write'))}
			<button
				class="ar-scope"
				disabled={lock || !list.length}
				onclick={(event) => openConfiguration(event.currentTarget)}
			>
				{#if grants}<strong data-child-indicator>
						{zh ? '子代理' : 'Subagents'} · MCP × {grants.mcp_server_ids.length} · {zh ? '图片' : 'Images'} × {grants
							.image_ids.length}
					</strong>{/if}
				{#if wellness !== 'off' && (profile?.id !== defaultChatProfile || draft.applied)}
					<span data-wellness-scope>
						{zh ? '休养生息' : 'Wellness'} · {wellnessWrite
							? zh
								? '读写'
								: 'Read & write'
							: zh
								? '只读'
								: 'Read only'}
					</span>
				{/if}
				{#if context.project_id}<span>{zh ? '当前项目' : 'Project'} #{context.project_id}</span>{/if}
				{#if options.approval === 'unattended' && options.mode === 'write'}
					<strong>
						{options.allow_delete
							? zh
								? '可直接修改和删除'
								: 'Edit and delete without review'
							: zh
								? '无需逐项审核'
								: 'Unattended writes'}
					</strong>
				{/if}
				<ChevronDown size={14} />
			</button>
		{/if}
		<TidyStatus {tidy} {zh} />
		<span hidden id={recoveryHint}>
			{zh
				? '刷新时尝试在本标签页短暂保留未发送的文字。'
				: 'On reload, this tab will try to keep the unsent text briefly.'}
		</span>
		<div class="ar-composer" data-voice-chat={visible && !lock && !chat.compacting ? id : undefined}>
			<textarea
				data-text-recovery={canCarry || undefined}
				aria-describedby={canCarry ? recoveryHint : undefined}
				rows="1"
				{@attach trackComposer}
				bind:this={box}
				bind:value={draft.text}
				maxlength={running ? 64000 : 12000}
				readonly={pending && !draft.sending}
				oninput={() => {
					composerEdited = true
					if (draft.sending) draft.editedAfterSend = true
					tidy.edited()
					fit()
				}}
				onkeydown={onKey}
				aria-label={running ? (zh ? '补充指令' : 'Add instruction') : zh ? '发送消息' : 'Message Arona'}
				placeholder={running
					? zh
						? '补充这次任务的要求…'
						: 'Add to the current request…'
					: !list.length && !services.isPending
						? zh
							? '先写下草稿，选好模型后再发送…'
							: 'Save a draft here. Select a model to send…'
						: zh
							? '告诉阿罗娜你想做什么…'
							: 'Message Arona…'}></textarea>
			<div class="ar-row">
				{#if visible && !chat.compacting}<Control
						{session}
						{nav}
						lang={zh ? 'zh-CN' : 'en'}
						ondictate={dictate}
						{tidy}
						disabled={lock}
					/>{/if}
				{#if !chat.compacting && !running}
					<AttachmentMenu {zh} disabled={lock} {pick} {drive} />
					{#if services.isPending}
						<small>{zh ? '加载模型…' : 'Loading models…'}</small>
					{:else if !list.length}
						<button class="action" onclick={() => services.refetch()} disabled={services.isFetching}>
							<RotateCw size={15} />{services.isError
								? zh
									? '重试加载模型'
									: 'Reload models'
								: zh
									? '暂无可用模型 · 刷新'
									: 'No model · Refresh'}
						</button>
					{:else}
						<button
							class="ar-profile"
							title={[profile?.name, model?.name].filter(Boolean).join(' · ')}
							bind:this={profileButton}
							disabled={lock}
							onclick={(event) => openConfiguration(event.currentTarget)}
							aria-label={zh ? '选择模板和模型' : 'Choose profile and model'}
						>
							<strong>{profile?.name || (zh ? '选择模板' : 'Choose profile')}</strong><span>
								{options.mcp_server_ids.length
									? 'MCP × ' + options.mcp_server_ids.length + ' · '
									: ''}{policy === 'required'
									? zh
										? '联网 · '
										: 'Web · '
									: policy === 'off' && model?.search
										? zh
											? '不联网 · '
											: 'Web off · '
										: ''}{model?.name || (zh ? '选择模型' : 'Choose model')}
							</span><ChevronDown size={14} />
						</button>
					{/if}
				{:else if running}
					<small role="status">
						{last?.result?.stage === 'compacting'
							? zh
								? '正在压缩'
								: 'Summarizing'
							: zh
								? '执行中'
								: 'Working'}
					</small>
					<button
						class="icon-key ar-stop"
						disabled={lock}
						onclick={stop}
						title={zh ? '停止执行' : 'Stop'}
						aria-label={zh ? '停止执行' : 'Stop'}
					>
						<Square size={13} fill="currentColor" />
					</button>
				{/if}
				{#if chat.compacting || running || list.length}
					<button
						class="ar-send"
						disabled={!allow}
						onclick={submit}
						title={running ? (zh ? '插话' : 'Steer') : zh ? '发送' : 'Send'}
						aria-label={running ? (zh ? '插话' : 'Steer') : zh ? '发送' : 'Send'}
					>
						{#if pending}<span class="ar-pulse" aria-hidden="true"></span>{:else}<ArrowUp size={19} />{/if}
					</button>
				{/if}
			</div>
		</div>
	{/if}
</div>
{#snippet pausedActions()}
	<div class="ar-paused-actions">
		<button class="action" disabled={lock} onclick={stop}>
			{zh ? '结束本回合' : 'End turn'}
		</button>
		{#if operation}
			<button
				class="action solid"
				disabled={lock}
				onclick={() => {
					openedProposal = operation?.id
					edited = operation?.arguments ?? ''
					review?.showModal()
				}}
			>
				{zh ? '查看变更' : 'Review changes'}
			</button>
		{:else}
			<button class="action solid" disabled={lock} onclick={() => decide('continue')}>
				{zh ? '继续执行' : 'Continue'}
			</button>
		{/if}
	</div>
{/snippet}
{#snippet configuration()}
	<header class="ar-line">
		<strong>{zh ? '本次对话' : 'This conversation'}</strong>
		<button
			class="icon-key"
			onclick={() => dialog?.close()}
			aria-label={localize('misc.close', zh ? '关闭' : 'Close')}
		>
			<X size={19} />
		</button>
	</header>
	<label>
		{zh ? '工作模板' : 'Profile'}
		<select
			value={draft.applied ? '' : (profile?.id ?? '')}
			disabled={stored === undefined || !services.data}
			onchange={(e) => {
				const item = choices.find((choice) => choice.id === e.currentTarget.value)
				if (item) chooseProfile(item, false, revision)
			}}
		>
			{#if draft.applied || !profile?.id}<option value="" disabled>
					{profile?.name || (zh ? '选择模板' : 'Choose profile')}
				</option>{/if}
			{#each choices as item (item.id)}<option value={item.id}>{item.name}</option>{/each}
		</select>
	</label>
	{#if draft.preset || stored || draft.connection}
		<button
			class="action"
			disabled={lock || stored === undefined}
			data-follow-account
			onclick={followAccount}
		>
			{zh ? '恢复账号默认模板和模型' : 'Use account profile and model'}
		</button>
	{/if}
	{#if profile?.options?.mcp_server_ids?.length}
		<p data-mcp-legacy>
			{zh
				? '已忽略旧模板中的 MCP 连接。仅使用你在当前对话勾选的连接。'
				: 'Saved MCP selections are ignored. Only connections you select in this chat will be used.'}
		</p>
	{/if}
	<button
		class="action"
		bind:this={managerButton}
		data-scenarios
		onclick={() => {
			manager = true
			dialog?.close()
		}}
	>
		{zh ? '场景、权限与偏好…' : 'Scenarios, permissions and preferences…'}
	</button>
	{#if conversationOnly}
		<p>
			{zh
				? '只处理对话和你发送的附件，不调用工作区工具、MCP、联网搜索或子代理。'
				: 'Use only the conversation and attachments you send. No workspace tools, MCP, web search or subagents.'}
		</p>
	{:else if profile?.id === defaultChatProfile && !draft.applied}
		<p>
			{zh
				? '可直接读写和删除你有权操作的项目、任务、笔记、星图及休养生息记录。MCP 连接需要单独选择。'
				: 'Can edit or delete accessible projects, tasks, notes, Compass and wellness entries without review. Pick MCP connections separately.'}
		</p>
	{:else if profile}
		<p>
			{options.mode !== 'write'
				? zh
					? '只查询和建议，不修改数据。'
					: 'Read and propose changes only.'
				: options.approval === 'review'
					? zh
						? '每次修改前都需要你确认。'
						: 'Review each proposed change.'
					: options.approval === 'unattended'
						? zh
							? '自动执行模板允许的操作，不再逐项询问。'
							: 'Allowed changes run without review.'
						: options.approval === 'auto'
							? zh
								? '普通修改自动执行，删除和通知需确认。'
								: 'Ordinary edits run automatically. Review deletions and notifications.'
							: zh
								? '普通修改自动执行，批量、删除和通知需确认。'
								: 'Review batches, deletions and notifications.'}
		</p>
	{/if}
	{#if wellness !== 'off'}
		<p>
			{zh
				? '休养生息仅限本人记录和复盘，餐饮打卡沿用已有分享范围。'
				: 'Wellness is limited to your own logs and reviews. Your sharing settings apply to meals and water.'}
			{#if wellnessWrite && options.approval !== 'unattended'}
				{zh ? '每次打卡变更均需确认。' : 'Review each log change before saving.'}
			{/if}
		</p>
	{/if}
	{#if options.mode === 'write' && options.write_project_ids?.length}
		<p>{zh ? '只允许修改项目' : 'Changes restricted to projects'} {options.write_project_ids.join(', ')}</p>
	{/if}
	<label>
		{zh ? '模型连接' : 'Model'}
		<select
			value={model?.id ?? ''}
			onchange={(e) => {
				draft.connection = e.currentTarget.value
				draft.grant = undefined
			}}
		>
			<option disabled value="">{zh ? '请选择模型' : 'Choose a model'}</option>
			{#each list as item (item.id)}
				<option value={item.id}>
					{item.name}{item.model && item.model !== item.name ? ' · ' + item.model : ''}{item.shared
						? ' · ' + item.shared
						: ''}
				</option>
			{/each}
		</select>
	</label>
	{#if model}
		<p>
			{model.shared ? (zh ? '共享者 ' : 'Shared by ') + model.shared + ' · ' : ''}{model.images
				? zh
					? '支持文字和图片'
					: 'Text and images'
				: zh
					? '仅支持文字'
					: 'Text only'}
		</p>
	{/if}
	{#if !withoutTools}<McpPicker
			bind:this={external}
			{session}
			{zh}
			selected={draft.remotes}
			stamps={draft.remoteStamps}
			change={(ids, source) => {
				draft.remoteStamps = chooseRemotes(draft.remoteStamps, ids, source)
				draft.remotes = ids
			}}
			settings={() => {
				dialog?.close()
				nav.go('/user/settings/ai?tab=mcp')
			}}
		/>
		<label class="ar-delegate">
			<input
				type="checkbox"
				data-delegate
				checked={group}
				onchange={(e) => {
					draft.nextGroup = e.currentTarget.checked
					draft.grant = undefined
				}}
			/>
			{zh ? '本轮允许并行子代理（实验）' : 'Allow subagents this turn (experimental)'}
		</label>
		{#if group || draft.grant}
			{#if ensureComplete && model?.images}
				<button class="action" disabled={lock} onclick={ensureComplete}>
					{zh ? '读取全部历史图片' : 'Load all historic images'}
				</button>
			{/if}
			<DelegateAccess
				{session}
				{zh}
				vision={!!model?.images}
				images={childImages}
				stamps={draft.remoteStamps}
				stamp={childStamp}
				grant={draft.grant}
				disabled={lock}
				stale={childStale}
				drafts={sentIds(chat)}
				change={(value) => (draft.grant = value)}
			/>
		{/if}
		{#if model?.search || policy === 'required'}
			<label>
				{zh ? '本轮联网搜索' : 'Web search this turn'}
				<select
					data-search-mode
					value={policy}
					onchange={(e) => (draft.nextSearch = e.currentTarget.value as AssistantOptions['search_mode'])}
				>
					<option value="off">{zh ? '关闭' : 'Off'}</option>
					<option value="auto">{zh ? '由模型按需搜索' : 'Let the model decide'}</option>
					<option value="required" disabled={!model?.search}>
						{zh ? '必须先联网搜索' : 'Require search before answering'}
					</option>
				</select>
			</label>
			<p>
				{model?.search ?? (zh ? '此模型未配置联网搜索。' : 'Search is not configured.')}{zh
					? ' · 搜索词会交给服务商。涉及隐私时请关闭。本轮发送后恢复模板设置。'
					: ' · Queries go to the provider. Turn off for private requests. Resets to your profile after sending.'}
			</p>
		{/if}
	{/if}
	<p>
		{zh
			? '发送后，支持图片的模型可查看图片。UTF-8 文本和 JSON 最多提供前 64,000 字节，其他文件只提供文件信息。'
			: 'Vision models can see sent images. UTF-8 text and JSON may include up to 64,000 bytes. Other files provide metadata only.'}
	</p>
	{#if chat.compact_error && !chat.compacting}
		<p class="ar-warning">
			{compactFailure}
			{zh ? '原始消息和附件已保留。' : 'Existing records are preserved.'}
		</p>
	{/if}
	{#if chat.compact_progress && !chat.compact_error}<ReportButton
			{zh}
			snapshot={{ compact: chat.compact_progress, failed: !!chat.compact_error }}
		/>{/if}
	{#if canCompact}
		<details>
			<summary>{zh ? '压缩对话上下文' : 'Compact conversation'}</summary>
			<p>
				{zh
					? '使用所选模型总结现有消息，后续请求可以使用摘要。保留完整历史记录与附件。'
					: 'Use this model to summarize prior messages for future requests. The original conversation and files stay intact.'}
			</p>
			<button class="action ar-compact" disabled={lock || !model} onclick={startSummary}>
				{zh ? '开始压缩' : 'Start summary'}
			</button>
		</details>
	{/if}
	<div class="ar-line">
		<button class="action" disabled={services.isFetching} onclick={() => services.refetch()}>
			<RotateCw size={15} />{zh ? '刷新列表' : 'Refresh'}
		</button>
		<button class="action solid" onclick={() => dialog?.close()}>
			<Check size={16} />{zh ? '完成' : 'Done'}
		</button>
	</div>
{/snippet}
<dialog
	class="ar-modal ar-config"
	bind:this={dialog}
	aria-label={zh ? '模板与模型' : 'Profile and model'}
	onclose={restoreConfigurationFocus}
	oncancel={(event) => {
		if (external?.dismiss()) event.preventDefault()
	}}
>
	{#if configReady || draft.remotes.length || draft.grant}
		{@render configuration()}
	{/if}
</dialog>
<dialog
	class="ar-modal ar-config ar-operation"
	bind:this={review}
	aria-label={zh ? '审核变更' : 'Review changes'}
>
	{#if operation}
		<header class="ar-line">
			<strong>{reviewTitle}</strong>
			<button
				class="icon-key"
				onclick={() => review?.close()}
				aria-label={localize('misc.close', zh ? '关闭' : 'Close')}
			>
				<X size={19} />
			</button>
		</header>
		{#if draft.failure}<div class="ar-warning" role="alert">{draft.failure}</div>{/if}
		{#if resume.recheck}<div class="ar-resume">{resume.message}</div>{/if}
		<!-- Fetch only for a pending operation. Keep every decision inside
             the successfully loaded preview, including on a failed retry. -->
		<Deferred
			title={zh ? '审核变更' : 'Review changes'}
			lang={zh ? 'zh-CN' : 'en'}
			load={(manual) =>
				openView('conversations/ReviewProposal', () => import('./ReviewProposal.svelte'), manual)}
		>
			{#snippet children(module)}
				<module.default
					{session}
					{chat}
					{operation}
					{zh}
					{lock}
					{board}
					{rename}
					{deletion}
					grant={!!grant}
					accessDraft={accessEdit && accessEdit.id === operation.id && accessEdit.arguments === edited
						? accessEdit.level
						: undefined}
					onaccess={editableGrant ? changeAccess : undefined}
					{decide}
					recheck={!!resume.recheck}
					bind:edited
				/>
			{/snippet}
		</Deferred>
	{/if}
</dialog>

{#if manager}
	{#await openView('conversations/ScenarioEditor', () => import('./ScenarioEditor.svelte'))}
		<p class="ar-meta" role="status">{zh ? '正在读取模板…' : 'Loading scenarios…'}</p>
	{:then module}
		<module.default
			{session}
			{zh}
			{nav}
			active={{
				...profile,
				options: { ...options, connection_id: draft.connection || options.connection_id || '' },
			}}
			onapply={chooseProfile}
			onclose={closeManager}
		/>
	{:catch}
		<button class="action" onclick={closeManager}>
			{zh ? '加载失败，返回对话' : 'Could not load. Back to conversation'}
		</button>
	{/await}
{/if}

<style>
	.ar-file-text {
		min-width: 0;
		margin: 0;
		padding: 6px 10px;
		border: 1px solid var(--line);
		overflow-wrap: anywhere;
	}
	.ar-file-text label {
		display: flex;
		gap: 8px;
		align-items: center;
		min-height: 36px;
	}
	.ar-file-text input {
		flex: none;
	}
	.ar-held-draft summary {
		cursor: pointer;
		padding: 0.55rem 0.75rem;
		font-size: 0.9rem;
		overflow-wrap: anywhere;
	}
	.ar-held-draft[open] {
		margin-block-end: 4px;
	}
	.ar-paused {
		flex-wrap: wrap;
		row-gap: 4px;
	}
	.ar-paused-actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		margin-inline-start: auto;
		gap: 4px 8px;
	}
	.ar-pause-usage {
		display: flex;
		flex-wrap: wrap;
		column-gap: 8px;
	}
	.ar-send-recovery {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 8px;
		padding: 6px 12px;
	}
	.ar-send-recovery small {
		flex: 1 1 100%;
	}
</style>
