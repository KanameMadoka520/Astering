<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import {
		ArrowLeft,
		ArrowRight,
		Check,
		History,
		Link2,
		LockKeyhole,
		LogOut,
		RefreshCw,
		Share2,
		UserPlus,
		UsersRound,
		X,
	} from '@lucide/svelte'
	import type { NoteCollaboration, NoteMember } from '@sdk/types.gen'
	import { onDestroy, onMount, tick, untrack } from 'svelte'
	import type { Session } from '../core/session'
	import { localize } from '../i18n/messages.svelte'
	import CollaborationActivity from './CollaborationActivity.svelte'
	import {
		activityQuery,
		collaborationQuery,
		collaborationScope,
		leaveCollaboration,
		memberProblem,
		noteAddress,
		updateMember,
		type CollaborationTab,
		type MemberRole,
	} from './collabPanel'

	let {
		session,
		id,
		zh,
		zone,
		initial,
		onchange,
		onclose,
	}: {
		session: Session
		id: number
		zh: boolean
		zone: string
		initial: CollaborationTab
		onchange: (collaboration: NoteCollaboration | null) => void
		onclose: () => void
	} = $props()

	type Prompt = {
		role: MemberRole | 'remove' | 'leave'
		trigger: HTMLButtonElement
		version: number
		member?: NoteMember
	}

	const uid = $props.id()
	const scope = untrack(() => collaborationScope(session, id))
	onDestroy(scope.close)
	let tab = $state(untrack(() => initial))
	let title = $derived(localize('notes.collaboration.title', zh ? '笔记协作' : 'Note collaboration'))
	let memberLabel = $derived(
		localize('notes.collaboration.membersTab', zh ? '成员与共享' : 'People & sharing'),
	)
	let activityLabel = $derived(localize('notes.collaboration.activityTab', zh ? '协作记录' : 'Activity'))
	let refreshLabel = $derived(localize('notes.collaboration.refresh', zh ? '刷新' : 'Refresh'))
	let savingLabel = $derived(localize('misc.saving', zh ? '正在保存…' : 'Saving…'))
	let address = $derived(noteAddress(id, location.origin))
	let cursors = $state<number[]>([])
	let before = $derived(cursors.at(-1))
	let username = $state('')
	let grantRole = $state<MemberRole>('viewer')
	let prompt = $state.raw<Prompt>()
	let problem = $state<ReturnType<typeof memberProblem>>()
	let saved = $state(false)
	let saving = $state(false)
	let copyState = $state<'done' | 'manual'>()
	let displayLink = $state<HTMLInputElement>()
	let cancelButton = $state<HTMLButtonElement>()
	let confirmBox = $state<HTMLDivElement>()
	let rosterHeading = $state<HTMLHeadingElement>()
	let activityHeading = $state<HTMLHeadingElement>()
	let memberTab = $state<HTMLButtonElement>()
	let activityTab = $state<HTMLButtonElement>()
	let refreshButton = $state<HTMLButtonElement>()
	let body = $state<HTMLDivElement>()
	let pageFocus = $state.raw<HTMLButtonElement>()
	const memberQuery = createQuery(() => collaborationQuery(scope))
	let collaboration = $derived(!memberQuery.isError && !scope.revoked ? memberQuery.data : undefined)
	let owner = $derived(collaboration?.role === 'owner')
	let shared = $derived((collaboration?.members.length ?? 0) > 1)
	let mayWrite = $derived(!!collaboration && !saving && !memberQuery.isError)
	const activity = createQuery(() => ({
		...activityQuery(scope, before),
		enabled: tab === 'activity' && !!collaboration,
	}))
	let page = $derived(activity.isSuccess ? activity.data : undefined)
	let currentQuery = $derived(tab === 'activity' && collaboration ? activity : memberQuery)
	let lastNotice: NoteCollaboration | null | undefined
	onMount(() => {
		const selected = tab === 'members' ? memberTab : activityTab
		const dialog = selected?.closest('dialog')
		if (dialog?.open && dialog === document.activeElement) selected?.focus({ preventScroll: true })
	})

	$effect(() => {
		const next = memberQuery.data
		if (next === null && scope.revoked && lastNotice !== null) {
			lastNotice = null
			untrack(() => onchange(null))
		} else if (collaboration && next && next !== lastNotice && !scope.signal.aborted) {
			lastNotice = next
			untrack(() => onchange(next))
		}
	})

	$effect(() => {
		if (!pageFocus || tab !== 'activity' || activity.isFetching) return
		const hadFocus = document.activeElement === pageFocus
		pageFocus = undefined
		if (hadFocus && page && !scope.signal.aborted) activityHeading?.focus()
	})

	$effect.pre(() => {
		const pending = prompt
		if (
			!pending?.member ||
			collaboration?.members.some((member) => member.user.id === pending.member?.user.id)
		)
			return
		void dismiss(true)
	})

	$effect.pre(() => {
		if (!memberQuery.isError && !activity.isError) return
		const active = document.activeElement
		if (!active || !body?.contains(active)) return
		void tick().then(() => {
			if (!active.isConnected && document.activeElement === document.body && !scope.signal.aborted)
				refreshButton?.focus()
		})
	})

	function roleName(role: NoteMember['role']) {
		if (role === 'owner') return localize('notes.collaboration.member.owner', zh ? '所有者' : 'Owner')
		if (role === 'editor') return localize('notes.collaboration.member.editor', zh ? '编辑者' : 'Editor')
		return localize('notes.collaboration.member.viewer', zh ? '查看者' : 'Viewer')
	}
	function person(member: NoteMember) {
		const { name, username } = member.user
		return name || username || localize('notes.collaboration.member.unnamed', zh ? '成员' : 'Member')
	}
	function removeMessage(member: NoteMember) {
		return localize(
			'notes.collaboration.confirmation.remove',
			zh ? '移除 %1 后，这位成员将失去对笔记的访问权限。' : 'Removing %1 will end their access to this note.',
		).replace('%1', () => person(member))
	}
	function changeMessage(member: NoteMember, role: MemberRole) {
		return localize(
			'notes.collaboration.confirmation.change',
			zh ? '将 %1 的角色改为%2。' : 'Change %1’s role to %2.',
		).replace(/%[12]/g, (token) => (token === '%1' ? person(member) : roleName(role)))
	}
	function choose(next: CollaborationTab) {
		tab = next
		pageFocus = undefined
	}
	function tabsKey(event: KeyboardEvent) {
		const next =
			event.key === 'Home'
				? 'members'
				: event.key === 'End'
					? 'activity'
					: event.key === 'ArrowRight' || event.key === 'ArrowLeft'
						? tab === 'members'
							? 'activity'
							: 'members'
						: undefined
		if (!next) return
		event.preventDefault()
		choose(next)
		const button = next === 'members' ? memberTab : activityTab
		button?.focus()
	}
	async function reload() {
		if (!currentQuery.isFetching && !scope.signal.aborted) await currentQuery.refetch()
	}
	function close() {
		scope.close()
		onclose()
	}
	async function copy(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
		if (!collaboration || scope.signal.aborted) return
		const trigger = event.currentTarget
		try {
			await navigator.clipboard.writeText(address)
			if (!scope.signal.aborted) copyState = 'done'
		} catch {
			if (scope.signal.aborted) return
			copyState = 'manual'
			await tick()
			if (document.activeElement === trigger && !scope.signal.aborted) {
				displayLink?.focus()
				displayLink?.select()
			}
		}
	}
	function turn(event: MouseEvent & { currentTarget: HTMLButtonElement }, older: boolean) {
		if (activity.isFetching || scope.signal.aborted) return
		if (older) {
			if (!page?.has_more || page.next_cursor === undefined) return
			cursors = [...cursors, page.next_cursor]
		} else {
			if (!cursors.length) return
			cursors = cursors.slice(0, -1)
		}
		pageFocus = event.currentTarget
	}

	async function ask(role: Prompt['role'], trigger: HTMLButtonElement, member?: NoteMember) {
		if (!mayWrite || !collaboration || scope.signal.aborted) return
		const next = { role, trigger, member, version: collaboration.version }
		prompt = next
		problem = undefined
		saved = false
		await tick()
		if (next === prompt && document.activeElement === trigger && !scope.signal.aborted) cancelButton?.focus()
	}
	async function dismiss(removed = false) {
		const previous = prompt
		const focused = confirmBox?.contains(document.activeElement)
		prompt = undefined
		await tick()
		if (!focused || tab !== 'members' || scope.signal.aborted || prompt) return
		if (document.activeElement !== document.body && document.activeElement !== document.documentElement)
			return
		if (!removed && previous?.trigger.isConnected) previous.trigger.focus()
		else rosterHeading?.focus()
	}
	function cancelEscape(event: KeyboardEvent) {
		if (event.key !== 'Escape' || !prompt || tab !== 'members') return
		event.preventDefault()
		if (!saving) void dismiss()
	}
	function beginWrite() {
		saving = true
		problem = undefined
		saved = false
	}
	async function grant(event: SubmitEvent) {
		event.preventDefault()
		const typed = username
		const expected = collaboration?.version
		if (!mayWrite || !owner || prompt || !typed.trim() || expected === undefined || scope.signal.aborted)
			return
		const role = grantRole
		beginWrite()
		try {
			await updateMember(scope, { username: typed.trim(), role }, expected)
			if (scope.signal.aborted) return
			if (username === typed && grantRole === role) username = ''
			saved = true
		} catch (error) {
			if (!scope.signal.aborted) problem = memberProblem(error)
		} finally {
			saving = false
		}
	}
	async function confirm() {
		const pending = prompt
		if (!pending || !mayWrite || scope.signal.aborted) return
		if (pending.version !== collaboration?.version) {
			problem = 'conflict'
			void dismiss()
			return
		}
		beginWrite()
		try {
			if (pending.role === 'leave') {
				await leaveCollaboration(scope, pending.version)
			} else if (pending.member && owner) {
				await updateMember(
					scope,
					{ username: '', user_id: pending.member.user.id, role: pending.role },
					pending.version,
				)
				if (!scope.signal.aborted) saved = true
			}
		} catch (error) {
			if (!scope.signal.aborted) problem = memberProblem(error)
		} finally {
			saving = false
			if (!scope.signal.aborted && prompt === pending) void dismiss(pending.role === 'remove' && saved)
		}
	}
	let problemText = $derived.by(() => {
		switch (problem) {
			case 'account':
				return localize(
					'notes.collaboration.error.account',
					zh
						? '找不到可授权的真人账号。请核对完整用户名。'
						: 'No eligible account found. Check the exact username.',
				)
			case 'limit':
				return localize(
					'notes.collaboration.error.limit',
					zh ? '这篇笔记的成员人数已达上限。' : 'This note has reached its member limit.',
				)
			case 'invalid':
				return localize(
					'notes.collaboration.error.invalid',
					zh ? '无法按所选角色授权给此人。' : 'This person cannot be assigned that role.',
				)
			case 'conflict':
				return localize(
					'notes.collaboration.error.conflict',
					zh
						? '成员列表已更新。请核对当前权限后重试。'
						: 'The member list changed. Review access and try again.',
				)
			case 'role':
				return localize(
					'notes.collaboration.error.role',
					zh ? '只有笔记所有者可以管理成员。' : 'Only the note owner can manage members.',
				)
			case 'uncertain':
				return localize(
					'notes.collaboration.error.uncertain',
					zh
						? '暂时无法确认是否已保存。请刷新并核对权限。'
						: 'The change could not be confirmed. Refresh and check current access.',
				)
			case 'failed':
				return localize(
					'notes.collaboration.error.failed',
					zh ? '保存失败，请重试。' : 'The change could not be saved. Try again.',
				)
		}
	})
</script>

<svelte:window onkeydown={cancelEscape} />

{#snippet confirmation()}
	{#if prompt}
		<div class="confirmation" bind:this={confirmBox}>
			<p>
				{#if prompt.role === 'leave'}
					{localize(
						'notes.collaboration.confirmation.leave',
						zh
							? '退出后，你将失去对这篇笔记及其转录和历史的访问权限。'
							: 'Leaving will end your access to this note, its transcripts and its history.',
					)}
				{:else if prompt.role === 'remove'}
					{removeMessage(prompt.member!)}
				{:else}
					{changeMessage(prompt.member!, prompt.role)}
				{/if}
			</p>
			<div class="buttons">
				<button
					class="control"
					bind:this={cancelButton}
					aria-disabled={saving}
					onclick={() => !saving && dismiss()}
				>
					{localize('misc.cancel', zh ? '取消' : 'Cancel')}
				</button>
				<button
					class={['control primary', { danger: prompt.role === 'leave' || prompt.role === 'remove' }]}
					aria-disabled={!mayWrite}
					onclick={confirm}
				>
					{#if saving}{savingLabel}
					{:else if prompt.role === 'remove'}{localize(
							'notes.collaboration.confirmation.removeAction',
							zh ? '确认移除' : 'Remove member',
						)}
					{:else if prompt.role === 'leave'}{localize(
							'notes.collaboration.confirmation.leaveAction',
							zh ? '确认退出' : 'Leave note',
						)}
					{:else}{localize(
							'notes.collaboration.confirmation.changeAction',
							zh ? '确认更改' : 'Change role',
						)}{/if}
				</button>
			</div>
		</div>
	{/if}
{/snippet}

<div class="collaboration">
	<header class="heading">
		<div class="mark"><Share2 size={20} aria-hidden="true" /></div>
		<h2>{title}</h2>
		<button
			class="control icon"
			type="button"
			title={refreshLabel}
			aria-label={refreshLabel}
			aria-disabled={currentQuery.isFetching}
			bind:this={refreshButton}
			onclick={reload}
		>
			<RefreshCw aria-hidden="true" size={17} />
		</button>
		<button
			class="control icon close"
			type="button"
			aria-label={localize('notes.collaboration.close', zh ? '关闭笔记协作' : 'Close note collaboration')}
			title={localize('misc.close', zh ? '关闭' : 'Close')}
			onclick={close}
		>
			<X aria-hidden="true" size={20} />
		</button>
	</header>

	<div class="switch" role="tablist" aria-label={title}>
		<button
			class="tab"
			type="button"
			role="tab"
			id={uid + '-members-tab'}
			aria-controls={uid + '-members'}
			aria-selected={tab === 'members'}
			tabindex={tab === 'members' ? 0 : -1}
			bind:this={memberTab}
			onkeydown={tabsKey}
			onclick={() => choose('members')}
		>
			<UsersRound aria-hidden="true" size={17} />{memberLabel}
		</button>
		<button
			class="tab"
			type="button"
			role="tab"
			id={uid + '-activity-tab'}
			aria-controls={uid + '-activity'}
			aria-selected={tab === 'activity'}
			tabindex={tab === 'activity' ? 0 : -1}
			bind:this={activityTab}
			onkeydown={tabsKey}
			onclick={() => choose('activity')}
		>
			<History aria-hidden="true" size={17} />{activityLabel}
		</button>
	</div>

	<div class="body" bind:this={body}>
		<div
			role="tabpanel"
			id={uid + '-members'}
			aria-labelledby={uid + '-members-tab'}
			hidden={tab !== 'members'}
		>
			{#if memberQuery.isError}
				<p class="empty" role="status">
					{localize(
						'notes.collaboration.error.sharing',
						zh
							? '无法读取共享权限。请刷新后重试。'
							: 'Could not load sharing permissions. Select Refresh to try again.',
					)}
				</p>
			{:else if !collaboration}
				<p class="empty" role="status">
					{localize(
						'notes.collaboration.access.loading',
						zh ? '正在读取共享权限…' : 'Loading sharing permissions…',
					)}
				</p>
			{:else}
				<section
					class="access"
					aria-label={localize('notes.collaboration.access.label', zh ? '笔记访问范围' : 'Note access')}
				>
					<div class="shield">
						{#if shared}<UsersRound size={20} aria-hidden="true" />{:else}<LockKeyhole
								size={20}
								aria-hidden="true"
							/>{/if}
					</div>
					<div>
						<h3>
							{shared
								? localize(
										'notes.collaboration.access.shared',
										zh ? '仅向指定成员共享' : 'Shared with specific people',
									)
								: localize('notes.collaboration.access.private', zh ? '私人笔记' : 'Private note')}
						</h3>
						<p>
							{shared
								? localize(
										'notes.collaboration.access.sharedHelp',
										zh ? '只有名单中的成员可以访问。' : 'Access is limited to the people on this list.',
									)
								: localize(
										'notes.collaboration.access.privateHelp',
										zh ? '只有笔记所有者可以访问。' : 'Only the note owner has access.',
									)}
						</p>
						<p>
							{localize(
								'notes.collaboration.access.scope',
								zh
									? '共享涵盖已有及未来的正文和原始转录。个人模型与整理草稿仍为私有。'
									: 'Sharing includes existing and future note content and original transcripts. Personal models and organization drafts stay private.',
							)}
						</p>
					</div>
				</section>

				<section class="link" aria-labelledby={uid + '-link'}>
					<div>
						<h3 id={uid + '-link'}>
							{localize('notes.collaboration.link.title', zh ? '笔记链接' : 'Note link')}
						</h3>
						<p>
							{localize(
								'notes.collaboration.link.access',
								zh ? '需要登录且已获本篇权限。' : 'Sign in with access to this note.',
							)}
						</p>
					</div>
					<button class="control copy" type="button" onclick={copy}>
						{#if copyState === 'done'}<Check size={17} aria-hidden="true" />{:else}<Link2
								size={17}
								aria-hidden="true"
							/>{/if}
						{copyState === 'done'
							? localize('notes.collaboration.link.copied', zh ? '已复制' : 'Copied')
							: localize('notes.collaboration.link.copy', zh ? '复制链接' : 'Copy link')}
					</button>
					{#if copyState === 'manual'}
						<label class="manual">
							<span role="status">
								{localize(
									'notes.collaboration.link.manual',
									zh ? '请手动复制此链接。' : 'Copy this link manually.',
								)}
							</span>
							<input bind:this={displayLink} value={address} readonly />
						</label>
					{/if}
				</section>
				{#if owner}
					<form class="grant" onsubmit={grant}>
						<fieldset>
							<legend>
								{localize('notes.collaboration.member.add', zh ? '添加指定成员' : 'Add a member')}
							</legend>
							<div class="grant-fields">
								<label class="user-field">
									<span>
										{localize('notes.collaboration.member.username', zh ? '完整用户名' : 'Exact username')}
									</span>
									<input
										type="text"
										autocomplete="off"
										autocapitalize="off"
										spellcheck={false}
										aria-describedby={uid + '-role-guide'}
										bind:value={username}
										required
									/>
								</label>
								<label class="select-field">
									<span id={uid + '-grant-role'}>
										{localize('notes.collaboration.member.role', zh ? '授予权限' : 'Role')}
									</span>
									<select
										bind:value={grantRole}
										aria-labelledby={uid + '-grant-role'}
										aria-describedby={uid + '-role-guide'}
									>
										<option value="viewer">{roleName('viewer')}</option>
										<option value="editor">{roleName('editor')}</option>
									</select>
								</label>
								<button
									class="control primary grant-button"
									type="submit"
									aria-disabled={!mayWrite || !username.trim() || !!prompt}
								>
									<UserPlus size={17} aria-hidden="true" />{saving && !prompt
										? savingLabel
										: localize('notes.collaboration.member.grant', zh ? '授权' : 'Grant access')}
								</button>
							</div>
							<p id={uid + '-role-guide'}>
								{localize(
									'notes.collaboration.member.help',
									zh
										? '请输入真人账号的完整用户名。查看者可以阅读，编辑者也可修改正文和录入转录。'
										: 'Use the exact username of a person. Viewers can read. Editors can also edit the note and add transcripts.',
								)}
							</p>
						</fieldset>
					</form>
				{:else}
					<p>
						{collaboration.role === 'viewer'
							? localize(
									'notes.collaboration.member.viewerHelp',
									zh ? '你可以阅读正文和原始转录。' : 'You can read the note and its original transcripts.',
								)
							: localize(
									'notes.collaboration.member.editorHelp',
									zh ? '你可以编辑正文和录入转录。' : 'You can edit the note and add transcripts.',
								)}
					</p>
				{/if}
				{#if problemText}<p role="alert" class="notice problem">{problemText}</p>
				{:else if saved}<p role="status" class="notice">
						{localize('notes.collaboration.member.saved', zh ? '成员权限已保存。' : 'Member access saved.')}
					</p>{/if}

				<section class="roster" aria-labelledby={uid + '-roster'}>
					<h3 id={uid + '-roster'} bind:this={rosterHeading} tabindex="-1">
						{localize('notes.collaboration.member.roster', zh ? '有权访问的人' : 'People with access')}
					</h3>
					<ul>
						{#each collaboration.members as member (member.user.id)}
							<li>
								<div class="member">
									<span class="avatar" aria-hidden="true">{[...person(member)][0].toLocaleUpperCase()}</span>
									<div class="name">
										<strong>
											{person(member)}{member.user.id === session.user.id
												? localize('notes.collaboration.member.self', zh ? '（我）' : ' (you)')
												: ''}
										</strong>
										{#if member.user.name && member.user.username && member.user.name !== member.user.username}
											<span>@{member.user.username}</span>
										{/if}
									</div>
									<span class={['role', { owned: member.role === 'owner' }]}>{roleName(member.role)}</span>
									{#if owner && member.role !== 'owner'}
										<div class="buttons member-controls" role="group" aria-label={person(member)}>
											<button
												class="control small"
												type="button"
												aria-disabled={!mayWrite || !!prompt}
												onclick={(event) =>
													!prompt &&
													ask(member.role === 'editor' ? 'viewer' : 'editor', event.currentTarget, member)}
											>
												{member.role === 'editor'
													? localize(
															'notes.collaboration.member.makeViewer',
															zh ? '改为查看者' : 'Make viewer',
														)
													: localize(
															'notes.collaboration.member.makeEditor',
															zh ? '改为编辑者' : 'Make editor',
														)}
											</button>
											<button
												class="control small danger"
												type="button"
												aria-disabled={!mayWrite || !!prompt}
												onclick={(event) => !prompt && ask('remove', event.currentTarget, member)}
											>
												{localize('notes.collaboration.member.remove', zh ? '移除' : 'Remove')}
											</button>
										</div>
									{/if}
								</div>
								{#if prompt?.member?.user.id === member.user.id}{@render confirmation()}{/if}
							</li>
						{/each}
					</ul>
				</section>

				{#if !owner}
					<button
						class="control danger leave"
						type="button"
						aria-disabled={!mayWrite || !!prompt}
						onclick={(event) => !prompt && ask('leave', event.currentTarget)}
					>
						<LogOut size={17} aria-hidden="true" />{localize(
							'notes.collaboration.member.leave',
							zh ? '退出协作' : 'Leave note',
						)}
					</button>
					{#if prompt?.role === 'leave'}{@render confirmation()}{/if}
				{/if}
			{/if}
		</div>

		<div
			role="tabpanel"
			id={uid + '-activity'}
			aria-labelledby={uid + '-activity-tab'}
			hidden={tab !== 'activity'}
		>
			<section class="timeline" aria-labelledby={uid + '-history'}>
				<h3 id={uid + '-history'} bind:this={activityHeading} tabindex="-1">
					{localize(
						'notes.collaboration.activity.title',
						zh ? '修改与权限历史' : 'Changes and access history',
					)}
				</h3>
				{#if memberQuery.isError || activity.isError}
					<p class="empty" role="status">
						{localize(
							'notes.collaboration.error.activity',
							zh
								? '无法读取协作记录。请刷新后重试。'
								: 'Could not load activity. Select Refresh to try again.',
						)}
					</p>
				{:else if !page || !collaboration}
					<p class="empty" role="status">
						{localize('notes.collaboration.activity.loading', zh ? '正在读取协作记录…' : 'Loading activity…')}
					</p>
				{:else}
					<p class="timeline-help">
						{owner
							? localize(
									'notes.collaboration.activity.ownerHelp',
									zh ? '从最新记录开始显示。' : 'Most recent changes first.',
								)
							: localize(
									'notes.collaboration.activity.memberHelp',
									zh
										? '显示加入以来的记录，最新的在前。'
										: 'Shows activity since you joined, most recent first.',
								)}
					</p>
					{#if page.items.length}
						<CollaborationActivity items={page.items} {zh} {zone} />
					{:else}
						<p class="empty" role="status">
							{localize(
								'notes.collaboration.activity.empty',
								zh ? '暂无协作记录。' : 'No activity to show yet.',
							)}
						</p>
					{/if}
				{/if}
				{#if cursors.length || page?.has_more}
					<div
						class="pagination"
						role="group"
						aria-label={localize(
							'notes.collaboration.activity.pagination',
							zh ? '协作记录分页' : 'Activity pages',
						)}
					>
						<button
							class="control small"
							type="button"
							aria-disabled={activity.isFetching || !cursors.length}
							onclick={(event) => turn(event, false)}
						>
							<ArrowLeft size={16} aria-hidden="true" />{localize(
								'notes.collaboration.activity.newer',
								zh ? '较新' : 'Newer',
							)}
						</button>
						<span>
							{localize('notes.collaboration.activity.page', zh ? '第 %1 页' : 'Page %1').replace('%1', () =>
								String(cursors.length + 1),
							)}
						</span>
						<button
							class="control small"
							type="button"
							aria-disabled={activity.isFetching || !page?.has_more}
							onclick={(event) => turn(event, true)}
						>
							{localize('notes.collaboration.activity.older', zh ? '较早' : 'Older')}<ArrowRight
								size={16}
								aria-hidden="true"
							/>
						</button>
					</div>
				{/if}
			</section>
		</div>
	</div>
</div>

<style>
	.collaboration {
		display: flex;
		flex-direction: column;
		container-type: inline-size;
		inline-size: 100%;
		min-inline-size: 0;
		min-block-size: 0;
		max-block-size: calc(100dvh - 28px);
		background: var(--surface);
		color: var(--ink);
		font-size: 0.875rem;
		line-height: 1.45;
	}
	.heading,
	.switch,
	.body {
		--gutter: clamp(10px, 3.4cqw, 21px);
	}
	.heading {
		display: flex;
		align-items: center;
		gap: 7px;
		padding: 10px var(--gutter) 8px;
		flex: none;
	}
	.mark,
	.shield,
	.avatar {
		display: grid;
		place-items: center;
		flex-shrink: 0;
	}
	.mark {
		width: 36px;
		height: 36px;
		margin-inline-end: 3px;
		border-radius: 6px;
		color: var(--hot);
		background: var(--accent);
	}
	.heading h2 {
		flex: 1 1 auto;
		min-width: 0;
		margin: 0;
		font: 720 clamp(1.02rem, 3.7cqw, 1.4rem) / 1.2 var(--display);
		overflow-wrap: anywhere;
	}
	.control,
	.tab {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		min-width: 0;
		min-height: 44px;
		padding: 0 10px;
		font: inherit;
		font-weight: 650;
		line-height: 1.2;
		color: var(--ink);
		background: var(--surface);
		border: 1px solid var(--line);
		border-radius: 5px;
		cursor: pointer;
	}
	.control:hover:not([aria-disabled='true']) {
		border-color: var(--ink);
		background-color: var(--paper);
	}
	.control.primary {
		border-color: transparent;
		color: var(--hot);
		background: var(--accent);
	}
	.control.primary:hover:not([aria-disabled='true']) {
		background: var(--accent);
	}
	.control[aria-disabled='true'] {
		cursor: default;
		opacity: 0.58;
	}
	.control.danger {
		color: var(--error);
		background: var(--surface);
		border-color: var(--line);
	}
	.control.danger:hover:not([aria-disabled='true']) {
		border-color: var(--error);
	}
	.control.icon {
		flex: 0 0 44px;
		width: 44px;
		padding: 0;
		border-color: transparent;
		color: var(--muted);
	}
	.control.close {
		color: var(--ink);
	}
	.control.small {
		font-size: 0.8rem;
	}
	:is(.control, .tab) :global(svg) {
		flex: none;
	}
	:is(button, input, select, h3):focus-visible {
		outline: 2px solid var(--blue);
		outline-offset: 2px;
	}
	.switch {
		display: flex;
		padding-inline: var(--gutter);
		border-block-end: 1px solid var(--line);
		gap: 6px;
		flex: none;
	}
	.tab {
		flex: 0 1 auto;
		justify-content: flex-start;
		border-color: transparent;
		border-radius: 0;
		border-block-end-width: 3px;
		color: var(--muted);
		background: transparent;
	}
	.tab:hover {
		background: var(--paper);
	}
	.tab[aria-selected='true'] {
		color: var(--ink);
		border-block-end-color: var(--blue);
	}
	.body {
		flex: 1 1 auto;
		min-height: 0;
		overflow: auto;
		overscroll-behavior: contain;
		padding: 14px var(--gutter) 18px;
	}
	[role='tabpanel']:not([hidden]) {
		display: grid;
		gap: 16px;
	}
	p,
	h3 {
		margin: 0;
		overflow-wrap: anywhere;
	}
	h3,
	legend {
		font-size: 0.93rem;
		font-weight: 750;
		line-height: 1.25;
	}
	.access {
		display: flex;
		gap: 9px;
		background: var(--paper);
		padding: 11px;
		border: 1px solid var(--line);
		border-radius: 7px;
	}
	.shield {
		width: 35px;
		height: 35px;
		background: var(--surface);
		border: 1px solid var(--line);
		border-radius: 6px;
		color: var(--blue);
	}
	.access p,
	.link p,
	.grant p,
	.timeline-help {
		margin-block-start: 4px;
		color: var(--muted);
	}
	.grant fieldset {
		min-inline-size: 0;
		padding: 0;
		border: 0;
		margin: 0;
	}
	.grant legend {
		padding: 0;
		margin-block-end: 5px;
	}
	.grant-fields {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(104px, 0.5fr) auto;
		gap: 7px;
		align-items: end;
	}
	.grant label,
	.manual {
		display: grid;
		gap: 4px;
		font-size: 0.8rem;
		font-weight: 650;
		min-width: 0;
		color: var(--muted);
	}
	input,
	select {
		width: 100%;
		min-width: 0;
		min-height: 44px;
		padding: 6px 8px;
		border: 1px solid var(--line);
		border-radius: 5px;
		background: var(--surface);
		color: var(--ink);
		font: inherit;
		font-weight: 500;
		font-size: 1rem;
	}
	.grant p {
		font-size: 0.79rem;
		margin-block-start: 6px;
	}
	.roster ul {
		margin: 7px 0 0;
		padding: 0;
		list-style: none;
		border-block-start: 1px solid var(--line);
	}
	.roster li {
		padding-block: 4px;
		border-block-end: 1px solid var(--line);
	}
	.member {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) auto auto;
		align-items: center;
		gap: 8px;
		min-height: 48px;
	}
	.avatar {
		width: 34px;
		height: 34px;
		font-weight: 750;
		background: var(--paper);
		border: 1px solid var(--line);
		border-radius: 6px;
		color: var(--blue);
	}
	.name {
		line-height: 1.3;
		overflow-wrap: anywhere;
	}
	.name span {
		display: block;
		margin-block-start: 2px;
		font-size: 0.79rem;
		color: var(--muted);
	}
	.role {
		padding: 3px 7px;
		border: 1px solid var(--line);
		border-radius: 4px;
		font-weight: 650;
		font-size: 0.76rem;
		white-space: nowrap;
	}
	.role.owned {
		background: var(--paper);
	}
	.buttons {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 5px;
	}
	.link {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		gap: 7px;
	}
	.link .manual {
		grid-column: 1 / -1;
	}
	.leave {
		justify-self: start;
	}
	.confirmation {
		display: grid;
		gap: 8px;
		margin-block: 4px;
		border-inline-start: 2px solid var(--blue);
		padding: 8px;
		background: var(--paper);
	}
	.empty,
	.notice {
		padding: 9px;
		border: 1px solid var(--line);
		border-radius: 5px;
		background: var(--paper);
		color: var(--muted);
	}
	.notice {
		color: var(--success);
	}
	.notice.problem {
		color: var(--error);
	}
	.timeline {
		display: grid;
		gap: 12px;
	}
	.timeline-help {
		margin-block-start: -8px;
	}
	.pagination {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 5px;
		border-block-start: 1px solid var(--line);
		padding-block-start: 9px;
	}
	.pagination span {
		font-size: 0.8rem;
		font-variant-numeric: tabular-nums;
		color: var(--muted);
	}
	@container (max-width: 420px) {
		.member {
			grid-template-columns: auto minmax(0, 1fr) auto;
			gap: 2px 6px;
		}
		.member-controls {
			grid-column: 2 / -1;
			margin-block: 0 3px;
		}
		.grant-fields {
			grid-template-columns: minmax(0, 1fr) minmax(88px, auto);
		}
		.grant-button {
			grid-column: 1 / -1;
		}
	}
	@container (max-width: 320px) {
		.heading {
			gap: 3px;
		}
		.mark {
			width: 31px;
			height: 31px;
		}
	}
	@media (forced-colors: active) {
		.mark {
			border: 1px solid currentColor;
		}
		.tab[aria-selected='true'] {
			border-block-end-color: Highlight;
		}
	}
</style>
