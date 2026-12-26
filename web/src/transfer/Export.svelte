<script lang="ts">
	import { onMount } from 'svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { Archive, Download, RefreshCw, ShieldCheck } from '@lucide/svelte'
	import type { Navigation } from '../core/navigation.svelte'
	import { Failure, type Session } from '../core/session'
	import type { Lang } from '../board/types'
	import { size } from '../drive/model'
	import { zoneFor } from '../history/dates'
	import { zoned } from '../views/schedule'
	import { request, archive, download, streamToFile } from './service'
	import '../integrations/panel.css'
	import '../drive/controls.css'

	let { session, lang, nav }: { session: Session; lang: Lang; nav: Navigation } = $props()
	let zh = $derived(lang === 'zh-CN')
	let direct = $derived(nav.current.name === 'exportDownload')
	let clock = $derived(zoned(zoneFor(session.user.settings?.timezone)))
	let verify = $derived(!!session.user.is_local_user)
	let password = $state(''),
		waiting = $state<string>(),
		last = $state(0),
		time = $state(Date.now())
	let busy = $state<'request' | 'download'>(),
		problem = $state(''),
		status = $state('')
	let controller = $state.raw<AbortController>(),
		received = $state(0),
		expected = $state<number>(),
		speed = $state(0)
	let disk = $state(streamToFile)
	let query = createQuery(() => ({
		...archive(session),
		enabled: !session.guest,
		refetchInterval: waiting !== undefined && time - last < 120000 ? 5000 : false,
		refetchIntervalInBackground: false,
	}))
	let result = $derived(query.isError ? undefined : query.data)
	let revision = $derived(result ? String(result.id) : '')
	let preparing = $derived(waiting !== undefined && (!result || waiting === revision))
	let expired = $derived(!!result?.expires && Date.parse(result.expires) <= time)
	let ready = $derived(!!result && !expired)
	let requestReady = $derived(!query.isPending && !query.isError && (!preparing || time - last >= 120000))
	let percent = $derived(expected ? Math.min(100, Math.floor((received * 100) / expected)) : undefined)
	$effect(() => {
		if (!query.isError && !query.isPending && waiting !== undefined && result && waiting !== revision) {
			waiting = undefined
			status = zh ? '新数据包已准备好。' : 'A new archive is ready.'
		}
	})
	onMount(() => {
		const guard = nav.guard(() => !busy)
		const clear = () => {
			password = ''
			controller?.abort()
		}
		const update = () => {
			if (!document.hidden) time = Date.now()
		}
		const timer = setInterval(update, 5000)
		window.addEventListener('pagehide', clear)
		document.addEventListener('visibilitychange', update)
		return () => {
			clear()
			guard()
			clearInterval(timer)
			window.removeEventListener('pagehide', clear)
			document.removeEventListener('visibilitychange', update)
		}
	})
	function fmt(raw?: string) {
		return clock.local(raw).replace('T', ' ') || '—'
	}
	async function run(kind: 'request' | 'download') {
		if (
			busy ||
			(verify && !password) ||
			(kind === 'request' && !requestReady) ||
			(kind === 'download' && !ready)
		)
			return
		const secret = password
		password = problem = status = ''
		busy = kind
		const c = new AbortController()
		controller = c
		received = speed = 0
		expected = undefined
		let started = performance.now()
		try {
			if (kind === 'request') {
				const before = revision
				await request(session, secret, c.signal)
				waiting = before
				last = time = Date.now()
				await query.refetch()
			} else {
				await download(
					session,
					secret,
					c.signal,
					(done, total) => {
						if (!received) started = performance.now()
						speed = done / Math.max(1, (performance.now() - started) / 1000)
						received = done
						expected = total
					},
					disk,
				)
				status = disk
					? zh
						? '数据包已写入所选文件。'
						: 'Archive written to the selected file.'
					: zh
						? '已交给浏览器下载，请查看下载列表。'
						: 'Check your browser downloads.'
			}
		} catch (error) {
			if (session.signal.aborted) return
			if (error instanceof DOMException && error.name === 'AbortError') {
				status = zh ? '已取消下载。' : 'Download cancelled.'
			} else {
				problem =
					error instanceof Failure && [401, 403].includes(error.status)
						? zh
							? '请检查密码和账户权限。'
							: 'Check your password and access.'
						: kind === 'request'
							? zh
								? '未能确认导出申请。请先刷新查看是否已有数据包。'
								: 'Request unconfirmed. Refresh before requesting again.'
							: zh
								? '未能完整下载数据包，请确认密码、有效期和可用空间。'
								: 'Download incomplete. Check your password, expiry and free space.'
				await query.refetch()
			}
		} finally {
			busy = controller = undefined
		}
	}
</script>

<div class="integration drive-ui">
	<div class="integral">
		<header>
			<div>
				<span class="digits"><span class="tape"></span> ASTERING / ARCHIVE</span>
				<h1>
					{direct ? (zh ? '下载数据包' : 'Download archive') : zh ? '导出个人数据' : 'Export personal data'}
				</h1>
				<p class="hint">@{session.user.username} · {clock.zone}</p>
			</div>
			<button class="action frame" onclick={() => nav.go('/user/settings/general')}>
				{zh ? '个人设置' : 'Account settings'}
			</button>
		</header>
		<section>
			<div class="group spread">
				<h2 class="group"><Archive size={19} />{zh ? '项目与任务数据包' : 'Projects and tasks archive'}</h2>
				<button
					class="action frame"
					aria-label={zh ? '刷新导出状态' : 'Refresh export'}
					disabled={!!busy || query.isFetching}
					onclick={() => query.refetch()}
				>
					<RefreshCw size={17} />
				</button>
			</div>
			{#if query.isError}<p class="issue" role="alert">
					{zh
						? '未能读取导出状态。请检查访问权限或刷新。'
						: 'Export status unavailable. Check access or refresh.'}
				</p>
			{:else if query.isPending}<p role="status">
					{zh ? '正在检查已有数据包…' : 'Checking for previous exports…'}
				</p>
			{:else}
				{#if preparing}
					<p class="notice" role="status">
						{time - last < 120000
							? zh
								? '已提交申请，正在等待新版数据包。可以离开页面，稍后再回来下载。'
								: 'Request accepted. You can leave and return later to download.'
							: zh
								? '服务器尚未返回新数据包。请稍后刷新，避免重复请求。'
								: 'No new archive yet. Refresh later before requesting again.'}
					</p>
				{/if}
				{#if result}
					<div class="stats">
						<strong>{expired ? (zh ? '已过期' : 'Expired') : zh ? '可以下载' : 'Ready'}</strong>
						<b>{size(result.size)}</b>
						<span>{zh ? '生成时间' : 'Created'}<br />{fmt(result.created)}</span>
						<span>{zh ? '有效期至' : 'Expires'}<br />{fmt(result.expires)}</span>
					</div>
				{:else if !preparing}<p class="hint">
						{zh ? '尚无可下载的数据包，请先申请导出。' : 'No archive available. Request an export to begin.'}
					</p>{/if}
				<form
					class="integration-form"
					onsubmit={(e) => {
						e.preventDefault()
						void run(ready ? 'download' : 'request')
					}}
				>
					{#if verify}
						<label class="field">
							{zh ? '当前账户密码' : 'Current password'}
							<input
								type="password"
								bind:value={password}
								autocomplete="current-password"
								required
								disabled={!!busy}
							/>
						</label>
						<p class="hint">
							{zh
								? '申请和下载都需验证身份。提交后立即清空此处密码。'
								: 'Both actions require verification. This field clears on submission.'}
						</p>
					{/if}
					{#if ready && streamToFile}
						<label class="check">
							<input type="checkbox" disabled={!!busy} bind:checked={disk} />{zh
								? '直接写入所选文件，减少大包占用的内存'
								: 'Stream to a chosen file to save memory'}
						</label>
					{/if}
					<div class="group">
						{#if ready}
							<button class="action solid" disabled={!!busy || (verify && !password)}>
								<Download size={16} />{preparing
									? zh
										? '下载上一版 ZIP'
										: 'Download previous ZIP'
									: zh
										? '下载 ZIP'
										: 'Download ZIP'}
							</button>
						{/if}
						<button
							type={ready ? 'button' : 'submit'}
							class={['action', ready ? 'frame' : 'solid']}
							disabled={!!busy || !requestReady || (verify && !password)}
							onclick={(e) => {
								e.preventDefault()
								void run('request')
							}}
						>
							<Archive size={16} />{ready
								? zh
									? '重新申请导出'
									: 'Request fresh export'
								: zh
									? '申请导出'
									: 'Request export'}
						</button>
					</div>
				</form>
			{/if}
			{#if busy}
				<div class="group spread" role="status">
					<span>
						{busy === 'request'
							? zh
								? '正在提交导出申请…'
								: 'Requesting export…'
							: received
								? size(received) +
									(expected ? ' / ' + size(expected) + ' · ' + percent + '%' : '') +
									' · ' +
									size(speed) +
									'/s'
								: zh
									? '正在准备下载…'
									: 'Preparing download…'}
					</span>
					{#if busy === 'download'}<button class="action frame" onclick={() => controller?.abort()}>
							{zh ? '取消下载' : 'Cancel download'}
						</button>{/if}
				</div>
				<progress aria-label={zh ? '导出进度' : 'Export progress'} value={percent} max="100"></progress>
			{/if}
			{#if problem}<p class="issue" role="alert">{problem}</p>{/if}
			{#if status}<p role="status">{status}</p>{/if}
		</section>
		<section>
			<h2 class="group">
				<ShieldCheck size={18} />{zh ? '请妥善保管下载文件' : 'Protect the downloaded file'}
			</h2>
			<p class="hint">
				{zh
					? '数据包包含项目、任务、附件、已保存的筛选器、项目背景和个人笔记记录。请谨慎保管其中的私密内容。'
					: 'The archive includes projects, tasks, attachments, saved filters, project backgrounds and private notes. Keep this sensitive data secure.'}
			</p>
			<p class="hint">
				{zh
					? '星图文章、未作为任务附件的网盘原件和阿罗娜会话需要分别导出或下载。'
					: 'Export Compass writing and Arona conversations separately. Download Drive files not attached to tasks directly.'}
			</p>
			<div class="group">
				{#each [['/compass', zh ? '星图' : 'Compass'], ['/drive', zh ? '我的网盘' : 'Drive'], ['/ai', zh ? '阿罗娜' : 'Arona'], ['/user/settings/migrate', zh ? '导入数据' : 'Import data']] as item}
					<button class="action frame" onclick={() => nav.go(item[0])}>{item[1]}</button>
				{/each}
			</div>
		</section>
	</div>
</div>

<style>
	.stats {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(158px, 100%), 1fr));
		gap: 12px;
		padding: 14px;
		background: var(--paper);
		border-inline-start: 5px solid var(--accent);
	}
	.stats b,
	.stats strong {
		font-size: clamp(1rem, 3vw, 1.35rem);
	}
	.stats span {
		font-variant-numeric: tabular-nums;
		font-size: 0.81rem;
		line-height: 1.55;
	}
</style>
