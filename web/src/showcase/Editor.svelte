<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { reserveLauncher } from '../conversations/launcher'
	import { onMount, untrack } from 'svelte'
	import {
		ArrowLeft,
		Check,
		Clipboard,
		ExternalLink,
		Eye,
		Globe2,
		LockKeyhole,
		Save,
		Upload,
	} from '@lucide/svelte'
	import Modal from '../drive/Modal.svelte'
	import { showSeparateTabLink } from '../shell/separateTab'
	import {
		normalize,
		fingerprint,
		valid,
		publicLinks,
		steps,
		type Settings,
		type Context,
		type Result,
	} from './model'
	import { execute, errorText, type Action } from './service'
	import Publication from './Publication.svelte'
	import Fields from './Fields.svelte'
	let { nav, session, lang, projects, initial }: Context & { initial: Settings } = $props()
	let zh = $derived(lang === 'zh-CN')
	let draft = $state(untrack(() => normalize(initial.draft)))
	let saved = $state(untrack(() => fingerprint(initial.draft)))
	let published = $derived(initial.published)
	let links = $derived(publicLinks(published?.slug ?? ''))
	let step = $state<(typeof steps)[number]>('profile')
	let preview = $state.raw<Result>()
	let busy = $state<Action>()
	let issue = $state(''),
		status = $state('')
	let prompt = $state<'publish' | 'unpublish' | 'template'>()
	let ready = $derived(!!preview && preview.stamp === fingerprint(draft))
	let dirty = $derived(fingerprint(draft) !== saved)
	const separateTab = showSeparateTabLink()
	let keepEditor = $derived(!separateTab && (dirty || (busy !== undefined && busy !== 'preview')))
	let manualCopy = $state('')
	let error = $derived(valid(draft, zh))
	let peek = $state(false)
	let confirmedTitles = $derived(draft.projects.filter((p) => p.mode === 'titles').length)
	let shot = $state<HTMLElement>(),
		panel = $state<HTMLElement>()
	let captions = $derived(
		zh
			? ['个人资料', '项目规则', '任务别名', '自定义正文']
			: ['Profile', 'Projects', 'Task rules', 'Custom body'],
	)
	let labels = $derived(
		zh
			? { template: '替换自定义正文', publish: '公开这份日程', unpublish: '撤下公开页面' }
			: { template: 'Replace custom body', publish: 'Publish schedule', unpublish: 'Unpublish page' },
	)
	const controller = new AbortController()
	onMount(() => {
		const off = nav.guard((leaving) => {
			if (busy && busy !== 'preview') return false
			if (!dirty) return true
			return (
				!leaving &&
				window.confirm(zh ? '公开页面有未保存的编辑。放弃并离开？' : 'Discard unsaved public page changes?')
			)
		})
		return () => {
			off()
			controller.abort()
		}
	})
	function go(next: typeof step) {
		step = next
		peek = false
		panel?.scrollTo(0, 0)
	}
	function ask(value: typeof prompt) {
		issue = ''
		status = ''
		prompt = value
	}
	async function send(action: Action) {
		if (busy || (action !== 'unpublish' && error) || (action === 'publish' && !ready)) return
		issue = ''
		status = ''
		busy = action
		const body = normalize(draft)
		try {
			const result = await execute(session, lang, action, body, controller.signal)
			if (controller.signal.aborted) return
			if (result.step === 'preview') {
				preview = result.result
				peek = true
				shot?.scrollTo(0, 0)
				status = zh ? '预览已生成' : 'Preview ready'
			} else {
				if (result.step !== 'unpublish') saved = fingerprint(result.state.draft)
				if (result.step === 'unpublish') {
					status = zh ? '页面与 JSON 已撤下，草稿保留。' : 'Page and JSON offline. Draft retained.'
				} else if (result.step === 'publish') {
					status = zh ? '已发布，日程随公开规则自动更新。' : 'Published. Events follow the published rules.'
				} else status = zh ? '草稿已保存，公开内容不变。' : 'Draft saved. Public content unchanged.'
				prompt = undefined
			}
		} catch (e) {
			if (!controller.signal.aborted) {
				if (action === 'preview') preview = undefined
				issue = errorText(e, zh)
			}
		} finally {
			busy = undefined
		}
	}
	function template() {
		draft.format = 'markdown'
		draft.content = zh
			? '## 近期安排\n\n{{schedule}}\n\n## 可联系时段\n\n{{availability}}\n\n## 项目\n\n{{projects}}'
			: '## Schedule\n\n{{schedule}}\n\n## Availability\n\n{{availability}}\n\n## Projects\n\n{{projects}}'
		prompt = undefined
	}
	async function copy(url: string) {
		manualCopy = ''
		try {
			await navigator.clipboard.writeText(url)
			if (!controller.signal.aborted) {
				issue = ''
				status = zh ? '已复制链接。' : 'Link copied.'
			}
		} catch {
			if (controller.signal.aborted) return
			if (keepEditor) {
				manualCopy = url
				issue = zh ? '无法访问剪贴板，请选中下方地址后复制。' : 'Clipboard unavailable. Select and copy the address below.'
			} else issue = zh ? '无法访问剪贴板，请长按链接复制。' : 'Clipboard unavailable. Copy from the link.'
		}
	}
</script>

<div class={['showcase-editor', { peek }]}>
	<header>
		<div class="summary">
			<div class="folio">
				<Globe2 size={21} />
				<h1>{zh ? '个人公开页' : 'Public page'}</h1>
			</div>
			<span class={['dot', { online: !!links }]}>
				{links ? (zh ? '已发布' : 'Published') : zh ? '未公开' : 'Private'}
			</span>
			{#if dirty}<span class="changed">{zh ? '未保存' : 'Unsaved'}</span>{/if}
		</div>
		{#if links}
			<div class="published">
				{#if !keepEditor}
					<a target="_blank" rel="noopener noreferrer" href={links.page}>
						{zh ? '访问主页' : 'Visit'}<ExternalLink size={14} />
					</a>
				{/if}
				<button
					class="icon-key"
					onclick={() => links && copy(links.page)}
					aria-label={zh ? '复制主页链接' : 'Copy public URL'}
				>
					<Clipboard size={15} />
				</button>
				{#if !keepEditor}
					<a target="_blank" rel="noopener noreferrer" href={links.api}>JSON <ExternalLink size={14} /></a>
				{/if}
				<button
					class="icon-key"
					onclick={() => links && copy(links.api)}
					aria-label={zh ? '复制 JSON 地址' : 'Copy JSON address'}
				>
					<Clipboard size={15} />
				</button>
				<button class="action danger" disabled={!!busy} onclick={() => ask('unpublish')}>
					{zh ? '撤下' : 'Unpublish'}
				</button>
			</div>
			{#if keepEditor}
				<p>{zh ? '保留当前编辑。可复制地址后在浏览器中核对。' : 'Keep this editor open. Copy an address to check it in a browser.'}</p>
				{#if manualCopy}
					<input readonly aria-label={zh ? '可手动复制的公开地址' : 'Public address to copy'} value={manualCopy} />
				{/if}
			{/if}
		{/if}
	</header>
	<main>
		<div class="editor">
			<nav aria-label={zh ? '公开页设置' : 'Page settings'}>
				{#each steps as key, i}
					<button class="action" aria-pressed={step === key} onclick={() => go(key)}>{captions[i]}</button>
				{/each}
			</nav>
			<div class="panel" bind:this={panel}>
				<fieldset disabled={!!busy}>
					<Fields
						{lang}
						{projects}
						{step}
						{preview}
						bind:draft
						ontemplate={() => (draft.content.trim() ? ask('template') : template())}
						onpreview={() => send('preview')}
					/>
				</fieldset>
			</div>
		</div>
		<section class="visitor">
			<div class="scope">
				<button class="action back" onclick={() => (peek = false)}>
					<ArrowLeft size={16} />
					{zh ? '继续编辑' : 'Edit'}
				</button>
				<strong>{zh ? '访客视角' : 'Visitor view'}</strong>
				{#if preview && !ready}<span class="changed">{zh ? '预览已过期' : 'Outdated preview'}</span>{/if}
			</div>
			<div class="shot" bind:this={shot}>
				{#if preview}
					<Publication {lang} page={preview.page} embedded />
				{:else}
					<div class="empty">
						<Eye size={44} />
						<h2>{zh ? '先预览，再公开' : 'Review before publishing'}</h2>
						<p>
							{zh
								? '选择要展示的项目，默认只显示忙闲时间。预览后你可以为某个任务改公开名称或单独隐藏它。'
								: 'Choose projects to show as busy time. Preview to hide individual events or give them a public name.'}
						</p>
						<button class="action solid" onclick={() => send('preview')} disabled={!!error || !!busy}>
							{zh ? '生成预览' : 'Generate preview'}
						</button>
					</div>
				{/if}
			</div>
		</section>
	</main>
	<footer {@attach reserveLauncher}>
		<div class="feedback" aria-live="polite">
			{#if issue && !prompt}<span class="issue">{issue}</span>
			{:else if busy}<span>{zh ? '正在等待服务器…' : 'Waiting for server…'}</span>
			{:else if error}<span>{error}</span>
			{:else if status && !dirty}<span><Check size={14} /> {status}</span>
			{:else if preview && !ready}<span>
					{zh ? '内容有变化，请重新预览。' : 'Changes detected. Preview again.'}
				</span>
			{:else if status}<span><Check size={14} /> {status}</span>
			{:else if !ready}<span>
					<LockKeyhole size={14} />
					{zh ? '预览后才可发布。' : 'Preview to enable publishing.'}
				</span>{/if}
		</div>
		<div class="actions">
			<button class="action" disabled={!!error || !!busy || !dirty} onclick={() => send('save')}>
				<Save size={16} />{zh ? '保存草稿' : 'Save draft'}
			</button>
			<button class="action solid" disabled={!!busy || !!error} onclick={() => send('preview')}>
				<Eye size={16} />{zh ? '预览' : 'Preview'}
			</button>
			<button class="action primary" disabled={!ready || !!busy || !!error} onclick={() => ask('publish')}>
				<Upload size={16} />{zh ? '发布' : 'Publish'}
			</button>
		</div>
	</footer>
</div>
{#if prompt}
	<Modal
		{lang}
		title={labels[prompt]}
		kicker={'/p/' + (prompt === 'unpublish' ? published?.slug : draft.slug)}
		locked={!!busy}
		close={() => {
			ask(undefined)
		}}
	>
		{#if prompt === 'unpublish'}
			<p>
				{zh
					? '主页与 JSON 接口将同时停止公开。草稿和原始任务会保留。'
					: 'The public page and JSON feed will both go offline. Draft and tasks stay intact.'}
			</p>
		{:else if prompt === 'template'}
			<p>
				{zh ? '这将替换当前正文并切换到 Markdown。' : 'Replace your current body with a Markdown template?'}
			</p>
		{:else}
			<p>
				{zh
					? '任何知道该地址的人都能查看页面和 JSON。今后的任务变化会按这份规则自动公开。'
					: 'Anyone with the URL can view this page and JSON feed. Future changes will be shared under these rules.'}
			</p>
			<p>
				{zh
					? `当前预览包含 ${preview?.page.events.length} 条日程和 ${preview?.page.free.length} 个空闲时段。`
					: `Preview contains ${preview?.page.events.length} events and ${preview?.page.free.length} free periods.`}
			</p>
			{#if confirmedTitles}
				<p class="issue">
					{zh
						? `${confirmedTitles} 个项目允许展示真实任务标题，包括以后新增的任务。请确认允许公开。`
						: `Original task titles from ${confirmedTitles} projects will be shared, including future tasks.`}
				</p>
			{/if}
			{#if published && published.slug !== draft.slug}<p>
					{zh ? '原网址和原 JSON 地址将同时失效。' : 'Previous page and JSON links will stop working.'}
				</p>{/if}
		{/if}
		{#if issue}<p role="alert" class="issue">{issue}</p>{/if}
		{#snippet footer()}
			<button class="action" disabled={!!busy} onclick={() => ask(undefined)}>
				{localize('misc.cancel', zh ? '取消' : 'Cancel')}
			</button>
			<button
				class="action solid"
				disabled={!!busy}
				onclick={() => {
					if (prompt === 'template') template()
					else if (prompt) void send(prompt)
				}}
			>
				{prompt ? labels[prompt] : ''}
			</button>
		{/snippet}
	</Modal>
{/if}

<style>
	.showcase-editor {
		container: editor / inline-size;
		display: flex;
		flex-direction: column;
		flex: 1;
		min-width: 0;
		min-height: 0;
		height: 100%;
		overflow: hidden;
	}
	header,
	.summary,
	.published,
	.scope,
	footer,
	.actions,
	.folio,
	.dot,
	.published a {
		display: flex;
		align-items: center;
		gap: 12px;
	}
	header,
	footer {
		padding: 10px clamp(12px, 2.2vw, 26px);
		background: var(--surface);
		justify-content: space-between;
		flex-wrap: wrap;
	}
	header,
	.scope {
		border-bottom: 1px solid var(--ink);
	}
	h1 {
		margin: 0;
		font: 800 clamp(1.05rem, 2cqi, 1.4rem)/1.3 var(--display);
	}
	.summary {
		flex-wrap: wrap;
		gap: 9px;
	}
	.dot,
	.changed {
		font-size: 0.77rem;
		line-height: 1.55;
		font-weight: 650;
	}
	.dot {
		gap: 6px;
		color: var(--muted);
	}
	.dot.online {
		color: var(--success);
	}
	.dot::before {
		content: '';
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: currentColor;
	}
	.changed {
		color: var(--warn);
	}
	.published,
	.published a {
		gap: 4px;
		font-size: 0.81rem;
	}
	.published a {
		color: var(--blue);
	}
	.danger {
		color: var(--error);
	}
	main,
	.editor,
	.visitor {
		min-width: 0;
		min-height: 0;
		flex: 1;
	}
	main {
		display: grid;
		grid-template-columns: clamp(23rem, 38%, 38rem) minmax(0, 1fr);
	}
	.editor,
	.visitor {
		display: flex;
		flex-direction: column;
	}
	.editor {
		background: var(--surface);
		border-right: 1px solid var(--line);
	}
	nav {
		display: grid;
		grid-template-columns: repeat(4, 1fr);
	}
	nav button,
	.scope {
		font-size: 0.84rem;
		min-height: 44px;
		background: var(--paper);
		padding: 5px 8px;
		border-bottom: 1px solid var(--line);
	}
	nav button[aria-pressed='true'] {
		background: var(--ink);
		color: var(--surface);
	}
	.scope {
		padding-inline: 18px;
	}
	.panel,
	.shot {
		min-height: 0;
		min-width: 0;
		flex: 1;
		overflow: auto;
		overscroll-behavior: contain;
		padding: clamp(14px, 2cqi, 26px);
	}
	.shot {
		background-image: radial-gradient(var(--line) 0.74px, transparent 0.95px);
		background-size: 9px 9px;
	}
	fieldset {
		margin: 0;
		border: 0;
		padding: 0;
		min-width: 0;
	}
	.empty {
		color: var(--muted);
		max-width: 28rem;
		margin: 10dvh auto;
		text-align: center;
		padding: 24px;
		border: 1px solid var(--line);
		background: var(--surface);
		line-height: 1.7;
	}
	.empty h2 {
		color: var(--ink);
		font-size: 1.13rem;
		margin-block: 8px;
	}
	.empty p {
		font-size: 0.9rem;
	}
	footer {
		border-top: 1px solid var(--ink);
		gap: 8px;
	}
	.feedback {
		flex: 1 1 11rem;
		font-size: 0.83rem;
		color: var(--muted);
		line-height: 1.55;
	}
	.actions {
		gap: 8px;
	}
	.actions button {
		min-height: 41px;
		font-size: 0.88rem;
	}
	.back {
		display: none;
	}
	@container editor (max-width:840px) {
		main {
			display: flex;
		}
		.showcase-editor:not(.peek) .visitor,
		.peek .editor {
			display: none;
		}
		.back {
			display: inline-flex;
		}
		.scope {
			justify-content: space-between;
			gap: 6px;
			padding: 4px 10px;
		}
		.editor {
			border-right: none;
		}
		.shot {
			padding: 8px;
		}
		header {
			gap: 4px;
			padding-block: 9px;
		}
		.published {
			margin-left: auto;
		}
	}
	@container editor (max-width:540px) {
		footer {
			flex-direction: column;
			align-items: stretch;
			gap: 5px;
			padding: 8px;
		}
		.feedback {
			flex: auto;
			font-size: 0.77rem;
		}
		.actions {
			display: grid;
			grid-template-columns: 1.2fr 1fr 1fr;
			gap: 4px;
		}
		.actions button,
		nav button {
			padding: 5px 3px;
			font-size: 0.8rem;
			min-height: 44px;
			gap: 4px;
		}
		.published {
			width: 100%;
			justify-content: space-between;
		}
		.published button {
			min-height: 34px;
		}
		.summary {
			flex: 1;
		}
	}
	@media (max-height: 500px) {
		header {
			max-height: 72px;
			overflow: auto;
			padding-block: 3px;
		}
		footer {
			max-height: 74px;
			overflow: auto;
		}
	}
</style>
