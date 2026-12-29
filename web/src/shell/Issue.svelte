<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { Failure } from '../core/session'
	import type { Lang } from '../board/types'
	let {
		error,
		lang,
		retry,
		children,
	}: { error?: unknown; lang: Lang; retry?: () => unknown; children?: import('svelte').Snippet } = $props()
	let zh = $derived(lang === 'zh-CN')
	let status = $derived(error instanceof Failure ? error.status : 0)
</script>

<div class="stage" role="status">
	{#if children}{@render children()}
	{:else if status === 403 || status === 401}<p>
			{zh ? '当前账号无权查看此内容。' : 'This account does not have access.'}
		</p>
	{:else if status === 404}<p>{zh ? '没有找到这条记录。' : 'Record not found.'}</p>
	{:else if status === 501}<p>
			{zh ? '当前开发版本暂未支持这项操作。' : 'Unavailable in this development build.'}
		</p>
	{:else}<p>{zh ? '加载失败，请检查网络后重试。' : 'Could not load. Check your connection.'}</p>{/if}
	{#if retry}<button class="action solid" onclick={retry}>{localize('sharing.retry', zh ? '重试' : 'Retry')}</button>{/if}
</div>
