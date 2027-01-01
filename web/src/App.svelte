<script lang="ts">
	import { openView } from './core/viewLoader'
	import { onMount, tick, untrack } from 'svelte'
	import { accountChanges, loginNotice, type LoginNotice } from './core/accountChanges'
	import { quickEntryHost } from './quick/host'
	import { forgetDevice } from './native/bridge'
	import { QueryClientProvider } from '@tanstack/svelte-query'
	import { Cooldown } from './core/cooldown.svelte'
	import { signIn, Failure, type Session, type SignIn } from './core/session'
	import { followEntry, takeEntry, type Entry } from './access/entry'
	import { takeInvitation } from './guest/invitation'
	import { firstBoard, type CatalogBoard } from './core/projectPages'
	import { projectIndex } from './core/projects'
	import { Navigation } from './core/navigation.svelte'
	import { PendingNavigation } from './core/pendingNavigation'
	import { clearBoardPreferences } from './board/preferences'
	import { baseLanguage, direction, isLocale, labelLanguage, locales, type Locale } from './i18n/locales'
	import { messages } from './i18n/messages.svelte'
	import Deferred from './shell/Deferred.svelte'
	import { anticipateFormatting, loadTranscript } from './conversations/loadTranscript'
	import { isConversationId } from './conversations/identifier'
	import Shell from './shell/Shell.svelte'
	import Brand from './shell/Brand.svelte'
	import { accountTheme, frontend, legacyAppearance } from './settings/preferred'
	import { saveAppearance, startCloud } from './core/cloudPreferences'
	import { browserLanguage, readPreference, startupTheme, writePreference, type Theme } from './shell/prefs'

	let session = $state.raw<Session>()
	let opening = $state.raw<CatalogBoard>()
	let notice = $state<LoginNotice>()
	let pending = $state(true),
		offline = $state(false)
	const deviceLanguage = () => readPreference('lang', locales, browserLanguage(navigator))
	void messages.select(deviceLanguage())
	const lang = $derived(baseLanguage(messages.choice))
	let theme = $state<Theme>(startupTheme())
	let dark = $state(matchMedia('(prefers-color-scheme: dark)').matches)
	// Any public profile path, including an invalid one, must never trigger
	// a private-session refresh or enroll the page in cross-tab account sync.
	const publicPath = location.pathname.startsWith('/p/')
	const slug = /^\/p\/([a-z0-9][a-z0-9-]{2,47})\/?$/.exec(location.pathname)?.[1]
	const invite = publicPath ? undefined : takeInvitation()
	const initialEntry = publicPath || invite ? undefined : takeEntry()
	let entry = $state.raw<Entry | undefined>(initialEntry)
	const quickRequest = location.pathname === '/' && new URLSearchParams(location.search).get('mode') === 'quick-add' && !invite && !initialEntry
	let quickWindow = $state(quickRequest)
	document.documentElement.toggleAttribute('data-quick-add', quickRequest)
	const nav = new Navigation()
	function leaveQuick(path = '/') {
		void tick().then(() => {
			nav.go(path, true)
			quickWindow = false
			document.documentElement.removeAttribute('data-quick-add')
		})
	}
	function openAstering() {
		const host = quickEntryHost()
		if (host?.showMainWindow) {
			host.showMainWindow()
			host.close()
		} else leaveQuick()
	}
	let generation = 0
	let authenticating: AbortController | undefined
	let channel: ReturnType<typeof accountChanges> | undefined

	function displayFor(s?: Session) {
		const account = s && !s.guest ? s.user : undefined
		const accountLang = account?.settings?.language
		const device = deviceLanguage()
		const fallback = isLocale(accountLang) ? accountLang : device
		const appearances = ['auto', 'stars', 'dark', 'light'] as const
		if (fallback !== messages.choice) void messages.select(fallback)
		theme = account ? accountTheme(account) : readPreference('theme', appearances, 'auto')
	}
	function reset() {
		notice = undefined
		generation++
		authenticating?.abort()
		authenticating = undefined
		session?.close()
		session = undefined
		opening = undefined
		displayFor()
		clearBoardPreferences()
		pending = false
		offline = false
		document.title = 'Astering'
	}
	const credentials = new Cooldown()
	const renewal = new Cooldown()
	let partialSignOut = $state(false)
	let remoteChange = $state(0)
	function exit(reason?: 'partial') {
		partialSignOut = reason === 'partial'
		reset()
		nav.afterSignOut()
		channel?.publish()
	}
	async function login(req: SignIn) {
		notice = undefined
		const cycle = ++generation
		authenticating?.abort()
		const current = new AbortController()
		authenticating = current
		const guard = req.kind === 'resume' ? channel?.resume() : undefined
		const openingPage = new PendingNavigation()
		const leaving = () => openingPage.begin(current.signal)
		const capture = { capture: true }
		window.addEventListener('beforeunload', leaving, capture)
		const next = await signIn(
			req,
			(proof, reason) => {
				if (generation !== cycle) return
				if (proof) channel?.reject(proof, 'live')
				reset()
				notice = reason
			},
			current.signal,
		)
			.catch((error) => {
				if (cycle !== generation) throw new DOMException('Session changed', 'AbortError')
				notice = error instanceof Failure ? loginNotice(error) : undefined
				if (notice) {
					if (guard) channel?.reject(guard.unchanged, 'resume')
					offline = false
				}
				throw error
			})
			.finally(async () => {
				window.removeEventListener('beforeunload', leaving, capture)
				// A tab can receive a new profile during teardown, before the
				// shell's query observers exist. Release the login lock before
				// waiting for a cancelled leave or restoration from history.
				if (openingPage.wait && !(await openingPage.wait) && generation === cycle) generation++
				guard?.finish()
				if (authenticating === current) authenticating = undefined
			})
		if (cycle !== generation) {
			next.close()
			return
		}
		if (guard && !guard.unchanged((value) => next.matchesLegacy(value))) {
			next.close()
			remoteChange++
			reset()
			nav.afterSignOut()
			return
		}
		session?.close()
		partialSignOut = false
		remoteChange = 0
		session = next
		opening = undefined
		if (!entry && nav.current.name === 'drive' && nav.url.searchParams.get('view') !== 'team' && !next.guest && next.user.id && !document.hidden) {
			// Start only this directory, in parallel with loading the grid UI.
			// Thumbnails and original files still require the mounted page.
			const target = nav.url.href
			void import('./drive/service')
				.then(({ directoryQuery }) => {
					if (session !== next || next.signal.aborted || nav.url.href !== target || document.hidden) return
					return next.cache.prefetchQuery(directoryQuery(next, nav.url.searchParams))
				})
				.catch(() => {}) // The normal route presents any load error and retry.
		}
		if (!entry && nav.current.name === 'ai' && !next.guest && next.user.id) {
			// The landing page always uses this directory. Leave private message
			// bodies to the page itself: unobserved detail queries expire immediately.
			const target = nav.url.href
			const id = nav.url.searchParams.get('chat')
			const valid = () => session === next && !next.signal.aborted && nav.url.href === target
			if (id && isConversationId(id) && valid() && !document.hidden) void loadTranscript()
			const prepare = async () => {
				if (!id) {
					const api = await import('./conversations/api')
					if (!valid()) return
					await next.cache.prefetchQuery(api.directory(next, 'active', 1, ''))
					return
				}
				if (!valid() || document.hidden) return
				anticipateFormatting()
			}
			void prepare().catch(() => {}) // The normal route owns error presentation and retry.
		}
		if (!entry && nav.current.name === 'project' && !next.guest && next.user.id) {
			// The token, profile and account-generation checks above all finished.
			// Start the same catalog query that Shell will observe while it mounts.
			void next.cache.prefetchQuery(
				projectIndex(next, (items) => {
					if (session === next && generation === cycle && !next.signal.aborted)
						opening = firstBoard(items, nav.current)
				}),
			)
		}
		if (entry?.kind === 'remove')
			nav.go('/user/settings/deletion#accountDeletionConfirm=' + entry.token, true)
		if (entry?.kind !== 'authorize') entry = undefined
		startCloud(next, next.guest ? {} : legacyAppearance(next.user))
		next.connectDevice(nav.go)
		offline = false
		displayFor(next)
		if (req.kind !== 'resume') channel?.publish(req.kind === 'switch' ? 'switch' : 'clear')
		else if (pending && !entry && nav.current.name === 'project') {
			// Let the SDK dispatch its signed GET before mounting the synchronous
			// shell. Do not wait on the network, defer account changes or block a
			// deliberate login. A hidden tab still uses a normal task, not rAF.
			await new Promise<void>((ready) => setTimeout(ready))
		}
	}
	function resume() {
		const cycle = generation + 1
		pending = true
		void login({ kind: 'resume' })
			.catch((error) => {
				if (generation !== cycle || (error instanceof DOMException && error.name === 'AbortError')) return
				renewal.capture(error)
				offline = !(
					error instanceof Failure &&
					([400, 401, 403].includes(error.status) || loginNotice(error))
				)
				if (!offline && !session) forgetDevice()
			})
			.finally(() => {
				if (generation === cycle) pending = false
			})
	}
	function language(next: Locale) {
		if (!isLocale(next)) return
		void messages.select(next)
		if (session && !session.guest) saveAppearance(session, { language: next })
		else writePreference('lang', next)
	}
	function appearance(value: Theme) {
		theme = value
		if (session && !session.guest)
			saveAppearance(session, { frontend_settings: { color_schema: theme === 'stars' ? 'starlight' : theme } })
		else writePreference('theme', theme)
	}
	let accountLanguage = $derived(session?.user.settings?.language)
	let accountScheme = $derived(frontend(session?.user.settings).color_schema)
	$effect(() => {
		const current = session
		if (!current || current.guest) return
		// Track only the two display fields. Other settings changes must not
		// revert a menu choice while the merge request is still in flight.
		void accountLanguage
		void accountScheme
		untrack(() => displayFor(current))
	})
	$effect(() => {
		document.documentElement.lang = labelLanguage(messages.active)
		document.documentElement.dir = direction(messages.active)
		document.documentElement.dataset.tone = theme === 'auto' ? (dark ? 'dark' : 'light') : theme
	})
	$effect(() => {
		if (!pending && session && !session.guest) writePreference('startup', theme)
	})

	onMount(() => {
		const media = matchMedia('(prefers-color-scheme: dark)')
		const update = () => (dark = media.matches)
		media.addEventListener('change', update)
		// Pasting an emailed fragment into the current tab is a same-document
		// navigation. Consume it before the router stores a URL snapshot.
		const receiveEntry = () => {
			if (publicPath || invite) return false
			const incoming = followEntry(new URL(location.href), entry)
			if (!incoming) return false
			if (!nav.mayLeave()) {
				history.replaceState(history.state, '', nav.url)
				return true
			}
			history.replaceState(history.state, '', '/')
			nav.url = new URL(location.href)
			if (incoming.kind === 'remove' && session) {
				nav.go('/user/settings/deletion#accountDeletionConfirm=' + incoming.token, true)
				return true
			}
			if (!['authorize', 'remove', 'login'].includes(incoming.kind)) reset()
			entry = incoming
			return true
		}
		const pop = () => {
			if (!receiveEntry()) nav.pop()
		}
		window.addEventListener('popstate', pop)
		window.addEventListener('hashchange', receiveEntry)
		if (!publicPath && !invite) {
			channel = accountChanges(
				(change) => {
					partialSignOut = false
					if (!session && !authenticating && entry && !['authorize', 'remove', 'login'].includes(entry.kind))
						return
					const switchAccount = change === 'switch' && !session?.guest
					// Discard any old login form and remembered names. Other tabs
					// should not all query the device list on each account change.
					remoteChange++
					entry = undefined
					reset()
					nav.afterSignOut()
					if (switchAccount) resume()
				},
				(value) => session?.matchesLegacy(value) ?? false,
			)
		}
		if (entry && !['login', 'authorize', 'remove'].includes(entry.kind)) pending = false
		else if (!publicPath && !invite) resume()
		return () => {
			channel?.close()
			window.removeEventListener('popstate', pop)
			window.removeEventListener('hashchange', receiveEntry)
			media.removeEventListener('change', update)
			reset()
		}
	})
</script>

{#if publicPath}
	{#if slug}
		{#await openView('showcase/Public', () => import('./showcase/Public.svelte'))}
			<div class="stage" role="status">
				<Brand />{lang === 'zh-CN' ? '正在打开公开主页…' : 'Opening public profile…'}
			</div>
		{:then page}
			<page.default {lang} {slug} />
		{:catch}
			<div class="stage" role="alert">
				{lang === 'zh-CN' ? '页面加载失败，请刷新重试。' : 'Could not load this page. Reload to try again.'}
			</div>
		{/await}
	{:else}
		<div class="stage" role="alert">
			{lang === 'zh-CN' ? '公开主页不可用。' : 'Public profile unavailable.'}
		</div>
	{/if}
{:else if invite}
	{#await openView('guest/Entry', () => import('./guest/Entry.svelte'))}
		<div class="stage" role="status">
			<Brand />{lang === 'zh-CN' ? '正在打开分享链接…' : 'Opening shared link…'}
		</div>
	{:then page}
		<page.default {invite} {nav} {lang} {language} />
	{:catch}
		<div class="stage" role="alert">
			{lang === 'zh-CN' ? '加载失败，请重新打开原分享链接。' : 'Reopen the original share link to retry.'}
		</div>
	{/await}
{:else if quickWindow}
	<div class="quick-add-overlay">
		{#if pending}
			<p class="quick-notice" role="status">{lang === 'zh-CN' ? '正在恢复登录…' : 'Restoring session…'}</p>
		{:else if session && !session.guest}
			{#key session}
				<QueryClientProvider client={session.cache}>
					{#await openView('quick/Window', () => import('./quick/Window.svelte'))}
						<p class="quick-notice" role="status">{lang === 'zh-CN' ? '正在打开新建任务…' : 'Opening quick entry…'}</p>
					{:then page}
						<page.default {session} {lang} {nav} leave={leaveQuick} />
					{:catch}
						<div class="quick-notice">
							<p role="alert">{lang === 'zh-CN' ? '快速新建暂时无法打开。' : 'Quick entry could not load.'}</p>
						<button class="action" onclick={openAstering}>{lang === 'zh-CN' ? '打开 Astering' : 'Open Astering'}</button>
						</div>
					{/await}
				</QueryClientProvider>
			{/key}
		{:else}
			<div class="quick-notice">
				<p role="status">{lang === 'zh-CN'
					? offline ? '无法核对登录。请在 Astering 主窗口重试。' : '请先在 Astering 主窗口登录。'
					: offline ? 'Could not verify your session. Retry in the main Astering window.' : 'Sign in to Astering to use quick entry.'}</p>
				<button class="action" onclick={openAstering}>{lang === 'zh-CN' ? '打开 Astering' : 'Open Astering'}</button>
			</div>
		{/if}
	</div>
{:else if pending}
	<div class="stage" role="status">
		<Brand /><span>{lang === 'zh-CN' ? '正在恢复登录…' : 'Restoring session…'}</span>
	</div>
{:else if session && entry?.kind === 'authorize'}
	{#await openView('access/Authorize', () => import('./access/Authorize.svelte'))}
		<div class="stage" role="status">
			<Brand />
			{lang === 'zh-CN' ? '正在核对授权…' : 'Checking authorization…'}
		</div>
	{:then page}
		<page.default {entry} {session} zh={lang === 'zh-CN'} leave={() => (entry = undefined)} />
	{:catch}
		<div class="stage" role="alert">
			{lang === 'zh-CN'
				? '授权页面加载失败，请返回原应用重试。'
				: 'Could not load authorization. Retry from the app.'}
		</div>
	{/await}
{:else if session}
	{#key session}
		<QueryClientProvider client={session.cache}>
			<Shell bind:opening {credentials} {session} {lang} {language} {theme} {appearance} {nav} {exit} />
		</QueryClientProvider>
	{/key}
{:else}
	{#key remoteChange}
		<Deferred
			standalone
			title={lang === 'zh-CN' ? '登录' : 'Sign in'}
			{lang}
			load={(manual) => openView('shell/Login', () => import('./shell/Login.svelte'), manual)}
		>
			{#snippet children(page)}
				<page.default
					accountsChanged={remoteChange > 0}
					{credentials}
					{renewal}
					{partialSignOut}
					cleared={() => {
						partialSignOut = false
						channel?.publish()
					}}
					{entry}
					change={(next) => (entry = next)}
					navigate={(path) => nav.go(path, true)}
					{lang}
					{language}
					{login}
					{offline}
					{notice}
				/>
			{/snippet}
		</Deferred>
	{/key}
{/if}

<style>
	:global(html[data-quick-add]), :global(html[data-quick-add] body) {
		background: transparent;
	}
	.quick-add-overlay {
		position: fixed;
		inset: 0;
		overflow: hidden;
	}
	.quick-notice {
		width: min(42rem, 100% - 12px);
		margin: 6px auto;
		padding: 8px 12px;
		background: var(--surface);
		border: 1px solid var(--ink);
	}
	div.quick-notice {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		flex-wrap: wrap;
	}
	.quick-notice p {
		margin: 0;
	}
	.quick-notice button {
		min-block-size: 44px;
	}
</style>
