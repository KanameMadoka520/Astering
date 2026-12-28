<script lang="ts">
	import Deferred from '../shell/Deferred.svelte'
	import { openView } from '../core/viewLoader'
	import { reserveLauncher } from '../conversations/launcher'
	import { createQuery } from '@tanstack/svelte-query'
	import { onMount, onDestroy, untrack } from 'svelte'
	import { ImagePlus, FolderOpen, Save, X } from '@lucide/svelte'
	import { can, id, library, problem, spaceForm, themes, type Context, type Space, type Entry } from './model'
	import { teams, saveBook } from './api'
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
	const focusHint = $props.id()
	const starting = spaceForm(initial)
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
	let shared = $derived(initial ? !!original.team_id : team)
	let allow = $derived(!initial || can(space?.max_permission ?? 0).manage)
	let valid = $derived(
		!!fields.title.trim() &&
			runeLength(fields.title.trim()) <= COMPASS_LIMITS.spaceTitle &&
			runeLength(fields.motto) <= COMPASS_LIMITS.motto &&
			utf8Bytes(fields.introduction) <= COMPASS_LIMITS.introductionBytes &&
			(!shared || fields.team_id > 0),
	)
	const groups = createQuery(() => ({ ...teams(session), enabled: !initial && team }))
	const life = new AbortController()
	let bypass = false
	let base = $state(initial?.revision)
	let stale = $derived(!!space && base !== undefined && space.revision > base)
	let badFocus = $state(false)
	let key = $state(0)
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
	async function save() {
		if (!valid || !allow || busy || stale || badFocus || (initial && !changed)) return
		busy = true
		error = ''
		saved = false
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
			error = problem(e, zh)
			if (initial && (e as { status: number })?.status === 409)
				void session.cache.invalidateQueries({ queryKey: ['compass', 'space', initial.id] })
		} finally {
			busy = false
		}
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

<div class="cs-page">
	<div class="cs-inner editor-page">
		<h1 class="cs-title">{initial ? (zh ? '空间设置' : 'Space settings') : zh ? '新建空间' : 'New space'}</h1>
		{#if allow}
			<div class="layout">
				<fieldset class="cs-paper" disabled={busy}>
					<label class="cs-label">
						{zh ? '空间名称' : 'Space name'}<input
							bind:value={fields.title}
							placeholder={zh ? '例如，远行手记' : 'Field journal'}
						/>
					</label>
					<label class="cs-label">
						{zh ? '座右铭' : 'Motto'}<textarea rows="3" bind:value={fields.motto}></textarea>
					</label>
					<label class="cs-label">
						{zh ? '视觉主题' : 'Theme'}<select bind:value={fields.theme}>
							{#each COMPASS_THEMES as t}<option value={t}>{themes[t][zh ? 0 : 1]}</option>{/each}
						</select>
					</label>
					<div>{zh ? '序言' : 'Preface'}</div>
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
									disabled={busy}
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
								{zh ? '选择你管理的团队' : 'Choose a team you manage'}
								<select bind:value={fields.team_id} disabled={groups.isPending}>
									<option value={0}>{zh ? '请选择' : 'Select'}</option>
									{#each groups.data ?? [] as group}<option value={group[0]}>{group[1]}</option>{/each}
								</select>
							</label>
							{#if groups.isError}<button class="action frame" onclick={() => groups.refetch()}>
									{zh ? '读取失败，重试' : 'Retry'}
								</button>
							{:else if groups.data && !groups.data.length}<p class="issue">
									{zh ? '尚无可管理的团队。' : 'You do not manage any teams yet.'}
								</p>{/if}
						{/if}
					{/if}
					<p class="calm">
						{shared
							? zh
								? '当前团队成员可阅读、编辑并添加条目。团队管理员可设置空间并永久删除回收站条目。'
								: 'Current team members can read and write entries. Team admins can manage settings and permanently delete trashed entries.'
							: zh
								? '私人空间仅本人可见。'
								: 'Only you can open this private space.'}
						{zh
							? '创建后不能更换所属团队或更改共享方式。'
							: 'Ownership and sharing mode are fixed when created.'}
					</p>
				</fieldset>
				<div class="preview">
					<Poster
						{lang}
						{session}
						space={initial?.id}
						title={fields.title}
						motto={fields.motto}
						theme={fields.theme}
						file={fields.background_file_id}
						x={fields.background_focus_x}
						y={fields.background_focus_y}
						scrim={fields.background_scrim}
					/>
					{#if initial}
						<div class="line">
							<label class="action frame">
								<ImagePlus size={16} />{zh ? '上传背景' : 'Upload background'}
								<input
									type="file"
									accept="image/jpeg,image/png,image/webp,image/gif"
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
					{:else}<p class="calm">
							{zh
								? '空间创建后可在设置中选用网盘图片作背景。'
								: 'Choose a Drive background in settings after creating your space.'}
						</p>{/if}
				</div>
			</div>
			<div class="line submit" {@attach reserveLauncher}>
				{#if stale && space}<p class="issue">
						{zh ? '空间设置已有更新，请选择下一步。' : 'A newer version is available.'}
					</p>
					<button
						class="action frame"
						onclick={() => {
							original = spaceForm(space)
							fields = { ...original }
							base = space?.revision
							key++
							error = ''
						}}
					>
						{zh ? '采用最新设置' : 'Use latest'}
					</button>
					<button
						class="action frame"
						onclick={() => {
							original = spaceForm(space)
							base = space?.revision
							error = ''
						}}
					>
						{zh ? '保留草稿，手动保存' : 'Keep draft and save manually'}
					</button>
				{:else if error}<span class="issue" role="alert">{error}</span>
				{:else if saved && !changed}<span role="status">{zh ? '已保存设置' : 'Settings saved'}</span>
				{:else if !valid}<small>
						{zh
							? '名称 1–80 字，座右铭最多 600 字，序言不超过 64 KiB。'
							: 'Use a 1–80 character title, a motto up to 600 characters and a preface up to 64 KiB.'}
					</small>{/if}
				<div class="grow"></div>
				<button
					class="action yellow"
					disabled={busy || !valid || badFocus || stale || (!!initial && !changed)}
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
				</button>
			</div>
		{:else}<p class="issue">
				{zh ? '只有空间管理员可以设置空间。' : 'Only space managers can change the settings.'}
			</p>{/if}
	</div>
</div>
{#if picker}<Deferred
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
{#if files.length}<Deferred
		{lang}
		title={zh ? '上传文件' : 'Upload files'}
		load={() => openView('drive/Uploader', () => import('../drive/Uploader.svelte'))}
		close={() => (files = [])}
	>
		{#snippet children(dialog)}<dialog.default
				{lang}
				{session}
				{files}
				onclose={(items) => {
					files = []
					pick(items)
				}}
			/>{/snippet}
	</Deferred>{/if}

<style>
	.editor-page {
		display: grid;
		grid-template-columns: 1fr;
		gap: 15px;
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
