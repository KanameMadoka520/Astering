<script lang="ts">
	import { onMount } from 'svelte'
	import { QueryClientProvider } from '@tanstack/svelte-query'
	import { signIn, Failure, type Session, type SignIn } from './core/session'
	import { Navigation } from './core/navigation.svelte'
	import { clearBoardPreferences } from './board/preferences'
	import type { Lang } from './board/types'
	import Login from './shell/Login.svelte'
	import Shell from './shell/Shell.svelte'
	import Brand from './shell/Brand.svelte'
	import { readPreference, writePreference, type Theme } from './shell/prefs'

	let session = $state.raw<Session>()
	let pending = $state(true),
		offline = $state(false)
	let lang = $state<Lang>(
		readPreference('lang', ['en', 'zh-CN'], navigator.language.startsWith('zh') ? 'zh-CN' : 'en'),
	)
	let theme = $state<Theme>(readPreference('theme', ['auto', 'light', 'dark', 'stars'], 'auto'))
	let dark = $state(matchMedia('(prefers-color-scheme: dark)').matches)
	const nav = new Navigation()
	let generation = 0
	let channel: BroadcastChannel | undefined

	function reset() {
		generation++
		session?.close()
		session = undefined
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
		offline = false
		if (!readPreference('lang', ['en', 'zh-CN'], '')) {
			const preferred = next.user.settings?.language
			if (preferred === 'zh-CN' || preferred === 'en') lang = preferred
		}
		if (req.kind !== 'resume') channel?.postMessage('signed-in')
	}
	function language() {
		lang = lang === 'en' ? 'zh-CN' : 'en'
		writePreference('lang', lang)
	}
	function appearance(value: Theme) {
		theme = value
		writePreference('theme', theme)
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
		if (typeof BroadcastChannel !== 'undefined') {
			channel = new BroadcastChannel('astering.session')
			channel.onmessage = () => {
				reset()
				nav.go('/', true)
			}
		}
		void login({ kind: 'resume' })
			.catch((error) => {
				offline = !(error instanceof Failure && [400, 401, 403].includes(error.status))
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

{#if pending}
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
