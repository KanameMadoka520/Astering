<script lang="ts">
	import type { Lang } from '../board/types'
	import type { Session } from '../core/session'
	import Detail from './Detail.svelte'
	import type { Route, Scope } from './model'

	let { session, lang, path }: { session: Session; lang: Lang; path: Scope } = $props()
	let route = $state<Pick<Route, 'content' | 'sheet' | 'kind'>>({ content: false, sheet: 1, kind: '' })
</script>

<Detail {session} {lang} {path} {route} change={(content, sheet, kind) => (route = { content, sheet, kind })} />
