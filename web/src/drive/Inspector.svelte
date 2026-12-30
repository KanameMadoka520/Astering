<script lang="ts">
	import { onMount } from 'svelte'
	import { ArrowUpRight, Download, LockKeyhole, RotateCcw, Trash2, Pin, Expand } from '@lucide/svelte'
	import type { DriveUsage, DriveChangeWritable } from '@sdk/types.gen'
	import type { Lang } from '../board/types'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Session } from '../core/session'
	import { zoneFor } from '../history/dates'
	import { save, download, invalidateDrive, references, guard } from './service'
	import { previews } from './previews'
	import {
		size,
		formatDate,
		trashed,
		titleValid,
		suggestions,
		usageLabels,
		locationFor,
		explain,
		failure,
		type Entry,
		type Reason,
	} from './model'
	import Modal from './Modal.svelte'
	import Thumb from './Thumb.svelte'
	import Original from './Original.svelte'
	import { cameraHint } from '../core/cameraPhoto'
	import { canOpen } from './original'
	let viewing = $state(false)
	let {
		session,
		lang,
		nav,
		item,
		categories,
		onclose,
	}: {
		session: Session
		lang: Lang
		nav: Navigation
		item: Entry
		categories: string[]
		onclose: () => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let camera = $derived(!item.purging && cameraHint(item.file.mime, item.file.name))
	let owner = $derived(session.user.name || session.user.username || '#' + session.user.id)
	let zone = $derived(zoneFor(session.user.settings?.timezone))
	let trash = $derived(trashed(item))
	let expandName = $state(false)
	let shortened = $derived.by(() => {
		const chars = Array.from(item.file.name)
		if (chars.length <= 56) return
		return chars.slice(0, 28).join('') + '…' + chars.slice(-16).join('')
	})
	const filenameId = $props.id()
	let title = $derived(zh ? '详情与使用位置' : 'Details and references')
	let name = $state(''),
		pinned = $state(false),
		category = $state('')
	let dirty = $derived(
		name.trim() !== item.file.name || category.trim() !== item.category || pinned !== item.pinned,
	)
	const lifetime = new AbortController()
	let referenceRequest: AbortController | undefined
	let access = $state.raw<DriveUsage[]>()
	let refsFailed = $state<Reason>()
	let failed = $state<Reason>()
	let mode = $state<'detail' | 'trash' | 'purge'>('detail')
	let busy = $state(false),
		downloading = $state(false)
	let confirmed = $state(false),
		confirmation = $state('')
	let invalid = $state(false)
	let signal = $derived(AbortSignal.any([lifetime.signal, session.signal]))
	onMount(() => {
		const leave = nav.guard(() => !busy)
		const revalidate = () => {
			if (!document.hidden && !busy) void check()
		}
		name = item.file.name
		category = item.category
		pinned = item.pinned
		void check()
		document.addEventListener('visibilitychange', revalidate)
		window.addEventListener('online', revalidate)
		return () => {
			document.removeEventListener('visibilitychange', revalidate)
			window.removeEventListener('online', revalidate)
			leave()
			lifetime.abort()
		}
	})
	async function check() {
		referenceRequest?.abort()
		const request = new AbortController()
		referenceRequest = request
		const checking = AbortSignal.any([signal, request.signal])
		access = undefined
		refsFailed = undefined
		confirmed = false
		confirmation = ''
		try {
			const found = await references(session, item.file_id, checking)
			if (!checking.aborted) access = found
		} catch (err) {
			if (!checking.aborted) refsFailed = failure(err, false)
		}
	}
	async function startReview() {
		if (!access || invalid || busy) return
		mode = trash ? 'purge' : 'trash'
		await check()
	}
	async function receive() {
		if (downloading || busy || item.purging) return
		downloading = true
		failed = undefined
		try {
			await download(session, item, signal)
		} catch (err) {
			if (!signal.aborted) failed = failure(err, false)
		} finally {
			downloading = false
		}
	}
	let ready = $derived(
		!invalid &&
			!busy &&
			!!access &&
			(mode === 'purge'
				? !access.length && confirmation === item.file.name
				: mode === 'trash'
					? confirmed || !access.length
					: false),
	)
	async function commit(action: NonNullable<DriveChangeWritable['action']>) {
		if (invalid || busy || downloading) return
		if (action === 'edit' && (!dirty || trash || !validCategory || !titleValid(name))) return
		if (action === 'restore' && (!trash || item.purging)) return
		if ((action === 'trash' || action === 'purge') && (!ready || mode !== action)) return
		busy = true
		failed = undefined
		try {
			await save(
				session,
				item,
				{
					action,
					name: name.trim(),
					pinned,
					category: category.trim(),
					revision: item.revision,
					confirm: action === 'purge' || (action === 'trash' && confirmed),
					confirm_name: action === 'purge' ? confirmation : '',
				},
				signal,
			)
			guard(session, signal)
			if (action === 'purge') previews(session).evict(item.file_id)
			await invalidateDrive(session)
			guard(session, signal)
			onclose()
		} catch (err) {
			if (signal.aborted) return
			invalid = true
			failed = failure(err)
			await invalidateDrive(session)
		} finally {
			busy = false
		}
	}
	let validCategory = $derived(Array.from(category.trim()).length <= 120)
</script>

<Modal
	{title}
	{lang}
	close={onclose}
	locked={busy}
	kicker={'FILE / ' + String(item.file_id).padStart(6, '0') + ' · REV ' + item.revision}
>
	<div class="summary">
		{#if mode === 'detail' && (canOpen(item) || camera)}
			<button
				class="sample open"
				disabled={busy || downloading}
				aria-haspopup="dialog"
				onclick={() => (viewing = true)}
			>
				<Thumb {session} {item} full />
				<span class="expand">
					<Expand size={14} />{camera
						? zh
							? '查看预览'
							: 'View preview'
						: zh
							? '查看原图'
							: 'View original'}
				</span>
			</button>
		{:else}
			<div class="sample"><Thumb {session} {item} full /></div>
		{/if}
		<div>
			<h3 id={filenameId} class="row-name" dir="auto" title={item.file.name}>
				{mode === 'detail' && shortened && !expandName ? shortened : item.file.name}
			</h3>
			{#if mode === 'detail' && shortened}
				<button
					type="button"
					class="full-name"
					aria-expanded={expandName}
					aria-controls={filenameId}
					onclick={() => (expandName = !expandName)}
				>
					{expandName ? (zh ? '收起文件名' : 'Collapse name') : zh ? '展开完整文件名' : 'Show full name'}
				</button>
			{/if}
			<div class="hint">{size(item.file.size)} · {item.file.mime}</div>
			<div class="hint">{zh ? '所有者' : 'Owner'} · {owner}</div>
			<div class="hint">
				{trash ? (zh ? '回收于' : 'Trashed') : zh ? '上传于' : 'Added'} · {formatDate(
					trash ? item.trashed_at : item.file.created,
					lang,
					zone,
					true,
				)}
			</div>
			{#if !item.purging}<button class="action frame" disabled={busy || downloading} onclick={receive}>
					<Download size={15} />{downloading
						? zh
							? '正在下载…'
							: 'Downloading…'
						: zh
							? '下载文件'
							: 'Download'}
				</button>{/if}
		</div>
	</div>
	{#if mode === 'detail' && !trash}
		<section class="edit">
			<label class="field">
				{zh ? '文件名' : 'Name'}<input
					maxlength="510"
					bind:value={name}
					disabled={busy || invalid}
					spellcheck="false"
					aria-invalid={!titleValid(name)}
				/>
			</label>
			{#if !titleValid(name)}<p class="issue">
					{zh ? '请填写有效文件名，不含路径。' : 'Enter a file name without a path.'}
				</p>{/if}
			<div class="group">
				<label class="field">
					{zh ? '分类' : 'Category'}<input
						maxlength="240"
						list="drive-categories"
						aria-invalid={!validCategory}
						placeholder={zh ? '输入新分类或留空清除' : 'Enter a category or clear it'}
						bind:value={category}
						disabled={busy || invalid}
					/>
				</label>
				<label class="check">
					<input type="checkbox" bind:checked={pinned} disabled={busy || invalid} /><Pin size={14} />{zh
						? '置顶'
						: 'Pin'}
				</label>
			</div>
			{#if !validCategory}<p class="issue">
					{zh ? '分类最多 120 个字符。' : 'A category can have up to 120 characters.'}
				</p>{/if}
			<datalist id="drive-categories">
				{#each suggestions(categories, category) as text}<option value={text}></option>{/each}
			</datalist>
		</section>
	{/if}
	<section class="where">
		<h3>
			{zh ? '使用位置' : 'Used in'}{#if access}
				· {access.length}{/if}
		</h3>
		{#if refsFailed}
			<p role="alert" class="issue">{explain(refsFailed, lang)}</p>
			<button class="action frame" onclick={check}>{zh ? '重新检查' : 'Check again'}</button>
		{:else if !access}
			<p role="status">
				{zh ? '正在核对任务、会话和其他引用…' : 'Checking tasks, chats and other references…'}
			</p>
		{:else if !access.length}
			<p class="hint">{zh ? '未发现引用。' : 'No references found.'}</p>
		{:else}
			<ul>
				{#each access as usage}
					{const destination = $derived(locationFor(usage))}
					{const kind = $derived(
						usage.kind && Object.hasOwn(usageLabels, usage.kind)
							? usageLabels[usage.kind][zh ? 0 : 1]
							: zh
								? '其他位置'
								: 'Other',
					)}
					<li>
						{#if destination}
							<a
								href={destination}
								onclick={(e) => {
									if (!busy && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
										e.preventDefault()
										onclose()
										nav.go(destination)
									}
								}}
							>
								<span>{kind} · {usage.title}</span><ArrowUpRight size={16} />
							</a>
						{:else if usage.restricted}<LockKeyhole size={15} />{zh
								? '仅显示引用，当前无查看权限'
								: 'Private reference outside your access'}
						{:else}{kind} · {usage.title}{/if}
					</li>
				{/each}
			</ul>
		{/if}
	</section>
	<details class="rules">
		<summary>{zh ? '归属与删除规则' : 'Ownership and deletion rules'}</summary>
		<p>
			{zh
				? '在任务、会话等位置重复使用时，网盘仍只保留一份原件。每个位置的权限决定谁能查看文件。只有你能浏览自己的网盘。'
				: 'Reusing a file in tasks, chats or other places keeps one original. Each location controls who can see the file. Only you can browse your Drive.'}
		</p>
		<p>
			{zh
				? '解除每个位置的引用后才能永久删除原件。'
				: 'Permanent deletion requires removing every reference to the original.'}
		</p>
	</details>
	<div class="notice">
		{zh
			? '删除对话或从正文移除插图，只解除对应位置的引用。任务附件与网盘原件会保留。'
			: 'Removing a chat or an inline image only removes that reference. Task attachments and the original stay available.'}
		{#if trash || mode === 'trash'}{zh
				? '回收站仍占空间，已有附件可继续使用。请先解除所有引用再永久删除。'
				: 'Trashed files take up storage. Existing attachments remain available. Remove all references before deleting permanently.'}{/if}
	</div>
	{#if mode === 'trash' && access?.length}
		<label class="check">
			<input type="checkbox" bind:checked={confirmed} />{zh
				? '已核对使用位置，仍要移入回收站'
				: 'I checked these references and still want to move the file to trash.'}
		</label>
	{:else if mode === 'purge' && access && !access.length}
		<label class="field confirm">
			{zh
				? '此操作无法撤销。请输入完整文件名确认。'
				: 'This cannot be undone. Type the full file name to confirm.'}
			<input bind:value={confirmation} autocomplete="off" spellcheck="false" autocapitalize="off" />
		</label>
	{/if}
	{#if item.purging}<p class="issue">
			{zh ? '上次清理未完成，请核实文件名后重试。' : 'Removal incomplete. Verify the name and try again.'}
		</p>{/if}
	{#snippet footer()}
		{#if failed}<p class="issue" role="alert">{explain(failed, lang)}</p>{/if}
		{#if invalid}
			<button class="action solid" onclick={onclose}>{zh ? '返回列表' : 'Back to files'}</button>
		{:else if mode === 'detail'}
			<button
				class="action critical"
				disabled={busy || downloading || !access || (trash && !!access.length)}
				onclick={startReview}
			>
				<Trash2 size={16} />{trash
					? zh
						? '永久删除'
						: 'Delete permanently'
					: zh
						? '移入回收站'
						: 'Move to trash'}
			</button>
			{#if !trash}
				<button
					class="action solid"
					disabled={busy || downloading || !dirty || !validCategory || !titleValid(name)}
					onclick={() => commit('edit')}
				>
					{zh ? '保存修改' : 'Save changes'}
				</button>
			{:else if !item.purging}
				<button class="action solid" disabled={busy || downloading} onclick={() => commit('restore')}>
					<RotateCcw size={16} />{zh ? '恢复文件' : 'Restore'}
				</button>
			{/if}
		{:else}
			<button class="action" disabled={busy} onclick={() => (mode = 'detail')}>{zh ? '返回' : 'Back'}</button>
			<button
				class="action danger"
				disabled={!ready || downloading}
				onclick={() => commit(trash ? 'purge' : 'trash')}
			>
				{trash
					? zh
						? '确认永久删除'
						: 'Confirm permanent deletion'
					: zh
						? '确认移入回收站'
						: 'Confirm move to trash'}
			</button>
		{/if}
	{/snippet}
</Modal>
{#if viewing}
	<Original {camera} {session} {item} {zh} close={() => (viewing = false)} />
{/if}

<style>
	.rules {
		font-size: 0.84rem;
		line-height: 1.5;
	}
	.rules summary {
		width: fit-content;
		cursor: pointer;
		color: var(--blue);
	}
	.rules p {
		margin-block: 0.45rem 0;
		color: var(--muted);
	}
	.full-name {
		min-height: 40px;
		color: var(--blue);
		font-size: 0.84rem;
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	h3 {
		margin: 0 0 5px;
		font-size: 1rem;
	}
	.summary {
		display: grid;
		grid-template-columns: 30% minmax(0, 1fr);
		gap: 16px;
		align-items: center;
	}
	.summary .action {
		margin-top: 8px;
	}
	.sample {
		height: clamp(110px, 21vh, 170px);
	}
	.open {
		position: relative;
		cursor: zoom-in;
		border: 1px solid var(--line);
	}
	.expand {
		position: absolute;
		display: flex;
		align-items: center;
		gap: 5px;
		right: 6px;
		bottom: 6px;
		background: #101318db;
		color: #fff;
		padding: 6px 9px;
		font-size: 0.8125rem;
		font-weight: 650;
		line-height: 1.35;
	}
	.open:hover .expand,
	.open:active .expand {
		background: var(--blue);
		color: var(--surface);
	}
	.edit {
		display: grid;
		gap: 12px;
		border-top: 1px solid var(--line);
		margin-top: 16px;
		padding-top: 16px;
	}
	.group {
		display: grid;
		grid-template-columns: 1fr auto;
		align-items: end;
		gap: 16px;
	}
	.where {
		padding: 14px 0;
		border-top: 1px solid var(--line);
		margin-top: 16px;
	}
	.where ul {
		list-style: none;
		padding: 0;
		margin: 0;
	}
	.where li,
	.where a {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 36px;
	}
	.where li + li {
		border-top: 1px solid var(--dim);
	}
	.where a {
		justify-content: space-between;
		color: var(--blue);
		text-decoration: none;
		width: 100%;
	}
	.where a:hover {
		text-decoration: underline;
	}
	.confirm {
		margin-top: 12px;
	}
	.issue {
		margin: 0;
		flex-basis: 100%;
	}
	.critical {
		margin-right: auto;
	}
	@media (max-width: 365px) {
		.action.critical,
		.action.solid {
			font-size: 0.8125rem;
			padding-inline: 6px;
			gap: 5px;
		}
	}
	@media (max-width: 450px) {
		.summary {
			grid-template-columns: 1fr;
			gap: 10px;
		}
		.sample {
			height: 100px;
		}
		.open {
			height: clamp(124px, 20dvh, 180px);
		}
	}
</style>
