<script lang="ts">
	import { onMount } from 'svelte'
	import { forgetDevice } from './native/bridge'
	import { QueryClientProvider } from '@tanstack/svelte-query'
	import { signIn, Failure, type Session, type SignIn } from './core/session'
	import { takeInvitation } from './guest/invitation'
	import { Navigation } from './core/navigation.svelte'
	import { clearBoardPreferences } from './board/preferences'
	import type { Lang } from './board/types'
	import Login from './shell/Login.svelte'
	import Shell from './shell/Shell.svelte'
	import Brand from './shell/Brand.svelte'
	import { visualKey, accountTheme } from './settings/preferred'
	import { readPreference, writePreference, type Theme } from './shell/prefs'

	let session = $state.raw<Session>()
	let pending = $state(true),
		offline = $state(false)
	let lang = $state<Lang>(
		readPreference('lang', ['en', 'zh-CN'], navigator.language.startsWith('zh') ? 'zh-CN' : 'en'),
	)
	let theme = $state<Theme>(readPreference('theme', ['auto', 'light', 'dark', 'stars'], 'auto'))
	let dark = $state(matchMedia('(prefers-color-scheme: dark)').matches)
	// Any public profile path, including an invalid one, must never trigger
	// a private-session refresh or enroll the page in cross-tab account sync.
	const publicPath = location.pathname.startsWith('/p/')
	const slug = /^\/p\/([a-z0-9][a-z0-9-]{2,47})\/?$/.exec(location.pathname)?.[1]
	const invite = publicPath ? undefined : takeInvitation()
	const nav = new Navigation()
	let generation = 0
	let channel: BroadcastChannel | undefined

	function displayFor(s?: Session) {
		const account = s && !s.guest ? s.user : undefined
		const accountLang = account?.settings?.language
		const device = readPreference(
			'lang',
			['en', 'zh-CN'],
			navigator.language.startsWith('zh') ? 'zh-CN' : 'en',
		)
		const fallback = accountLang === 'en' || accountLang === 'zh-CN' ? accountLang : device
		const languages = ['en', 'zh-CN'] as const
		const appearances = ['auto', 'stars', 'dark', 'light'] as const
		const l = visualKey(account, 'lang')
		const t = visualKey(account, 'theme')
		lang = l ? readPreference(l, languages, fallback) : device
		theme = t
			? readPreference(t, appearances, accountTheme(account))
			: readPreference('theme', appearances, 'auto')
	}
	function reset() {
		generation++
		session?.close()
		session = undefined
		displayFor()
		clearBoardPreferences()
		pending = false
		offline = false
		document.title = 'Astering'
	}
	function exit() {
		reset()
		nav.go('/', true)
		channel?.postMessage('ended')
	}
	async function login(req: SignIn) {
		const cycle = ++generation
		const next = await signIn(req, () => {
			if (generation === cycle) reset()
		})
		if (cycle !== generation) {
			next.close()
			return
		}
		session?.close()
		session = next
		next.connectDevice(nav.go)
		offline = false
		displayFor(next)
		if (req.kind !== 'resume') channel?.postMessage('signed-in')
	}
	function language() {
		lang = lang === 'en' ? 'zh-CN' : 'en'
		writePreference(visualKey(session?.user, 'lang') ?? 'lang', lang)
	}
	function appearance(value: Theme) {
		theme = value
		writePreference(visualKey(session?.user, 'theme') ?? 'theme', theme)
	}
	$effect(() => {
		document.documentElement.lang = lang
		document.documentElement.dataset.tone = theme === 'auto' ? (dark ? 'dark' : 'light') : theme
	})

	onMount(() => {
		const media = matchMedia('(prefers-color-scheme: dark)')
		const update = () => (dark = media.matches)
		media.addEventListener('change', update)
		window.addEventListener('popstate', nav.pop)
		if (!publicPath && !invite && typeof BroadcastChannel !== 'undefined') {
			channel = new BroadcastChannel('astering.session')
			channel.onmessage = () => {
				reset()
				nav.go('/', true)
			}
		}
		if (!publicPath && !invite)
			void login({ kind: 'resume' })
				.catch((error) => {
					offline = !(error instanceof Failure && [400, 401, 403].includes(error.status))
					if (!offline && !session) forgetDevice()
				})
				.finally(() => (pending = false))
		return () => {
			channel?.close()
			window.removeEventListener('popstate', nav.pop)
			media.removeEventListener('change', update)
			reset()
		}
	})
</script>

{#if publicPath}
	{#if slug}
		{#await import('./showcase/Public.svelte')}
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
	{#await import('./guest/Entry.svelte')}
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
{:else if pending}
	<div class="stage" role="status">
		<Brand /><span>{lang === 'zh-CN' ? '正在恢复登录…' : 'Restoring session…'}</span>
	</div>
{:else if session}
	{#key session}
		<QueryClientProvider client={session.cache}>
			<Shell {session} {lang} {language} {theme} {appearance} {nav} {exit} />
		</QueryClientProvider>
	{/key}
{:else}
	<Login {lang} {language} {login} {offline} />
{/if}
