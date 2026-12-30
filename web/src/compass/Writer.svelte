<script module lang="ts">
	import type { Session } from '../core/session'

	type TitleSelection = { start: number; end: number; direction: 'forward' | 'backward' | 'none' }
	const createdEntry = new WeakMap<
		Session,
		{ id: number; revision: number; expires: number; selection?: TitleSelection }
	>()
</script>

<script lang="ts">
	import { onMount, onDestroy, tick, untrack } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { BookOpen, Save, Pin, PinOff, Eye, PenLine, Trash2, X } from '@lucide/svelte'
	import {
		can,
		denied,
		kindName,
		themes,
		entryURL,
		library,
		envelope,
		problem,
		fields,
		writing,
		type SectionContext,
		type Entry,
		type Space,
	} from './model'
	import {
		COMPASS_KINDS,
		COMPASS_ENTRY_THEMES,
		COMPASS_LIMITS,
		isCompassKind,
		runeLength,
		utf8Bytes,
	} from './constants'
	import {
		compassDraftKey,
		loadCompassDraft,
		saveCompassDraft,
		clearCompassDraft,
		changedCompassDraftFields,
		emptyCompassDraftFields,
		type CompassDraftFields,
	} from './drafts'
	import { draftLease, identity, localCompassKey, readCompassStorage } from './storage'
	import { compassImageIds } from './images'
	import { size } from '../drive/model'
	import {
		creationKey,
		creationTimeRemaining,
		startCreationWindow,
		type CreationWindow,
	} from '../core/creation'
	import { entryQuery, publishEntry, saveEntry, teamAuthor, type EntryWrite } from './api'
	import { authorOnly, sameAudience, type AudienceChoice } from './audience'
	import { prepareCompassHtml } from './readerHtml'
	import { sanitizeCompass } from './sanitizeCompass'
	import Writing from './Writing.svelte'
	import EntryAudience from './EntryAudience.svelte'
	import Article from './Article.svelte'
	import Modal from '../drive/Modal.svelte'
	let { lang, session, nav, verifyAccess, space, item }: SectionContext & { space?: Space; item?: Entry } =
		$props()
	const detailId = $props.id()
	const sid = untrack(() => space!.id)
	const original = untrack(() => item)
	const id = original?.id ?? 0
	const kind = untrack(() => nav.url.searchParams.get('kind'))
	const key = untrack(() => localCompassKey(session, compassDraftKey(identity(session), sid, id)))
	const current = untrack(() => draftLease(session))
	let last = readCompassStorage(key)
	const owned = () => current() && readCompassStorage(key) === last
	const recovered = loadCompassDraft(key, sid, id)
	let zh = $derived(lang === 'zh-CN')
	const life = new AbortController()
	let base = $state.raw(original)
	let form = $state<CompassDraftFields>(
		recovered?.fields ??
			(original ? writing(original) : emptyCompassDraftFields(isCompassKind(kind) ? kind : 'note')),
	)
	let version = $state(recovered?.baseRevision ?? original?.revision ?? 0)
	let audienceDraft = $state.raw<AudienceChoice | undefined>(recovered?.audience)
	let editKey = $state(0),
		working = $state(false),
		busy = $state(false),
		preview = $state(false),
		confirming = $state(false),
		orphan = $state(false),
		showMeta = $state(false),
		checkedTitle = $state(false)
	let leaveFor = $state('')
	let leaveChoice = $state<HTMLButtonElement>()
	let titleInput = $state<HTMLInputElement>()
	let subtitleInput = $state<HTMLInputElement>()
	let categoryInput = $state<HTMLInputElement>()
	let quoteInput = $state<HTMLTextAreaElement>()
	let tagInput = $state<HTMLInputElement>()
	let tagProblem = $state<HTMLElement>()
	let tag = $state(''),
		tagIssue = $state(''),
		tagAnnouncement = $state(''),
		error = $state(''),
		notice = $state(''),
		stored = $state<'edited' | 'memory' | 'stored' | 'restored' | 'clean'>(recovered ? 'restored' : 'clean')
	let savedRevision = $state(0)
	let accessUnverified = $state(false)
	let checkingAccess = $state(false)
	let checkingSave = $state(false)
	let uncertain:
		| { revision: number; fields: CompassDraftFields; state: Entry['state']; audience?: AudienceChoice }
		| undefined
	type CreationAttempt = CreationWindow & {
		key: string
		fields: CompassDraftFields
		body: EntryWrite
	}
	let creation = $state.raw<CreationAttempt>()
	let creationStatus = $state(recovered?.creation)
	let creationExpired = $state(false)
	let creatingSeparate = $state(false)
	let bypass = false
	let composingTag = false
	const tagSeparator = /[,，、]/

	let remote = $derived(base && item && base.revision > item.revision ? base : item)
	let canChangeAudience = $derived(!!space?.team_id && (!id || orphan || !!remote?.can_manage_audience))
	let savedAudience = $derived(remote?.restricted ? remote.audience : null)
	let workingAudience = $derived(
		audienceDraft !== undefined
			? audienceDraft
			: (savedAudience ?? (remote?.restricted ? authorOnly() : null)),
	)
	let audienceChanged = $derived(audienceDraft !== undefined && !sameAudience(audienceDraft, savedAudience))
	let audienceUnavailable = $derived(audienceChanged && !canChangeAudience)
	let blocked = $derived(
		accessUnverified || !can(space?.max_permission ?? 0).write || (!!item && !can(item.max_permission).write),
	)
	let stale = $derived(!!remote && remote.revision !== version)
	let comparing = $derived(!!remote && stale && !busy && !blocked)
	let anotherAuthor = $derived(comparing && remote?.updated_by_id !== session.user.id)
	const author = createQuery(() =>
		teamAuthor(session, anotherAuthor ? (space?.team_id ?? 0) : 0, remote?.updated_by_id ?? 0),
	)
	let attribution = $derived(
		!anotherAuthor
			? zh
				? '由你保存'
				: 'Saved by you'
			: author.isSuccess && author.data
				? zh
					? `由 ${author.data} 保存`
					: `Saved by ${author.data}`
				: zh
					? '由另一位作者保存'
					: 'Saved by another author',
	)
	let changes = $derived(
		changedCompassDraftFields(
			form,
			remote ? writing(remote) : emptyCompassDraftFields(isCompassKind(kind) ? kind : 'note'),
		).filter((k) => !id || k !== 'pinned'),
	)
	let dirty = $derived(!!changes.length || audienceChanged)
	let bodyBytes = $derived(utf8Bytes(form.content))
	let photos = $derived(compassImageIds(form.content).length)
	let quoteIssue = $derived(overrun(runeLength(form.quote), COMPASS_LIMITS.quote))
	let categoryIssue = $derived(overrun(runeLength(form.category), COMPASS_LIMITS.category))
	let invalidTags = $derived(
		form.tags.length > COMPASS_LIMITS.tags || form.tags.some((t) => runeLength(t) > COMPASS_LIMITS.tag),
	)
	const categoryNote = detailId + '-category-note'
	const quoteNote = detailId + '-quote-note'
	const tagNote = detailId + '-tag-note'
	const titleNote = detailId + '-title-note'
	const subtitleNote = detailId + '-subtitle-note'
	let titleCount = $derived(runeLength(form.title.trim()))
	let subtitleCount = $derived(runeLength(form.subtitle))
	let titleIssue = $derived(
		checkedTitle && !titleCount
			? zh
				? '请填写条目标题后再保存。'
				: 'Give this entry a title before saving.'
			: overrun(titleCount, COMPASS_LIMITS.entryTitle),
	)
	let subtitleIssue = $derived(overrun(subtitleCount, COMPASS_LIMITS.subtitle))
	let invalidBody = $derived(bodyBytes > COMPASS_LIMITS.contentBytes || photos > 100)
	let ready = $derived(
		!working &&
			!busy &&
			!blocked &&
			!stale &&
			!invalidBody &&
			!audienceUnavailable &&
			(dirty || !!tag.trim()),
	)
	let checkingCreation = $derived(!!creationStatus && (!id || orphan))
	let retryCreation = $derived(
		creationStatus === 'unconfirmed' &&
			!!creation &&
			!creationExpired &&
			!tag.trim() &&
			sameAudience(creation.body.audience, workingAudience ?? undefined) &&
			!changedCompassDraftFields(creation.fields, form).length,
	)
	$effect(() => {
		const attempt = creation
		if (!attempt || creationStatus !== 'unconfirmed') return
		const time = creationTimeRemaining(attempt)
		creationExpired = time <= 0
		if (time <= 0) return
		const timer = setTimeout(() => (creationExpired = true), time)
		return () => clearTimeout(timer)
	})
	function overrun(count: number, limit: number) {
		const excess = count - limit
		if (excess <= 0) return ''
		return zh
			? `超过 ${limit} 字的限制，多出 ${excess} 字。`
			: `${excess} ${excess === 1 ? 'character' : 'characters'} over the limit of ${limit}.`
	}
	let labels = $derived({
		clean:
			savedRevision && savedRevision === version
				? zh
					? '已保存 · 修订 ' + savedRevision
					: 'Saved · revision ' + savedRevision
				: zh
					? '没有未保存的更改'
					: 'No pending changes',
		edited: zh ? '有未保存的更改' : 'Unsaved changes',
		memory: zh ? '无法保存本机草稿，请勿关闭页面' : 'Draft not stored. Keep this page open.',
		stored: zh ? '草稿已存于本机' : 'Draft saved on this device',
		restored: zh ? '已恢复本机草稿' : 'Local draft restored',
	})
	function store() {
		if (!dirty || blocked || session.signal.aborted || life.signal.aborted || bypass) return false
		if (!owned()) {
			stored = 'memory'
			return false
		}
		const ok = saveCompassDraft(key, {
			v: 1,
			spaceId: sid,
			entryId: id,
			baseRevision: version,
			savedAt: new Date().toISOString(),
			fields: form,
			...(audienceDraft === undefined ? {} : { audience: audienceDraft }),
			...(creationStatus ? { creation: creationStatus } : {}),
		})
		if (ok) last = readCompassStorage(key)
		stored = ok ? 'stored' : 'memory'
		return ok
	}
	let first = true
	$effect(() => {
		void changes
		void audienceDraft
		if (first) {
			first = false
			if (recovered) return
		}
		if (!dirty || blocked || stale) {
			if (!dirty && !stale && !blocked) {
				stored = 'clean'
				if (last !== null) dispose()
			}
			return
		}
		stored = 'edited'
		const timer = setTimeout(store, 800)
		return () => clearTimeout(timer)
	})
	function addTags() {
		if (composingTag) return false
		const next = [...form.tags]
		const rejected: string[] = []
		let issue = ''
		for (const part of tag.split(tagSeparator)) {
			const name = part
				.replace(/^[#\s]+/, '')
				.replace(/\s+/g, ' ')
				.trim()
			if (!name) continue
			const key = name.toLocaleLowerCase()
			if (next.some((current) => current.toLocaleLowerCase() === key)) {
				tagAnnouncement = zh ? `已包含「${name}」。` : `“${name}” is already here.`
			} else if (next.length >= COMPASS_LIMITS.tags) {
				issue = zh
					? `每篇条目最多有 ${COMPASS_LIMITS.tags} 个标签。`
					: `An entry can have up to ${COMPASS_LIMITS.tags} tags.`
				rejected.push(name)
			} else if (runeLength(name) > COMPASS_LIMITS.tag) {
				issue = zh
					? `每个标签最多 ${COMPASS_LIMITS.tag} 字。`
					: `A tag can be at most ${COMPASS_LIMITS.tag} characters.`
				rejected.push(name)
			} else {
				next.push(name)
				tagAnnouncement = zh ? `已添加标签「${name}」。` : `Added tag ${name}.`
			}
		}
		if (next.length !== form.tags.length) form.tags = next
		tag = rejected.join('、')
		tagIssue = issue
		return !issue
	}
	function commitTagInput() {
		if (!addTags()) void tick().then(() => tagProblem?.scrollIntoView({ block: 'center' }))
	}
	function editTag(event: Event & { currentTarget: HTMLInputElement }) {
		tag = event.currentTarget.value
		tagIssue = ''
		if (
			!composingTag &&
			event instanceof InputEvent &&
			!event.isComposing &&
			(tagSeparator.test(event.data ?? '') ||
				(event.inputType === 'insertFromPaste' && tagSeparator.test(tag)))
		)
			commitTagInput()
	}
	function finishTagComposition(event: CompositionEvent & { currentTarget: HTMLInputElement }) {
		composingTag = false
		tag = event.currentTarget.value
		if (tagSeparator.test(tag)) commitTagInput()
	}
	function removeTag(position: number) {
		const [name] = form.tags.splice(position, 1)
		tagIssue = ''
		tagAnnouncement = zh ? `已移除标签「${name}」。` : `Removed tag ${name}.`
		tagInput?.focus()
	}
	function tagKey(event: KeyboardEvent) {
		if (composingTag || event.isComposing) return
		if (event.key === 'Enter' || (event.key.length === 1 && tagSeparator.test(event.key))) {
			event.preventDefault()
			commitTagInput()
		} else if (event.key === 'Backspace' && !tag && form.tags.length) {
			event.preventDefault()
			removeTag(form.tags.length - 1)
		}
	}
	function dispose() {
		if (owned()) {
			clearCompassDraft(key)
			last = null
		}
	}
	async function reset() {
		if (!remote && !confirming) return
		dispose()
		uncertain = undefined
		creation = undefined
		creationStatus = undefined
		base = remote
		version = remote?.revision ?? 0
		form = remote ? writing(remote) : emptyCompassDraftFields(isCompassKind(kind) ? kind : 'note')
		audienceDraft = undefined
		editKey++
		tag = ''
		tagIssue = ''
		tagAnnouncement = ''
		error = ''
		notice = ''
		confirming = false
		stored = 'clean'
		await tick()
		titleInput?.focus()
	}
	async function keep() {
		if (!remote) return
		uncertain = undefined
		base = remote
		version = remote.revision
		form.pinned = remote.pinned
		error = ''
		notice = zh ? '请检查草稿，确认后再保存。' : 'Review this draft before saving.'
		await tick()
		titleInput?.focus()
	}
	function changeAudience(next: AudienceChoice) {
		audienceDraft = !orphan && sameAudience(next, savedAudience) ? undefined : next
	}
	async function restoreFromTrash() {
		if (busy || blocked || remote?.state !== 'trashed') return
		const source = remote
		const retainDraft = dirty
		busy = true
		error = ''
		try {
			const next = await saveEntry(
				session,
				sid,
				envelope(source, { state: 'active' }),
				life.signal,
				source.id,
			)
			if (life.signal.aborted) return
			base = next
			if (!retainDraft) {
				version = next.revision
				form = writing(next)
			}
		} catch (e) {
			if (life.signal.aborted) return
			error = problem(e, zh)
			if (denied(e)) await checkWritingAccess()
			if ((e as { status?: number })?.status === 409)
				void session.cache.invalidateQueries({ queryKey: entryQuery(session, source.id).queryKey })
		} finally {
			busy = false
		}
		await tick()
		titleInput?.focus()
	}
	async function checkWritingAccess() {
		if (checkingAccess || life.signal.aborted || session.signal.aborted) return
		accessUnverified = true
		checkingAccess = true
		try {
			// Check the space first. A deleted entry can still be saved as a new entry in an accessible space.
			const readable = await verifyAccess(sid)
			if (readable && !life.signal.aborted && !session.signal.aborted) accessUnverified = false
		} finally {
			checkingAccess = false
		}
	}
	async function considerLeaving(target: string) {
		if (working || busy || life.signal.aborted || session.signal.aborted) return
		if (!dirty) return nav.go(target)
		leaveFor = target
		await tick()
		leaveChoice?.focus()
	}
	function leave(discard: boolean) {
		const target = leaveFor
		if (!target || working || busy || life.signal.aborted || session.signal.aborted) return
		if (discard) dispose()
		else if (!store()) return
		leaveFor = ''
		bypass = true
		nav.go(target)
		bypass = false
	}
	async function verifySave(target: number) {
		const attempt = uncertain
		if (!attempt) return true
		checkingSave = true
		try {
			const fresh = await entryQuery(session, target).queryFn({ signal: life.signal })
			if (life.signal.aborted || session.signal.aborted) return false
			if (!can(fresh.max_permission).write) {
				await verifyAccess(sid, target)
				return false
			}
			uncertain = undefined
			if (fresh.revision === attempt.revision) return true
			base = fresh
			if (
				fresh.revision === attempt.revision + 1 &&
				fresh.state === attempt.state &&
				fresh.updated_by_id === session.user.id &&
				!changedCompassDraftFields(attempt.fields, writing(fresh)).length &&
				(attempt.audience === undefined ||
					sameAudience(attempt.audience, fresh.restricted ? fresh.audience : null))
			) {
				await publishEntry(session, fresh, life.signal, true)
				version = fresh.revision
				savedRevision = fresh.revision
				error = ''
				const editingAudience = audienceDraft !== undefined && !sameAudience(audienceDraft, attempt.audience)
				if (
					changedCompassDraftFields(form, attempt.fields).some((field) => field !== 'pinned') ||
					editingAudience
				) {
					form.pinned = fresh.pinned
				} else {
					dispose()
					form = writing(fresh)
					audienceDraft = undefined
					stored = 'clean'
				}
			}
		} catch (reason) {
			if (life.signal.aborted || session.signal.aborted) return false
			if (denied(reason)) {
				await checkWritingAccess()
				if ((reason as { status?: number }).status === 404 && !accessUnverified) orphan = true
			}
			error = zh
				? '未能核对已保存的修订。草稿仍在本机，请重试核对。'
				: 'Could not check the saved revision. Your draft is still here. Try again.'
		} finally {
			checkingSave = false
		}
		return false
	}
	async function write(copy = false, selection?: TitleSelection, separate = false) {
		if (!ready) return
		checkedTitle = true
		if (titleIssue || subtitleIssue) {
			preview = false
			await tick()
			if (titleIssue) titleInput?.focus()
			else subtitleInput?.focus()
			return
		}
		if (quoteIssue || categoryIssue || invalidTags || !addTags()) {
			showMeta = true
			await tick()
			if (quoteIssue) quoteInput?.focus()
			else if (categoryIssue) categoryInput?.focus()
			else {
				tagInput?.focus()
				tagProblem?.scrollIntoView({ block: 'center' })
			}
			return
		}
		if (!dirty) return
		const existing = copy ? undefined : remote
		if (existing?.state === 'trashed') return
		const target = existing?.id
		const audience = target ? (audienceChanged ? audienceDraft : undefined) : (workingAudience ?? undefined)
		const sent = {
			...form,
			tags: [...form.tags],
			content: sanitizeCompass(form.content),
			pinned: existing?.pinned ?? form.pinned,
			state: existing?.state ?? ('active' as const),
			revision: existing?.revision,
			...(audience === undefined ? {} : { audience }),
		}
		const previousCreation = creation
		const previousStatus = creationStatus
		let submitted: CreationAttempt | undefined
		if (!target) {
			if (previousStatus && !separate) {
				if (!previousCreation || !retryCreation) return
				if (creationTimeRemaining(previousCreation) <= 0) {
					creationExpired = true
					return
				}
				submitted = previousCreation
			} else {
				submitted = {
					key: creationKey(),
					fields: { ...form, tags: [...form.tags] },
					body: sent,
					...startCreationWindow(),
				}
			}
			creation = submitted
			creationStatus = 'unconfirmed'
			store()
		}
		busy = true
		error = ''
		notice = ''
		try {
			if (target && uncertain && !(await verifySave(target))) return
			const next = await saveEntry(session, sid, submitted?.body ?? sent, life.signal, target, submitted?.key)
			if (life.signal.aborted || session.signal.aborted) return
			dispose()
			if (!target) {
				creation = undefined
				creationStatus = undefined
				createdEntry.set(session, {
					id: next.id,
					revision: next.revision,
					expires: performance.now() + 15_000,
					selection,
				})
				bypass = true
				nav.go(entryURL(next.id) + '/edit', true)
				return
			}
			base = next
			version = next.revision
			savedRevision = next.revision
			form = writing(next)
			audienceDraft = undefined
		} catch (e) {
			if (life.signal.aborted || session.signal.aborted) return
			const response = e as { status?: number; code?: number; detail?: string } | undefined
			error =
				audience && response?.code === 20103 && response.detail === 'invalid_audience'
					? zh
						? '部分对象已不可选。请核对可见范围后重试。'
						: 'Some recipients are no longer eligible. Review visibility and try again.'
					: problem(e, zh)
			if (submitted) {
				const status = response?.status
				if (status === 409 && response?.detail === 'compass_creation_conflict') {
					creationStatus = 'conflict'
					creation = undefined
				} else if (
					(!previousStatus || previousCreation !== submitted) &&
					status &&
					status !== 408 &&
					status !== 429 &&
					status < 500
				) {
					creation = previousCreation
					creationStatus = previousStatus
				}
				if (
					response?.code !== 20104 &&
					(creationStatus === 'conflict' || (creationStatus && creation === submitted))
				)
					error = ''
			}
			store()
			if (existing && (!response?.status || response.status === 408 || response.status >= 500)) {
				uncertain = { revision: existing.revision, fields: sent, state: sent.state, audience }
				if (session.site.online) await verifySave(existing.id)
			}
			if (existing && response?.status === 409 && response.code !== 20104) {
				try {
					const fresh = await session.cache.fetchQuery({ ...entryQuery(session, id), staleTime: 0 })
					if (!life.signal.aborted) base = fresh
				} catch {
					error = zh
						? '无法读取最新版本，草稿已保留。'
						: 'Could not load the current revision. Draft retained.'
				}
			}
			if (existing && response?.status === 404) {
				orphan = true
				error = zh
					? '原条目已不可用。草稿仍在此处，可以另存为新条目。'
					: 'The original entry is unavailable. Your draft is still here. You can save it as a new entry.'
			}
			if (denied(e)) await checkWritingAccess()
		} finally {
			busy = false
		}
	}
	async function shortcut(e: KeyboardEvent) {
		if (!(e.ctrlKey || e.metaKey) || (e.key.toLowerCase() !== 's' && e.key !== 'Enter') || e.isComposing)
			return
		e.preventDefault()
		if (orphan || document.querySelector('dialog[open]')) return
		const field = document.activeElement
		const selection = document.getSelection()
		const range =
			field instanceof HTMLElement && field.isContentEditable && selection?.rangeCount
				? selection.getRangeAt(0).cloneRange()
				: undefined
		const titleSelection =
			field instanceof HTMLInputElement && field === titleInput
				? {
						start: field.selectionStart ?? 0,
						end: field.selectionEnd ?? 0,
						direction: field.selectionDirection ?? ('none' as const),
					}
				: undefined
		await write(false, titleSelection)
		await tick()
		if (!(field instanceof HTMLElement) || !field.isConnected || document.activeElement !== document.body)
			return
		field.focus({ preventScroll: true })
		if (range && field.contains(range.commonAncestorContainer)) {
			selection?.removeAllRanges()
			selection?.addRange(range)
		}
	}
	async function nextField(event: KeyboardEvent, field: 'subtitle' | 'quote') {
		if (
			event.key !== 'Enter' ||
			event.isComposing ||
			event.shiftKey ||
			event.altKey ||
			event.ctrlKey ||
			event.metaKey
		)
			return
		event.preventDefault()
		if (field === 'subtitle') return subtitleInput?.focus()
		showMeta = true
		await tick()
		quoteInput?.focus({ preventScroll: true })
		quoteInput?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
	}
	onMount(() => {
		const receipt = createdEntry.get(session)
		createdEntry.delete(session)
		if (receipt?.id === id && receipt.revision === version && receipt.expires >= performance.now()) {
			savedRevision = receipt.revision
			if (receipt.selection) {
				const { start, end, direction } = receipt.selection
				titleInput?.focus({ preventScroll: true })
				titleInput?.setSelectionRange(start, end, direction)
			}
		} else if (!id && !recovered && matchMedia('(pointer: fine)').matches) {
			titleInput?.focus({ preventScroll: true })
		}
		return nav.guard((leaving) => {
			if (bypass || life.signal.aborted || session.signal.aborted || (!dirty && !working && !busy))
				return true
			if (working || busy) return false
			const saved = accessUnverified ? owned() && last !== null && stored === 'stored' : store()
			if (leaving) return false
			return window.confirm(
				saved
					? zh
						? '草稿已存于本机。保留草稿并离开吗？'
						: 'Keep the draft on this device and leave?'
					: zh
						? '本机不能保存草稿，离开将丢失所写文字。仍要离开吗？'
						: 'Storage unavailable. Leave and lose this draft?',
			)
		})
	})
	onDestroy(() => life.abort())
</script>

{#snippet fieldNote(note: string, count: number, limit: number, issue: string)}
	{#if issue || count >= limit * 0.8}
		<div class="field-note" id={note}>
			{#if issue}<small class="field-error">{issue}</small>{/if}
			{#if count >= limit * 0.8}<small class="digits">{count} / {limit}</small>{/if}
		</div>
	{/if}
{/snippet}

<svelte:window onkeydown={shortcut} />
<div class="cs-page">
	<div class="cs-inner">
		{#if accessUnverified}
			<section class="cs-paper">
				{#if checkingAccess}
					<p role="status">{zh ? '正在重新检查访问权限…' : 'Checking access again…'}</p>
				{:else}
					<p class="issue" role="alert">{zh ? '暂时无法确认访问权限。' : 'Could not verify access.'}</p>
					<button class="action solid" onclick={checkWritingAccess}>{zh ? '重试' : 'Retry'}</button>
				{/if}
			</section>
		{:else if blocked}<p class="issue">{zh ? '没有写作权限。' : 'You cannot edit this writing.'}</p>
		{:else if remote?.state === 'trashed'}
			<section class="cs-paper">
				<h1 class="cs-title">{zh ? '条目已移入回收站' : 'This entry is in the trash'}</h1>
				<p>{zh ? '恢复条目后即可编辑。' : 'Restore this entry before editing.'}</p>
				<div class="line">
					<button class="action frame" disabled={busy} onclick={() => considerLeaving(entryURL(id))}>
						{zh ? '阅读条目' : 'Read entry'}
					</button>
					<button class="action solid" disabled={busy} onclick={restoreFromTrash}>
						{busy ? (zh ? '正在恢复…' : 'Restoring…') : zh ? '恢复' : 'Restore'}
					</button>
				</div>
				{#if error}<p class="issue" role="alert">{error}</p>{/if}
			</section>
		{:else if comparing && remote}
			<section class="cs-paper">
				<h2 class="cs-title">{zh ? '发现更新，已暂停编辑' : 'New revision found'}</h2>
				<p role="alert">
					{attribution} · {zh ? '修订' : 'Revision'}
					{remote.revision}.<br />
					{zh ? '这份草稿基于版本' : 'Draft based on'}
					{version} · {zh ? '存在差异的字段' : 'Different fields'}
					{[
						...changes.map((k) => fields[k][zh ? 0 : 1]),
						...(audienceChanged ? [zh ? '可见范围' : 'Visibility'] : []),
					].join(' / ') || '—'}
				</p>
				<div class="compare">
					{#each [form, remote] as doc, i}
						<section
							aria-label={i
								? zh
									? '最新保存版本'
									: 'Latest saved version'
								: zh
									? '本机草稿'
									: 'Local draft'}
						>
							<small>
								{i ? (zh ? '服务器版本' : 'Saved') : zh ? '本机草稿' : 'Draft'}
							</small>
							<h2>{doc.title}</h2>
							<p>{doc.subtitle}</p>
							<p>{doc.quote}</p>
							<p>{doc.category} · {doc.tags.join(' / ')}</p>
							<Article
								{lang}
								{session}
								space={sid}
								article={prepareCompassHtml(doc.content, 'version-' + i)}
							/>
						</section>
					{/each}
				</div>
				<div class="line">
					<button class="action frame" onclick={() => (confirming = true)}>
						{zh ? '放弃草稿，使用新版本' : 'Discard draft and use saved'}
					</button>
					<button class="action solid" onclick={keep}>
						{zh ? '保留草稿，继续编辑' : 'Keep draft and edit'}
					</button>
				</div>
			</section>
		{:else}
			<div class="line controls">
				<small role="status">
					{checkingSave
						? zh
							? '正在核对已保存的修订…'
							: 'Checking the saved revision…'
						: busy
							? zh
								? '保存中…'
								: 'Saving…'
							: working
								? zh
									? '正在处理图片…'
									: 'Processing images…'
								: labels[stored]}
				</small>
				<div class="grow"></div>
				<button
					class="action read"
					disabled={working || busy}
					aria-label={id ? (zh ? '阅读条目' : 'Read entry') : zh ? '返回书库' : 'Back to library'}
					onclick={() => considerLeaving(id ? entryURL(id) : library(sid))}
				>
					<BookOpen size={16} /><span>
						{id ? (zh ? '阅读条目' : 'Read entry') : zh ? '返回书库' : 'Back to library'}
					</span>
				</button>
				{#if dirty || stored === 'restored'}<button
						class="icon-key"
						disabled={busy || working}
						aria-label={zh ? '放弃草稿' : 'Discard draft'}
						onclick={() => (confirming = true)}
					>
						<Trash2 size={16} />
					</button>{/if}
				<button class="action" disabled={working || busy} onclick={() => (preview = !preview)}>
					{#if preview}<PenLine size={16} />{zh ? '编辑' : 'Edit'}{:else}<Eye size={16} />{zh
							? '预览'
							: 'Preview'}{/if}
				</button>
				<button
					class="action yellow"
					disabled={!ready || (checkingCreation && !retryCreation)}
					onclick={() => write(orphan)}
				>
					<Save size={16} />{checkingCreation
						? zh
							? '重试上次保存'
							: 'Retry previous save'
						: orphan
							? zh
								? '另存为新条目'
								: 'Save as new'
							: zh
								? '保存'
								: 'Save'}
				</button>
			</div>
			{#if error}<p class="issue" role="alert">{error}</p>{/if}
			{#if audienceUnavailable}
				<div class="cs-paper line">
					<p class="issue" role="alert">
						{zh
							? '你已无法更改条目的可见范围。请放弃草稿中的可见范围更改后再保存。'
							: 'You can no longer change who can view this entry. Discard the draft’s visibility changes to save.'}
					</p>
					<button class="action frame" disabled={busy} onclick={() => (audienceDraft = undefined)}>
						{zh ? '放弃可见范围更改' : 'Discard visibility changes'}
					</button>
				</div>
			{:else if canChangeAudience}
				<EntryAudience
					{lang}
					{session}
					space={sid}
					value={workingAudience}
					disabled={busy || working}
					onchange={changeAudience}
				/>
			{:else if remote?.restricted}
				<p>
					{zh
						? '此条目仅对作者和指定成员或组可见。'
						: 'Only the author and selected members or groups can view this entry.'}
				</p>
			{/if}
			{#if checkingCreation && !busy}
				<div class="creation-check">
					<p class="issue" role="alert">
						{creationStatus === 'conflict'
							? zh
								? '上次保存的条目已被更改或删除。请返回书库核对。'
								: 'The entry from your previous save has changed or was removed. Check the library.'
							: retryCreation
								? zh
									? '无法确认上次保存。可原样重试或返回书库查看。'
									: 'The previous save could not be confirmed. Retry it as entered or check the library.'
								: zh
									? '上次可能已保存。请先返回书库核对，再决定是否另建。'
									: 'The previous save may have succeeded. Check the library before creating a separate entry.'}
					</p>
					{#if !retryCreation}
						<button class="action frame" disabled={!ready} onclick={() => (creatingSeparate = true)}>
							{zh ? '另建一篇条目' : 'Create a separate entry'}
						</button>
					{/if}
				</div>
			{/if}
			{#if notice}<p class="calm">{notice}</p>{/if}
			<div class="layout">
				<div class="primary cs-paper">
					<div class="line">
						<select
							aria-label={zh ? '类型' : 'Type'}
							class="type cs-field"
							disabled={busy}
							bind:value={form.kind}
						>
							{#each COMPASS_KINDS as k}<option value={k}>{kindName(k, zh)}</option>{/each}
						</select>
						{#if !id}<button
								class="action"
								aria-pressed={form.pinned}
								disabled={busy}
								onclick={() => (form.pinned = !form.pinned)}
							>
								{#if form.pinned}<PinOff size={16} />{:else}<Pin size={16} />{/if}{zh ? '置顶' : 'Pin'}
							</button>{/if}
						<div class="grow"></div>
						<small class="digits">{size(bodyBytes)} · {photos} / 100 {zh ? '图' : 'images'}</small>
					</div>
					{#if preview}
						<h1 class="cs-title">{form.title}</h1>
						<p>{form.subtitle}</p>
						{#if form.quote}<blockquote>{form.quote}</blockquote>{/if}
						<Article {lang} {session} space={sid} article={prepareCompassHtml(form.content)} />
					{/if}
					<div hidden={preview}>
						<input
							class="title"
							type="text"
							aria-label={zh ? '条目标题' : 'Entry title'}
							aria-invalid={titleIssue ? true : undefined}
							aria-describedby={titleIssue || titleCount >= COMPASS_LIMITS.entryTitle * 0.8
								? titleNote
								: undefined}
							placeholder={zh ? '写下标题' : 'Title'}
							disabled={busy}
							enterkeyhint="next"
							onkeydown={(event) => nextField(event, 'subtitle')}
							bind:value={form.title}
							bind:this={titleInput}
						/>
						{@render fieldNote(titleNote, titleCount, COMPASS_LIMITS.entryTitle, titleIssue)}
						<input
							class="subtitle"
							type="text"
							aria-label={zh ? '副标题' : 'Subtitle'}
							aria-invalid={subtitleIssue ? true : undefined}
							aria-describedby={subtitleIssue || subtitleCount >= COMPASS_LIMITS.subtitle * 0.8
								? subtitleNote
								: undefined}
							placeholder={zh ? '副标题（可选）' : 'Subtitle (optional)'}
							disabled={busy}
							enterkeyhint="next"
							onkeydown={(event) => nextField(event, 'quote')}
							bind:value={form.subtitle}
							bind:this={subtitleInput}
						/>
						{@render fieldNote(subtitleNote, subtitleCount, COMPASS_LIMITS.subtitle, subtitleIssue)}
						{#key editKey}
							<Writing
								{lang}
								{session}
								space={sid}
								content={form.content}
								change={(content) => (form.content = content)}
								disabled={busy}
								bind:working
							/>
						{/key}
					</div>
					{#if invalidBody}<small class="calm">
							{zh ? '正文最多 2 MiB，图片最多 100 张。' : 'Use up to 2 MiB of text and 100 images.'}
						</small>{/if}
				</div>
				<div>
					<button
						class="action frame detail-toggle"
						aria-expanded={showMeta}
						aria-controls={detailId}
						onclick={() => (showMeta = !showMeta)}
					>
						{zh ? '条目详情' : 'Entry details'}
					</button>
					<fieldset class={['cs-paper details', { revealed: showMeta }]} id={detailId} disabled={busy}>
						<label class="cs-label">
							{zh ? '题记' : 'Epigraph'}<textarea
								rows="4"
								aria-invalid={quoteIssue ? true : undefined}
								aria-describedby={quoteIssue ? quoteNote : undefined}
								bind:value={form.quote}
								bind:this={quoteInput}></textarea>
						</label>
						{#if quoteIssue}<small class="issue" id={quoteNote}>{quoteIssue}</small>{/if}
						<label class="cs-label">
							{zh ? '分类' : 'Category'}<input
								aria-invalid={categoryIssue ? true : undefined}
								aria-describedby={categoryIssue ? categoryNote : undefined}
								bind:value={form.category}
								bind:this={categoryInput}
							/>
						</label>
						{#if categoryIssue}<small class="issue" id={categoryNote}>{categoryIssue}</small>{/if}
						<div class="tag-field">
							<label class="cs-label">
								{zh ? '标签' : 'Tags'} ({form.tags.length}/{COMPASS_LIMITS.tags})<input
									value={tag}
									bind:this={tagInput}
									aria-invalid={tagIssue || invalidTags ? true : undefined}
									aria-describedby={tagIssue || invalidTags ? tagNote : undefined}
									placeholder={zh ? '最多 40 字，回车确认' : '40 chars, press Enter'}
									autocomplete="off"
									enterkeyhint="enter"
									onkeydown={tagKey}
									oninput={editTag}
									oncompositionstart={() => (composingTag = true)}
									oncompositionend={finishTagComposition}
									onblur={addTags}
								/>
							</label>
							{#if tagIssue || invalidTags}<small
									id={tagNote}
									class="issue"
									role="alert"
									bind:this={tagProblem}
								>
									{tagIssue || (zh ? '最多 24 个标签，每个 40 字。' : 'Up to 24 tags, 40 characters each.')}
								</small>{/if}
							{#if form.tags.length}
								<ul class="line tag-list" aria-label={zh ? '本条目的标签' : 'Tags on this entry'}>
									{#each form.tags as name, i}
										<li class="chip">
											<span>{name}</span>
											<button
												type="button"
												aria-label={zh ? `移除标签 ${name}` : `Remove tag ${name}`}
												onclick={() => removeTag(i)}
											>
												<X size={14} />
											</button>
										</li>
									{/each}
								</ul>
							{/if}
							<span class="tag-live" aria-live="polite">{tagAnnouncement}</span>
						</div>
						<label class="cs-label">
							{zh ? '阅读主题' : 'Reading theme'}<select bind:value={form.theme}>
								{#each COMPASS_ENTRY_THEMES as t}<option value={t}>{themes[t][zh ? 0 : 1]}</option>{/each}
							</select>
						</label>
						<p class="calm">
							{zh
								? '保存会生成可恢复的修订。草稿只保存在本机浏览器，切勿在公共设备留下私密草稿。'
								: 'Saving keeps a revision. Drafts remain in this browser. Discard sensitive drafts on shared devices.'}
						</p>
					</fieldset>
				</div>
			</div>
		{/if}
	</div>
</div>
{#if leaveFor}
	<Modal
		{lang}
		kicker="COMPASS"
		title={zh ? '离开写作台？' : 'Leave without saving?'}
		close={() => (leaveFor = '')}
	>
		<p>
			{zh ? '尚未提交的文字可以保存在此浏览器中。' : 'You can keep unsaved text as a draft on this device.'}
		</p>
		{#if stored === 'memory'}<p class="issue" role="alert">
				{zh
					? '无法保留此草稿，请继续编辑，或确认放弃草稿。'
					: 'The draft could not be kept. Continue editing or confirm that you want to discard it.'}
			</p>{/if}
		{#snippet footer()}<div class="line leave-actions">
				<button class="action danger" onclick={() => leave(true)}>
					{zh ? '放弃草稿并离开' : 'Discard changes and leave'}
				</button>
				<button class="action frame" onclick={() => leave(false)}>
					{zh ? '保留草稿并离开' : 'Leave and keep the draft'}
				</button>
				<button class="action solid" bind:this={leaveChoice} onclick={() => (leaveFor = '')}>
					{zh ? '继续编辑' : 'Keep editing'}
				</button>
			</div>{/snippet}
	</Modal>
{/if}
{#if confirming}
	<Modal
		{lang}
		kicker="COMPASS"
		title={zh ? '放弃本机草稿？' : 'Discard local draft?'}
		close={() => (confirming = false)}
	>
		<p>
			{zh
				? '未提交的文字将被移除，已保存版本保持不变。'
				: 'Removes unsaved text. Saved versions are unchanged.'}
		</p>
		{#snippet footer()}<button class="action solid" onclick={reset}>
				{zh ? '放弃草稿' : 'Discard draft'}
			</button>{/snippet}
	</Modal>
{/if}
{#if creatingSeparate}
	<Modal
		{lang}
		kicker="COMPASS"
		title={zh ? '另建一篇条目？' : 'Create a separate entry?'}
		close={() => (creatingSeparate = false)}
	>
		<p>
			{zh
				? '上次可能已保存。继续将以当前草稿新建一篇独立条目。'
				: 'The previous save may have succeeded. Continuing creates a separate entry from the current draft.'}
		</p>
		{#snippet footer()}
			<button
				class="action solid"
				onclick={() => {
					creatingSeparate = false
					void write(orphan, undefined, true)
				}}
			>
				{zh ? '确认另建' : 'Create separate entry'}
			</button>
		{/snippet}
	</Modal>
{/if}

<style>
	.creation-check {
		display: flex;
		align-items: flex-start;
		flex-direction: column;
		gap: 0.4rem;
		margin-block-end: 0.6rem;
	}
	.creation-check p {
		margin: 0;
	}
	.leave-actions {
		justify-content: flex-end;
	}
	.layout,
	.compare {
		display: grid;
		grid-template-columns: minmax(0, 1fr) clamp(242px, 24cqw, 348px);
		align-items: start;
		gap: 14px;
	}
	.primary,
	.details {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 12px;
		margin: 0;
	}
	.primary .type {
		width: auto;
	}
	.detail-toggle {
		display: none;
	}
	.title,
	.subtitle {
		display: block;
		color: var(--ink);
		border: 0;
		width: 100%;
		background: var(--surface);
		padding: 10px 0;
	}
	.title,
	.subtitle {
		scroll-margin-top: 6rem;
	}
	.field-note {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		gap: 4px 12px;
		margin: 2px 0 8px;
		color: var(--muted);
	}
	.field-note .digits {
		margin-inline-start: auto;
	}
	.field-error {
		color: var(--warn);
	}
	.title {
		font: 740 clamp(1.4rem, 2.4cqw, 2.6rem)/1.4 var(--book);
	}
	.subtitle {
		font-size: 1rem;
		border-bottom: 1px solid var(--line);
		margin-bottom: 14px;
	}
	.controls {
		position: sticky;
		z-index: 4;
		top: 0;
		background: var(--paper);
		padding: 8px 0;
		margin-bottom: 4px;
	}
	.controls small {
		flex: 1;
		min-width: 13ch;
	}
	.read :global(svg) {
		display: none;
	}
	.compare {
		grid-template-columns: repeat(2, minmax(0, 1fr));
		margin-bottom: 20px;
	}
	.compare section {
		max-height: 52dvh;
		overflow: auto;
		background: var(--paper);
		padding: 16px;
	}
	.tag-list {
		margin: 6px 0 0;
		padding: 0;
		list-style: none;
	}
	.tag-field .issue {
		display: block;
		margin-block: 5px;
		line-height: 1.45;
	}
	.chip {
		display: flex;
		align-items: center;
		max-inline-size: 100%;
		font-size: 0.81rem;
		padding-inline-start: 8px;
		border: 1px solid var(--line);
		background: var(--paper);
	}
	.chip span {
		min-inline-size: 0;
		overflow-wrap: anywhere;
	}
	.chip button {
		display: grid;
		place-items: center;
		flex: 0 0 36px;
		min-block-size: 36px;
		padding: 0;
	}
	.tag-live {
		position: absolute;
		inline-size: 1px;
		block-size: 1px;
		clip-path: inset(50%);
		overflow: hidden;
		white-space: nowrap;
	}
	@container compass (max-width:820px) {
		.layout,
		.compare {
			grid-template-columns: minmax(0, 1fr);
		}
		.controls {
			gap: 4px;
		}
		.controls small {
			font-size: 0.77rem;
		}
		.detail-toggle {
			display: inline-flex;
			margin-bottom: 8px;
		}
		.details:not(.revealed) {
			display: none;
		}
	}
	@container compass (max-width:490px) {
		.controls {
			flex-wrap: wrap;
			justify-content: flex-end;
		}
		.controls small {
			order: 1;
			flex: 0 0 100%;
			min-height: 1.25em;
			line-height: 1.25;
		}
	}
	@container compass (max-width:370px) {
		.read :global(svg) {
			display: block;
		}
		.read span {
			display: none;
		}
	}
</style>
