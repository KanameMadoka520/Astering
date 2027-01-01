<script lang="ts">
	import type { Session } from '../core/session'
	import type { Navigation } from '../core/navigation.svelte'
	import { instance } from '../core/instance'
	import type { Lang } from '../board/types'
	import Browser from './Browser.svelte'
	import ProjectFiles from './ProjectFiles.svelte'
	let { nav, session, lang }: { nav: Navigation; session: Session; lang: Lang } = $props()
	const features = instance()
</script>

{#key session}
	{#if (nav.url.searchParams.get('view') ?? nav.url.searchParams.get('show')) === 'team'}
		{#if features?.data?.task_attachments_enabled === false}
			<section class="drive-ui" role="status">
				<p>{lang === 'zh-CN' ? '本站已关闭任务附件，项目文件暂不可用。' : 'Task attachments are disabled on this site.'}</p>
				<button class="action frame" onclick={() => nav.go('/drive', true)}>
					{lang === 'zh-CN' ? '返回我的网盘' : 'Back to Drive'}
				</button>
			</section>
		{:else}
			<ProjectFiles {session} {lang} {nav} />
		{/if}
	{:else}
		<Browser {nav} {session} {lang} />
	{/if}
{/key}
