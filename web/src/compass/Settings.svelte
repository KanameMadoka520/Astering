<script lang="ts">
	import { cameraAccept } from '../core/cameraPhoto'
	import { localize } from '../i18n/messages.svelte'
	import Deferred from '../shell/Deferred.svelte'
	import { openView } from '../core/viewLoader'
	import { reserveLauncher } from '../conversations/launcher'
	import { createQuery } from '@tanstack/svelte-query'
	import { onMount, onDestroy, tick, untrack } from 'svelte'
	import { ImagePlus, FolderOpen, Save, X } from '@lucide/svelte'
	import {
		can,
		denied,
		id,
		library,
		problem,
		spaceForm,
		themes,
		type Context,
		type Space,
		type Entry,
	} from './model'
	import { spaceQuery, teamName, teams, saveBook } from './api'
	import { prepareCompassHtml } from './readerHtml'
	import { attachPhoto } from './media'
	import {
		COMPASS_THEMES,
		COMPASS_LIMITS,
		COMPASS_BACKGROUND_SCRIMS,
		runeLength,
		utf8Bytes,
	} from './constants'
	import Poster from './Poster.svelte'
	import type { DriveFile } from '@sdk/types.gen'
	let { lang, session, nav, space }: Context & { space?: Space; item?: Entry } = $props()
	let zh = $derived(lang === 'zh-CN')
	const initial = untrack(() => space)
	const stamp = $props.id()
	const focusHint = `${stamp}-focus`
	const teamHint = `${stamp}-team`
	const conflictTitle = `${stamp}-conflict`
	const prefaceHint = `${stamp}-preface-hint`
	const starting = untrack(() => ({
		...spaceForm(initial),
		title: initial?.title ?? (zh ? '星图' : 'Compass'),
	}))
	let original = $state.raw(starting)
	let fields = $state({ ...starting }),
		changed = $derived(JSON.stringify(fields) !== JSON.stringify(original))
	let team = $state(false),
		busy = $state(false),
		error = $state(''),
		saved = $state(false),
		picker = $state(false),
		files = $state<File[]>([]),
		rejected = $state(false)
	let focus = $state<HTMLImageElement>()
	let titleInput = $state<HTMLInputElement>(),
		mottoInput = $state<HTMLTextAreaElement>(),
		teamInput = $state<HTMLSelectElement>()
	let saveButton = $state<HTMLButtonElement>()
	let reviewTitle = $state<HTMLHeadingElement>()
	let prefatory = $state<HTMLElement>()
	let attempted = $state(false),
		lostWrite = $state(false)
	let shared = $derived(initial ? !!original.team_id : team)
	let allow = $derived((!initial || can(space?.max_permission ?? 0).manage) && !lostWrite)
	const heldForm = untrack(() => !initial || can(initial.max_permission).manage)
	let prefaceBytes = $derived(utf8Bytes(fields.introduction))
	let oversizedPreface = $derived(prefaceBytes > COMPASS_LIMITS.introductionBytes)
	let prefaceSize = $derived(
		new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(prefaceBytes / 1024),
	)
	let invalid = $derived(
		!fields.title.trim() || runeLength(fields.title.trim()) > COMPASS_LIMITS.spaceTitle
			? 'title'
			: runeLength(fields.motto) > COMPASS_LIMITS.motto
				? 'motto'
				: oversizedPreface
					? 'preface'
					: shared && !fields.team_id
						? 'team'
						: '',
	)
	const groups = createQuery(() => ({ ...teams(session), enabled: !initial && team }))
	const existingTeam = createQuery(() => teamName(session, space?.team_id ?? 0))
	let teamSearch = $state('')
	let deniedTeam = $state(0)
	let filter = $derived(teamSearch.trim().toLocaleLowerCase())
	let matchingTeams = $derived(
		groups.data?.filter((group) => group.name.toLocaleLowerCase().includes(filter)),
	)
	let offeredTeams = $derived(
		groups.data?.filter(
			(group) => group.id === fields.team_id || group.name.toLocaleLowerCase().includes(filter),
		),
	)
	let namedTeam = $derived(
		initial
			? existingTeam.isError
				? undefined
				: existingTeam.data
			: groups.data?.find((group) => group.id === fields.team_id)?.name,
	)
	const life = new AbortController()
	let bypass = false
	let base = $state(initial?.revision)
	let stale = $derived(!!space && base !== undefined && space.revision > base)
	let awaitingLatest = $state(false)
	let decision = $state<'kept' | 'latest'>()
	let latestPreface = $derived.by(() => {
		if (!stale || !space?.introduction || !allow) return ''
		const text = prepareCompassHtml(space.introduction, 'settings-preface', { images: false }).text
		const preface = Array.from(text.replace(/\s+/g, ' '))
		return preface.length > 360 ? preface.slice(0, 360).join('') + '…' : preface.join('')
	})
	let comparison = $derived.by(() => {
		if (!stale || !space || !allow) return []
		const latest = spaceForm(space)
		const overlay = (zh ? ['浅', '中', '深'] : ['soft', 'medium', 'strong'])[
			COMPASS_BACKGROUND_SCRIMS.indexOf(latest.background_scrim)
		]
		const background = latest.background_file_id
			? zh
				? `网盘图片，${overlay}色遮罩，焦点 ${latest.background_focus_x}% × ${latest.background_focus_y}%`
				: `Drive image, ${overlay} overlay, focus ${latest.background_focus_x}% × ${latest.background_focus_y}%`
			: zh
				? '主题天空'
				: 'Theme sky'
		const backgroundChanged = (
			['background_file_id', 'background_focus_x', 'background_focus_y', 'background_scrim'] as const
		).some((field) => latest[field] !== fields[field])
		return [
			{ label: zh ? '空间名称' : 'Space name', value: latest.title, differs: latest.title !== fields.title },
			{ label: zh ? '座右铭' : 'Motto', value: latest.motto, differs: latest.motto !== fields.motto },
			{
				label: zh ? '视觉主题' : 'Theme',
				value: themes[latest.theme][zh ? 0 : 1],
				differs: latest.theme !== fields.theme,
			},
			{ label: zh ? '背景' : 'Background', value: background, differs: backgroundChanged },
			{
				label: zh ? '序言' : 'Preface',
				value: latestPreface,
				differs: latest.introduction !== fields.introduction,
			},
		]
	})
	let badFocus = $state(false)
	let key = $state(0)
	$effect(() => {
		if (allow) return
		picker = false
		files = []
	})
	onMount(() =>
		nav.guard(
			(leaving) =>
				bypass ||
				(!busy && !changed && !files.length) ||
				(!leaving &&
					!busy &&
					window.confirm(
						zh ? '离开将放弃未保存的空间设置。确定离开吗？' : 'Discard unsaved space settings?',
					)),
		),
	)
	onDestroy(() => life.abort())
	function pick(items: DriveFile[]) {
		const n = items[0]?.file_id
		if (id(n)) {
			fields.background_file_id = n
			badFocus = false
		}
	}
	function point(e: PointerEvent) {
		if (!focus || !e.isPrimary || busy) return
		const area = focus.getBoundingClientRect()
		if (e.type === 'pointerdown') focus.setPointerCapture(e.pointerId)
		if (!focus.hasPointerCapture(e.pointerId)) return
		fields.background_focus_x = Math.min(
			100,
			Math.max(0, Math.round(((e.clientX - area.x) * 100) / area.width)),
		)
		fields.background_focus_y = Math.min(
			100,
			Math.max(0, Math.round(((e.clientY - area.y) * 100) / area.height)),
		)
	}
	function shift(e: KeyboardEvent) {
		const step = e.shiftKey ? 10 : 5
		if (e.key === 'Home') fields.background_focus_x = fields.background_focus_y = 50
		else if (['ArrowRight', 'ArrowLeft'].includes(e.key))
			fields.background_focus_x = Math.min(
				100,
				Math.max(0, fields.background_focus_x + (e.key === 'ArrowRight' ? step : -step)),
			)
		else if (['ArrowDown', 'ArrowUp'].includes(e.key))
			fields.background_focus_y = Math.min(
				100,
				Math.max(0, fields.background_focus_y + (e.key === 'ArrowDown' ? step : -step)),
			)
		else return
		e.preventDefault()
	}
	function shortcut(event: KeyboardEvent) {
		if (
			!(event.ctrlKey || event.metaKey) ||
			event.key.toLowerCase() !== 's' ||
			event.isComposing ||
			event.repeat
		)
			return
		if (!allow || document.querySelector('dialog[open]')) return
		event.preventDefault()
		void save()
	}
	async function save() {
		if (!allow || busy || stale || awaitingLatest || badFocus || (initial && !changed)) return
		attempted = true
		if (invalid) {
			const invalidField = { title: titleInput, motto: mottoInput, team: teamInput, preface: prefatory }[
				invalid
			]
			invalidField?.focus()
			return
		}
		busy = true
		error = ''
		saved = false
		decision = undefined
		try {
			const next = await saveBook(
				session,
				{ ...fields, team_id: shared ? fields.team_id : 0, revision: base },
				life.signal,
				initial?.id,
			)
			if (life.signal.aborted) return
			if (!initial) {
				bypass = true
				nav.go(library(next.id), true)
				return
			}
			original = spaceForm(next)
			fields = { ...original }
			base = next.revision
			saved = true
		} catch (e) {
			if (life.signal.aborted) return
			error = problem(e, zh)
			if (denied(e)) {
				picker = false
				files = []
				if (initial) {
					lostWrite = true
					error = zh
						? '已失去设置权限。未保存的修改仍在此页。'
						: 'You can no longer change these settings. Unsaved changes are kept here.'
				} else if (shared) {
					deniedTeam = fields.team_id
					fields.team_id = 0
					error = zh
						? '你已无法为该团队创建空间。请另选团队。'
						: 'You can no longer create a space for that team. Choose another team.'
					void groups.refetch().then((result) => {
						if (result.isSuccess && !life.signal.aborted) deniedTeam = 0
					})
				}
			}
			if (initial && denied(e))
				void session.cache.invalidateQueries({ queryKey: spaceQuery(session, initial.id).queryKey })
			if (initial && (e as { status?: number })?.status === 409) await checkLatest()
		} finally {
			busy = false
		}
	}
	async function checkLatest() {
		if (!initial || !allow || session.signal.aborted) return
		const trigger = document.activeElement
		awaitingLatest = true
		try {
			const request = spaceQuery(session, initial.id)
			await session.cache.cancelQueries({ queryKey: request.queryKey, exact: true })
			const current = await session.cache.fetchQuery({ ...request, staleTime: 0 })
			if (life.signal.aborted || session.signal.aborted || base === undefined || current.revision <= base)
				return
			awaitingLatest = false
			await tick()
			if (life.signal.aborted || session.signal.aborted) return
			const active = document.activeElement
			if (reviewTitle && (active === trigger || active === saveButton || active === document.body)) {
				reviewTitle.focus({ preventScroll: true })
				reviewTitle.scrollIntoView({ block: 'start', behavior: 'instant' })
			}
		} catch (e) {
			if (!life.signal.aborted && !session.signal.aborted) error = problem(e, zh)
		}
	}
	async function chooseLatest(keep: boolean) {
		if (!space || !allow || !stale || busy) return
		original = spaceForm(space)
		base = space.revision
		error = ''
		awaitingLatest = false
		decision = keep ? 'kept' : 'latest'
		if (!keep) {
			fields = { ...original }
			badFocus = false
			key++
		}
		await tick()
		if (life.signal.aborted || session.signal.aborted) return
		if (keep && changed) saveButton?.focus({ preventScroll: true })
		else titleInput?.focus()
	}
	function readPhoto(node: HTMLImageElement) {
		if (!initial || !fields.background_file_id) return
		return attachPhoto(
			session,
			initial.id,
			fields.background_file_id,
			node,
			() => (badFocus = true),
			() => (badFocus = false),
		)
	}
</script>

<svelte:window onkeydown={shortcut} />

<div class="cs-page">
	<div class="cs-inner editor-page">
		<h1 class="cs-title">{initial ? (zh ? '空间设置' : 'Space settings') : zh ? '新建空间' : 'New space'}</h1>
		{#if heldForm}
			<div class="layout">
				<fieldset class="cs-paper" disabled={busy || !allow}>
					<label class="cs-label">
						{zh ? '空间名称' : 'Space name'}<input
							bind:value={fields.title}
							bind:this={titleInput}
							aria-invalid={attempted && invalid === 'title' ? 'true' : undefined}
							placeholder={zh ? '例如，远行手记' : 'Field journal'}
						/>
					</label>
					<label class="cs-label">
						{zh ? '座右铭' : 'Motto'}<textarea
							rows="3"
							bind:value={fields.motto}
							bind:this={mottoInput}
							aria-invalid={attempted && invalid === 'motto' ? 'true' : undefined}></textarea>
					</label>
					<label class="cs-label">
						{zh ? '视觉主题' : 'Theme'}<select bind:value={fields.theme}>
							{#each COMPASS_THEMES as t}<option value={t}>{themes[t][zh ? 0 : 1]}</option>{/each}
						</select>
					</label>
					<div
						tabindex="-1"
						bind:this={prefatory}
						aria-describedby={oversizedPreface ? prefaceHint : undefined}
					>
						{zh ? '序言' : 'Preface'}
					</div>
					{#if oversizedPreface}
						<p class="issue" role="alert" id={prefaceHint}>
							{zh ? '序言不得超过 64 KiB。' : 'Use a preface up to 64 KiB.'}
							{prefaceSize} / 64 KiB
						</p>
					{:else if prefaceBytes >= COMPASS_LIMITS.introductionBytes * 0.8}
						<small class="calm">{prefaceSize} / 64 KiB</small>
					{/if}
					{#key key}
						<Deferred
							{lang}
							title={zh ? '正文编辑器' : 'Text editor'}
							load={() => openView('editor/Editor', () => import('../editor/Editor.svelte'))}
						>
							{#snippet children(dialog)}<dialog.default
									{lang}
									initial={fields.introduction}
									label={zh ? '序言' : 'Preface'}
									disabled={busy || !allow}
									change={(html) => (fields.introduction = html)}
								/>{/snippet}
						</Deferred>
					{/key}
					{#if !initial}
						<label class="line">
							<input type="checkbox" bind:checked={team} />{zh ? '与团队共享' : 'Share with a team'}
						</label>
						{#if team}
							<label class="cs-label">
								{zh ? '查找团队' : 'Find a team'}
								<input
									type="search"
									placeholder={zh ? '团队名称' : 'Team name'}
									bind:value={teamSearch}
									onkeydown={(event) => {
										if (event.key === 'Enter' && !event.isComposing) event.preventDefault()
									}}
								/>
							</label>
							<label class="cs-label">
								{zh ? '选择你管理的团队' : 'Choose a team you manage'}
								<select
									bind:value={fields.team_id}
									bind:this={teamInput}
									disabled={groups.isPending}
									aria-describedby={teamHint}
									aria-invalid={attempted && invalid === 'team' ? 'true' : undefined}
								>
									<option value={0}>{zh ? '请选择' : 'Select'}</option>
									{#each offeredTeams ?? [] as group (group.id)}
										<option value={group.id} disabled={!group.admin || group.id === deniedTeam}>
											{group.name} · {group.admin && group.id !== deniedTeam
												? zh
													? `${group.memberCount} 名成员`
													: `${group.memberCount} ${group.memberCount === 1 ? 'member' : 'members'}`
												: zh
													? '仅管理员可选'
													: 'Admin required'}
										</option>
									{/each}
								</select>
							</label>
							{#if groups.isError}<button class="action frame" onclick={() => groups.refetch()}>
									{zh ? '读取失败，重试' : 'Retry'}
								</button>
							{:else if groups.data && !groups.data.some((group) => group.admin && group.id !== deniedTeam)}<p
									class="issue"
								>
									{zh ? '尚无可管理的团队。' : 'You do not manage any teams yet.'}
								</p>{:else if filter && matchingTeams?.length === 0}<p role="status" class="calm">
									{zh
										? `没有与“${teamSearch.trim()}”匹配的团队。`
										: `No team matches “${teamSearch.trim()}”.`}
								</p>{/if}
							<p id={teamHint} class="calm">
								{zh ? '仅可选择你担任管理员的团队。' : 'You can only select teams you administer.'}
							</p>
						{/if}
					{/if}
					<p class="calm">
						{shared
							? zh
								? `${namedTeam ? `「${namedTeam}」的` : '当前团队'}成员可阅读、编辑并添加条目。团队管理员可设置空间并永久删除回收站条目。`
								: `Current members of ${namedTeam ?? 'the team'} can read and write entries. Team admins can manage settings and permanently delete trashed entries.`
							: zh
								? '私人空间仅本人可见。'
								: 'Only you can open this private space.'}
						{zh
							? '创建后不能更换所属团队或更改共享方式。'
							: 'Ownership and sharing mode are fixed when created.'}
					</p>
				</fieldset>
				<div class="preview">
					{#if shared}<p class="calm">
							{zh
								? `共享给${namedTeam ? `「${namedTeam}」` : '团队'}`
								: `Shared with ${namedTeam ?? 'a team'}`}
						</p>{/if}
					<Poster
						{lang}
						{session}
						space={initial?.id}
						title={fields.title}
						motto={fields.motto}
						theme={fields.theme}
						file={allow ? fields.background_file_id : 0}
						x={fields.background_focus_x}
						y={fields.background_focus_y}
						scrim={fields.background_scrim}
					/>
					{#if initial && allow}
						<div class="line">
							<label class="action frame">
								<ImagePlus size={16} />{zh ? '上传背景' : 'Upload background'}
								<input
									type="file"
									accept={'image/jpeg,image/png,image/apng,image/webp,image/gif,' + cameraAccept}
									class="hidden-input"
									disabled={busy}
									onchange={(e) => {
										files = Array.from(e.currentTarget.files ?? [])
										e.currentTarget.value = ''
									}}
								/>
							</label>
							<button class="action frame" disabled={busy} onclick={() => (picker = true)}>
								<FolderOpen size={16} />{zh ? '从网盘选择' : 'Choose from Drive'}
							</button>
							{#if fields.background_file_id}<button
									class="action"
									disabled={busy}
									onclick={() => {
										fields.background_file_id = 0
										badFocus = false
									}}
								>
									<X size={15} />{zh ? '恢复主题天空' : 'Remove background'}
								</button>{/if}
						</div>
						{#if fields.background_file_id}
							<label class="cs-label">
								{zh ? '背景遮罩' : 'Overlay'}<select bind:value={fields.background_scrim} disabled={busy}>
									{#each COMPASS_BACKGROUND_SCRIMS as value, i}<option {value}>
											{(zh ? ['浅', '中', '深'] : ['Soft', 'Medium', 'Strong'])[i]}
										</option>{/each}
								</select>
							</label>
							<div class="line">
								{zh ? '背景焦点' : 'Crop focus'}<small class="digits">
									{fields.background_focus_x}% × {fields.background_focus_y}%
								</small>
							</div>
							<p class="calm" id={focusHint}>
								{zh
									? '点按原图或用方向键调整。按 Home 回中。'
									: 'Tap the original or use arrow keys. Press Home to center.'}
							</p>
							<button
								class="focus"
								disabled={busy}
								aria-label={zh
									? `背景焦点，横向 ${fields.background_focus_x}%，纵向 ${fields.background_focus_y}%`
									: `Focal point, ${fields.background_focus_x}% across, ${fields.background_focus_y}% down`}
								aria-describedby={focusHint}
								onkeydown={shift}
							>
								<img
									alt=""
									bind:this={focus}
									{@attach readPhoto}
									onpointerdown={point}
									onpointermove={point}
								/>
								<i
									aria-hidden="true"
									style:left={fields.background_focus_x + '%'}
									style:top={fields.background_focus_y + '%'}
								></i>
							</button>
							{#if badFocus}<p class="issue">
									{zh
										? '图片不可用，请更换或恢复主题天空。'
										: 'Choose an accessible image or remove the background.'}
								</p>{/if}
						{/if}
					{:else if !initial}<p class="calm">
							{zh
								? '空间创建后可在设置中选用网盘图片作背景。'
								: 'Choose a Drive background in settings after creating your space.'}
						</p>{/if}
				</div>
			</div>
			{#if stale && space && allow}
				<section class="cs-paper conflict" aria-labelledby={conflictTitle}>
					<h2 id={conflictTitle} role="alert" tabindex="-1" bind:this={reviewTitle}>
						{zh ? '空间设置已有更新' : 'A newer version is available'}
					</h2>
					<p>{zh ? '最新保存的设置' : 'Latest saved version'}</p>
					<dl class="summary">
						{#each comparison as { label, value, differs } (label)}
							<div>
								<dt>
									{label}{#if differs}<span class="changed-field">
											{zh ? '与草稿不同' : 'Differs from draft'}
										</span>{/if}
								</dt>
								<dd dir="auto">{value || (zh ? '空白' : 'Empty')}</dd>
							</div>
						{/each}
					</dl>
					<div class="line">
						<button class="action frame" onclick={() => chooseLatest(false)}>
							{zh ? '采用最新设置' : 'Use latest'}
						</button>
						<button class="action frame" onclick={() => chooseLatest(true)}>
							{zh ? '保留草稿，手动保存' : 'Keep draft and save manually'}
						</button>
					</div>
				</section>
			{/if}
			<div class={['line', 'submit', { reviewing: stale && allow }]} {@attach reserveLauncher}>
				{#if stale && allow}<span class="calm">
						{zh ? '请选择要保留的设置。' : 'Choose which settings to keep.'}
					</span>
				{:else if error}<span class="issue" role="alert">{error}</span>
					{#if awaitingLatest && allow}<button
							class="action frame"
							disabled={busy}
							onclick={async () => {
								busy = true
								try {
									await checkLatest()
								} finally {
									busy = false
								}
							}}
						>
							{zh ? '读取最新设置' : 'Read latest settings'}
						</button>{/if}
				{:else if saved && !changed}<span role="status">{zh ? '已保存设置' : 'Settings saved'}</span>
				{:else if decision === 'kept' && changed}<span role="status">
						{zh ? '草稿已保留。保存将替换最新设置。' : 'Draft kept. Saving replaces the latest settings.'}
					</span>
				{:else if decision === 'latest' && !changed}<span role="status">
						{zh ? '已采用最新设置。' : 'Latest settings loaded.'}
					</span>
				{:else if attempted && invalid && invalid !== 'preface'}<span class="issue" role="alert">
						{invalid === 'title'
							? zh
								? '请输入 1–80 字的空间名称。'
								: 'Enter a space name of 1–80 characters.'
							: invalid === 'motto'
								? zh
									? '座右铭最多 600 字。'
									: 'Use a motto up to 600 characters.'
								: zh
									? '请选择团队，或创建私人空间。'
									: 'Choose a team, or keep the space private.'}
					</span>{/if}
				<div class="grow"></div>
				{#if !initial}<button
						class="action frame"
						disabled={busy}
						onclick={() => {
							bypass = true
							nav.go('/compass')
							bypass = false
						}}
					>
						{localize('misc.cancel', zh ? '取消' : 'Cancel')}
					</button>{/if}
				{#if allow}<button
						class="action yellow"
						bind:this={saveButton}
						disabled={busy || badFocus || stale || awaitingLatest || (!!initial && !changed && !invalid)}
						onclick={save}
					>
						<Save size={16} />{busy
							? zh
								? '保存中'
								: 'Saving'
							: initial
								? zh
									? '保存空间'
									: 'Save space'
								: zh
									? '创建空间'
									: 'Create space'}
					</button>{/if}
			</div>
		{:else if space}
			<p class="issue">
				{zh ? '只有空间管理员可以设置空间。' : 'Only space managers can change the settings.'}
			</p>
			<dl class="cs-paper summary">
				<div>
					<dt>{zh ? '空间名称' : 'Space name'}</dt>
					<dd dir="auto">{space.title}</dd>
				</div>
				<div>
					<dt>{zh ? '座右铭' : 'Motto'}</dt>
					<dd dir="auto">{space.motto || (zh ? '尚无座右铭。' : 'No motto yet.')}</dd>
				</div>
				<div>
					<dt>{zh ? '视觉主题' : 'Theme'}</dt>
					<dd>{themes[space.theme][zh ? 0 : 1]}</dd>
				</div>
				<div>
					<dt>{zh ? '共享方式' : 'Sharing'}</dt>
					<dd dir="auto">
						{zh ? `共享给${namedTeam ? `「${namedTeam}」` : '团队'}` : `Shared with ${namedTeam ?? 'a team'}`}
					</dd>
				</div>
			</dl>
		{/if}
	</div>
</div>
{#if allow && picker}<Deferred
		{lang}
		title={zh ? '从网盘选择' : 'Choose from Drive'}
		load={() => openView('drive/DrivePicker', () => import('../drive/DrivePicker.svelte'))}
		close={() => (picker = false)}
	>
		{#snippet children(dialog)}<dialog.default
				{lang}
				{session}
				images
				onpick={async (items) => pick(items)}
				onclose={() => (picker = false)}
			/>{/snippet}
	</Deferred>{/if}
{#if allow && files.length}<Deferred
		{lang}
		title={zh ? '上传文件' : 'Upload files'}
		load={() => openView('drive/Uploader', () => import('../drive/Uploader.svelte'))}
		close={() => (files = [])}
	>
		{#snippet children(dialog)}<dialog.default
				{lang}
				{session}
				{files}
				imagesOnly
				destination="compass"
				onclose={(items) => {
					files = []
					pick(items)
				}}
			/>{/snippet}
	</Deferred>{/if}

<style>
	.summary {
		display: grid;
		gap: 0.75rem;
		margin: 0;
	}
	.summary dt {
		font-weight: 650;
	}
	.summary dd {
		margin: 0.15rem 0 0;
		overflow-wrap: anywhere;
		white-space: pre-wrap;
	}
	.editor-page {
		display: grid;
		grid-template-columns: 1fr;
		gap: 15px;
	}
	.conflict h2 {
		margin: 0;
		font-size: 1.15rem;
		scroll-margin-block-start: 4.5rem;
	}
	.conflict .summary {
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr));
	}
	.changed-field {
		margin-inline-start: 0.5rem;
		color: var(--muted);
		font-size: 0.75rem;
	}
	.layout {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 18px;
		align-items: start;
	}
	fieldset,
	.preview {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 13px;
		margin: 0;
	}
	.preview {
		position: sticky;
		top: 10px;
	}
	.calm {
		margin: 0;
	}
	.submit {
		position: sticky;
		bottom: 0;
		padding: 12px;
		background: var(--surface);
		border-top: 1px solid var(--ink);
	}
	.submit.reviewing {
		position: static;
	}
	.hidden-input {
		position: absolute;
		height: 1px;
		width: 1px;
		opacity: 0;
	}
	.line label:focus-within {
		outline: 2px solid var(--blue);
	}
	.focus {
		position: relative;
		cursor: crosshair;
		max-width: 100%;
		margin-inline: auto;
		padding: 0;
		border: 0;
	}
	.focus img {
		display: block;
		width: auto;
		max-height: 38dvh;
		max-width: 100%;
		touch-action: none;
	}
	.focus i {
		pointer-events: none;
		position: absolute;
		transform: translate(-50%, -50%);
		border: 3px solid white;
		box-shadow: 0 0 0 2px #121212;
		border-radius: 50%;
		width: 18px;
		height: 18px;
		background: var(--accent);
	}
	@container compass (max-width:855px) {
		.layout {
			grid-template-columns: minmax(0, 1fr);
		}
		.preview {
			position: static;
		}
		.editor-page {
			grid-template-columns: minmax(0, 1fr);
		}
	}
</style>
