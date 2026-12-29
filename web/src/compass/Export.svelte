<script lang="ts">
	import { onDestroy } from 'svelte'
	import { Download } from '@lucide/svelte'
	import Modal from '../drive/Modal.svelte'
	import { downloadBlob, guard } from '../drive/service'
	import { compassExportBaseName, compassEntryToMarkdown, compassSpaceToMarkdown } from './exportMarkdown'
	import { buildCompassBundle, compassBodiesImageIds } from './exportBundle'
	import { ZipTooLargeError } from './zipStore'
	import { denied, empty, kindName, type Space, type Entry, type Context } from './model'
	import type { MarkdownImageOptions } from './htmlToMarkdown'
	import { entries, entryQuery, spaceQuery } from './api'
	let {
		lang,
		session,
		item,
		space,
		close,
	}: Pick<Context, 'lang' | 'session'> & { item?: Entry; space: Space; close: () => void } = $props()
	let zh = $derived(lang === 'zh-CN')
	let files = $state(true),
		busy = $state(false),
		done = $state(0),
		total = $state(0),
		phase = $state(''),
		error = $state(''),
		cancelled = $state(false),
		missing = $state(0)
	let request: AbortController | undefined
	onDestroy(() => request?.abort())
	function cancel() {
		if (!busy) close()
		else {
			cancelled = true
			request?.abort()
		}
	}
	async function exportAll() {
		if (busy) return
		busy = true
		done = 0
		total = 0
		error = ''
		cancelled = false
		missing = 0
		request = new AbortController()
		const signal = AbortSignal.any([request.signal, session.signal])
		const sid = space.id
		try {
			phase = zh ? '检查空间和版本' : 'Checking space'
			const latest = await spaceQuery(session, sid).queryFn({ signal })
			const selected = item
			const docs: Entry[] = []
			if (selected) {
				const row = await entryQuery(session, selected.id).queryFn({ signal })
				if (row.space_id !== sid || row.revision !== selected.revision) throw new Error('revision')
				docs.push(row)
			} else {
				phase = zh ? '读取条目' : 'Reading entries'
				const seen = new Set<number>()
				for (let page = 1; ; page++) {
					const listed = await entries(session, sid, { ...empty, state: 'all', page }).queryFn({ signal })
					if (page === 1) total = listed.total
					if (total !== listed.total) throw new Error('revision')
					for (const row of listed.rows) {
						if (seen.has(row.id)) throw new Error('revision')
						const detail = await entryQuery(session, row.id).queryFn({ signal })
						if (detail.revision !== row.revision || detail.state === 'trashed' || detail.space_id !== sid)
							throw new Error('revision')
						seen.add(row.id)
						docs.push(detail)
						done++
					}
					if (page >= listed.pages) break
				}
				if (docs.length !== total) throw new Error('revision')
			}
			guard(session, signal)
			const imageIds = compassBodiesImageIds(docs.map((row) => row.content))
			const baseName = compassExportBaseName(selected?.title || latest.title)
			const note =
				!files && imageIds.length
					? zh
						? '仅含图片引用。选择包含图片的 ZIP 可离线查看图片。'
						: 'Image references only. Export a ZIP to include media.'
					: undefined
			function markdown(images?: MarkdownImageOptions) {
				return selected
					? compassEntryToMarkdown(docs[0], images, note)
					: compassSpaceToMarkdown(
							latest,
							docs,
							{
								kind: (e) => kindName(e.kind, zh),
								contents: zh ? '目录' : 'Contents',
								exportedFrom: 'Astering / Compass',
								imagesNote: note,
							},
							images,
						)
			}
			let download: { blob: Blob; filename: string; missing: number }
			if (files) {
				phase = zh ? '打包图片' : 'Packing images'
				download = await buildCompassBundle({
					session,
					spaceId: sid,
					baseName,
					imageIds,
					markdown,
					signal,
					missing: (image) =>
						(zh ? '图片不可用' : 'Image unavailable') + ' · ' + (image.alt || '#' + image.fileId),
					onProgress: (i, n) => {
						done = i
						total = n
					},
				})
			} else {
				download = {
					blob: new Blob([markdown()], { type: 'text/markdown;charset=utf-8' }),
					filename: baseName + '.md',
					missing: 0,
				}
			}
			phase = zh ? '确认访问权限' : 'Checking access'
			const scope = spaceQuery(session, sid)
			try {
				await scope.queryFn({ signal })
			} catch (reason) {
				if (denied(reason) && !signal.aborted)
					void session.cache.invalidateQueries({ queryKey: scope.queryKey, exact: true })
				throw reason
			}
			guard(session, signal)
			downloadBlob(session, download.blob, download.filename)
			missing = download.missing
			if (!missing) close()
		} catch (e) {
			if (!signal.aborted)
				error = denied(e)
					? zh
						? '无法访问此条目或空间。'
						: 'You no longer have access to this item or space.'
					: e instanceof ZipTooLargeError
						? zh
							? '图片总大小超过 512 MiB，请改用纯 Markdown。'
							: 'Image archive exceeds 512 MiB. Export Markdown only.'
						: zh
							? '条目有更新或读取失败，请重试。'
							: 'The collection changed or could not be read. Retry.'
		} finally {
			busy = false
		}
	}
</script>

<Modal
	{lang}
	title={item ? (zh ? '导出条目' : 'Export entry') : zh ? '导出空间' : 'Export space'}
	kicker={item?.title || space.title}
	{close}
	locked={busy}
>
	{#if !item}<p>
			{zh
				? '包含书库、归档和目录，不含回收站及历史版本。'
				: 'Includes active and archived entries with an index. Excludes trash and history.'}
		</p>{/if}
	<label class="check">
		<input type="checkbox" bind:checked={files} disabled={busy} />{zh
			? '包含图片，打包为 ZIP'
			: 'Include images in a ZIP'}
	</label>
	<p class="hint">
		{files
			? zh
				? '图片与 Markdown 在本机打包。图片总量上限为 512 MiB。'
				: 'Markdown and up to 512 MiB of images are assembled locally.'
			: zh
				? '仅下载 Markdown，图片位置保留网盘引用。'
				: 'Download only Markdown, retaining Drive image references.'}
	</p>
	{#if busy}<p role="status">{phase} · {done} / {total}</p>{:else if cancelled}<p role="status">
			{zh ? '已取消导出，未保存任何文件。' : 'Export cancelled. Nothing was saved.'}
		</p>{/if}
	{#if error}<p class="issue" role="alert">{error}</p>{/if}
	{#if missing}<p>
			{zh ? '导出中缺失的图片已在原位置标明，数量' : 'Missing images marked in place'} · {missing}
		</p>{/if}
	{#snippet footer()}<button class="action" onclick={cancel}>
			{busy ? (zh ? '取消导出' : 'Cancel') : zh ? '关闭窗口' : 'Close panel'}
		</button>
		<button class="action solid" onclick={exportAll} disabled={busy}>
			<Download size={15} />{files
				? zh
					? '下载 ZIP'
					: 'Download ZIP'
				: zh
					? '下载 Markdown'
					: 'Download Markdown'}
		</button>{/snippet}
</Modal>
