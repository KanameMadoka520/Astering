<script lang="ts">
	import { onMount, untrack } from 'svelte'
	import { Archive, Check, X, Star, CornerDownRight, ArchiveRestore, CircleCheckBig } from '@lucide/svelte'
	import type { Lang, Project } from '../board/types'
	import { Failure, type Session } from '../core/session'
	import { saveProject, completeProject, archiveProject, subtree } from '../core/projects'
	let {
		session,
		lang,
		projects,
		current,
		close,
	}: {
		session: Session
		lang: Lang
		projects: Project[]
		current?: Project
		close: (created?: Project) => void
	} = $props()
	const original = untrack(() => current)
	const colors = [
		'',
		'0577c6',
		'05858c',
		'457648',
		'934cbc',
		'dc471a',
		'df8a11',
		'c53460',
		'546174',
		'282c34',
	]
	let zh = $derived(lang === 'zh-CN')
	let title = $state(original?.title ?? ''),
		identifier = $state(original?.identifier ?? ''),
		parent = $state(original?.parent_project_id ?? 0),
		color = $state(original?.hex_color ?? ''),
		fav = $state(original?.is_favorite ?? false)
	let dialog = $state<HTMLDialogElement>(),
		busy = $state(false),
		problem = $state(''),
		confirm = $state<'archive' | 'complete' | 'move' | null>(original?.is_archived ? 'archive' : null)
	const creating = !original
	let changedParent = $derived(!!original && parent !== (original.parent_project_id ?? 0))
	let changed = $derived(
		!!original &&
			(changedParent ||
				title !== original.title ||
				color !== original.hex_color ||
				fav !== original.is_favorite ||
				identifier !== original.identifier),
	)
	let excluded = $derived(original?.id ? subtree(projects, original.id) : new Set<number>())
	let editable = $derived(
		projects.filter(
			(p) => !p.is_archived && !excluded.has(p.id!) && (p.max_permission ?? 0) >= (creating ? 1 : 2),
		),
	)
	let heading = $derived(creating ? (zh ? '新建项目' : 'Create project') : zh ? '编辑项目' : 'Edit project')
	onMount(() => {
		dialog?.showModal()
	})
	async function submit(e: SubmitEvent) {
		e.preventDefault()
		if (busy) return
		problem = ''
		busy = true
		try {
			if (changedParent && !confirm) {
				confirm = 'move'
				return
			}
			if (confirm === 'archive' && original) {
				await archiveProject(session, original)
				close()
			} else if (confirm === 'complete' && original) {
				await completeProject(session, original, !original.is_completed)
				close()
			} else {
				const data = await saveProject(
					session,
					{
						title: title.trim(),
						identifier: identifier.trim(),
						hex_color: color,
						is_favorite: fav,
						...(creating || changedParent ? { parent_project_id: parent } : {}),
					},
					original,
				)
				close(creating ? data : undefined)
			}
		} catch (error) {
			if (error instanceof Failure && error.code === 3013)
				problem = zh
					? '请先在账户设置中更换默认项目。'
					: 'Choose another default project in account settings first.'
			else if (error instanceof Failure && error.code === 3016)
				problem = zh ? '请先恢复上级项目。' : 'Restore the parent project first.'
			else if (error instanceof Failure && [3010, 3011].includes(error.code ?? 0))
				problem = zh ? '上级项目不能是自身或自己的子项目。' : 'Choose a parent outside this branch.'
			else if (error instanceof Failure && error.code === 3007)
				problem = zh ? '这个项目编号已被使用，请换一个。' : 'That project code is already in use.'
			else if (error instanceof Failure && error.status === 409)
				problem = zh
					? '这个项目刚被修改，请核对后重新编辑。'
					: 'This project has changed. Review it before editing again.'
			else if (error instanceof Failure && error.status === 403)
				problem = zh ? '当前账号无权更改此项目。' : 'This account cannot change the project.'
			else
				problem = zh
					? '无法确认保存结果，请检查项目列表。'
					: 'Could not confirm the change. Check the project list.'
		} finally {
			busy = false
		}
	}
</script>

<dialog
	bind:this={dialog}
	aria-label={heading}
	oncancel={(e) => {
		e.preventDefault()
		if (!busy) close()
	}}
>
	<form onsubmit={submit}>
		<header>
			<h2>{heading}</h2>
			<button
				class="icon-key"
				type="button"
				disabled={busy}
				aria-label={zh ? '关闭' : 'Close'}
				onclick={() => close()}
			>
				<X size={20} />
			</button>
		</header>
		{#if confirm && original}
			<h3>{original.title}</h3>
			{#if confirm === 'archive'}
				<p>
					{original.is_archived
						? zh
							? '恢复这个项目及其子项目，成员将可以按原权限编辑。'
							: 'Restore this project and all its subprojects. Members regain their editing access.'
						: zh
							? '归档这个项目及其子项目。全部任务将变为只读，可在项目目录的「已归档」中恢复。'
							: 'Archive this project and its subprojects. Tasks become read-only. You can restore them under Archived.'}
				</p>
			{:else if confirm === 'move'}
				<p>
					{zh ? '移至' : 'Move to'}
					<strong>{editable.find((p) => p.id === parent)?.title || (zh ? '顶层' : 'Top level')}</strong>
				</p>
				<p>
					{zh
						? '整个分支的继承权限将随上级项目变化。仅通过旧上级访问的成员可能失去权限。'
						: 'The entire branch inherits access from its new parent. Members may lose access through the old parent.'}
				</p>
			{:else}
				<p>
					{original.is_completed
						? zh
							? '重新打开项目后，之前的完成记录仍然保留。'
							: 'The previous completion stays in the timeline.'
						: zh
							? '将记录一次项目完成。子项目和任务保持原状态。'
							: 'A completion will be recorded. Tasks and subprojects keep their current status.'}
				</p>
			{/if}
		{:else}
			<label>
				{zh ? '项目名称' : 'Name'}<input
					name="title"
					type="text"
					required
					maxlength="250"
					bind:value={title}
				/>
			</label>
			<label>
				{zh ? '项目编号（可选）' : 'Project code (optional)'}<input
					name="identifier"
					type="text"
					maxlength="10"
					spellcheck="false"
					bind:value={identifier}
				/>
			</label>
			{#if (creating && editable.length) || (original?.max_permission === 2 && (editable.length || original.parent_project_id))}
				<label>
					{zh ? '上级项目' : 'Parent project'}<select bind:value={parent}>
						<option value={0}>{zh ? '无上级项目' : 'Top level'}</option>
						{#if original?.parent_project_id && !editable.some((p) => p.id === original?.parent_project_id)}
							<option disabled value={original.parent_project_id}>
								{projects.find((p) => p.id === original?.parent_project_id)?.title ??
									(zh ? '当前上级项目' : 'Current parent')}
							</option>
						{/if}
						{#each editable as p (p.id)}<option value={p.id}>{p.title}</option>{/each}
					</select>
				</label>
				{#if parent}<small>
						<CornerDownRight size={14} />{zh
							? '上级项目成员将按已有权限访问这个子项目。'
							: 'Members inherit access from the parent project.'}
					</small>{/if}
			{/if}
			<fieldset>
				<legend>{zh ? '项目颜色' : 'Project color'}</legend>
				{#each colors as c}
					<button
						class="swatch"
						type="button"
						aria-label={c ? '#' + c : zh ? '无颜色' : 'No color'}
						aria-pressed={color === c}
						onclick={() => (color = c)}
					>
						<span style:background={c ? '#' + c : 'transparent'}>
							{#if !c}<X size={18} />{:else if c === color}<Check size={18} />{/if}
						</span>
					</button>
				{/each}
				<input
					type="color"
					aria-label={zh ? '自定颜色' : 'Custom color'}
					value={'#' + (color || '0577c6')}
					oninput={(e) => (color = e.currentTarget.value.slice(1))}
				/>
			</fieldset>
			<button type="button" class="action pin" aria-pressed={fav} onclick={() => (fav = !fav)}>
				<Star size={16} fill={fav ? 'currentColor' : 'none'} />{zh ? '收藏项目' : 'Favorite project'}
			</button>
			{#if original && !changed}
				<button
					type="button"
					class="action"
					onclick={() => {
						problem = ''
						confirm = 'archive'
					}}
				>
					<Archive size={16} />{zh ? '归档项目' : 'Archive project'}
				</button>
			{/if}
			{#if original?.max_permission === 2 && !changed}
				<button
					type="button"
					class="action"
					onclick={() => {
						problem = ''
						confirm = 'complete'
					}}
				>
					{#if original?.is_completed}<ArchiveRestore size={16} />{zh
							? '重新打开'
							: 'Reopen'}{:else}<CircleCheckBig size={16} />{zh ? '标记项目完成' : 'Complete project'}{/if}
				</button>
			{/if}
		{/if}
		{#if problem}<p class="issue" role="alert">{problem}</p>{/if}
		<footer>
			<button
				type="button"
				class="action"
				disabled={busy}
				onclick={() => {
					problem = ''
					if (confirm && !original?.is_archived) confirm = null
					else close()
				}}
			>
				{zh ? '取消' : 'Cancel'}
			</button>
			<button class="action primary" type="submit" disabled={busy}>
				{busy
					? zh
						? '保存中…'
						: 'Saving…'
					: confirm
						? zh
							? '确认'
							: 'Confirm'
						: creating
							? zh
								? '创建并打开'
								: 'Create and open'
							: zh
								? '保存'
								: 'Save'}
			</button>
		</footer>
	</form>
</dialog>

<style>
	dialog {
		width: min(440px, calc(100vw - 22px));
		max-width: none;
		max-height: calc(100dvh - 26px);
		border: 1px solid var(--ink);
		background: var(--surface);
		color: var(--ink);
		padding: 0;
	}
	dialog::backdrop {
		background: #12182264;
	}
	form {
		padding: 18px 22px;
		overflow-wrap: anywhere;
	}
	header,
	footer {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 14px;
	}
	header {
		border-top: 4px solid var(--ink);
		padding-top: 10px;
	}
	h2 {
		font-size: 1.42rem;
		margin: 0;
	}
	label,
	legend {
		font-size: 0.875rem;
		font-weight: 650;
		padding: 0;
	}
	label {
		display: block;
		margin: 16px 0 6px;
	}
	input[type='text'],
	select {
		display: block;
		background: var(--paper);
		border: 1px solid var(--line);
		border-bottom: 2px solid var(--muted);
		padding: 10px;
		font-size: 1rem;
		font-weight: 440;
		margin-top: 6px;
		color: var(--ink);
		width: 100%;
		height: 44px;
	}
	small {
		color: var(--muted);
		display: block;
	}
	fieldset {
		padding: 4px 0;
		margin: 16px 0 8px;
		min-width: 0;
		border: 0;
	}
	.swatch,
	input[type='color'] {
		vertical-align: middle;
		width: 35px;
		height: 40px;
		padding: 4px;
	}
	.swatch span {
		display: grid;
		place-items: center;
		width: 25px;
		height: 25px;
		border: 1px solid var(--line);
	}
	.swatch[aria-pressed='true'] span {
		outline: 2px solid var(--ink);
		outline-offset: 2px;
	}
	.swatch:not(:first-of-type) {
		color: white;
	}
	.pin[aria-pressed='true'] {
		color: var(--blue);
	}
	footer {
		margin-top: 18px;
		border-top: 1px solid var(--line);
		padding-top: 14px;
	}
	@media (pointer: coarse) {
		.swatch,
		input[type='color'] {
			width: 44px;
			height: 44px;
		}
	}
</style>
