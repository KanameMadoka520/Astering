<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { openView } from '../core/viewLoader'
	import type { TeamReadBody } from '@sdk/types.gen'
	import { untrack } from 'svelte'
	import { Check } from '@lucide/svelte'
	import { type Context, validTeamName, sameProfile } from './model'
	import { createTeam, updateTeam, describe } from './service'
	let {
		nav,
		session,
		lang,
		allowPublic,
		team,
		finish,
	}: Context & { allowPublic: boolean; team?: TeamReadBody; finish?: (saved: boolean) => void } = $props()
	let zh = $derived(lang === 'zh-CN')
	const start = untrack(() => team ?? {})
	let name = $state(start.name || ''),
		description = $state(start.description || ''),
		visible = $state(!!start.is_public)
	let body = $derived({ name: name.trim(), description, is_public: visible })
	let busy = $state(false),
		skip = $state(false),
		fault = $state(''),
		editorFailed = $state(false)
	let dirty = $derived(!sameProfile(body, start))
	let valid = $derived(validTeamName(name) && !busy && !fault && dirty && !editorFailed)
	function leave(document = false) {
		return (
			skip ||
			(!busy &&
				(!dirty ||
					(!document && confirm(zh ? '放弃尚未保存的团队资料？' : 'Discard unsaved changes to this team?'))))
		)
	}
	$effect(() => nav.guard(leave))
	function cancel() {
		if (!finish) {
			nav.go('/teams')
			return
		}
		if (leave()) finish(false)
	}
	async function save() {
		if (!valid) return
		busy = true
		try {
			if (start.id) {
				await updateTeam(session, start, body)
				skip = true
				finish?.(true)
			} else {
				const id = await createTeam(session, body)
				skip = true
				nav.go('/teams/' + id + '/edit', true)
			}
		} catch (e) {
			fault = describe(e, zh)
		} finally {
			busy = false
		}
	}
	const editor = openView('editor/Editor', () => import('../editor/Editor.svelte')).catch(() => {
		editorFailed = true
	})
</script>

<article class="sharing-panel profile">
	<label class="field">
		{localize('team.attributes.name', zh ? '团队名称' : 'Team name')}
		<input
			bind:value={name}
			disabled={busy}
			autocomplete="off"
			placeholder={zh ? '例如，研究小组' : 'e.g. Research group'}
			required
		/>
		{#if name && !validTeamName(name)}<span class="critical">
				{zh ? '名称需为 1 至 250 个字符。' : 'Use 1 to 250 characters.'}
			</span>{/if}
	</label>
	<div class="field">{localize('team.attributes.description', zh ? '团队简介' : 'About the team')}</div>
	{#await editor}<p role="status">{zh ? '加载编辑器…' : 'Loading editor…'}</p>
	{:then module}{#if module}
			<module.default
				{lang}
				initial={start.description || ''}
				label={localize('team.attributes.description', zh ? '团队简介' : 'Team description')}
				change={(html) => (description = html)}
				disabled={busy}
			/>
		{:else}<p class="critical" role="alert">
				{zh ? '编辑器未能加载，请刷新后重试。' : 'Could not load the editor. Refresh and retry.'}
			</p>{/if}
	{/await}
	{#if allowPublic}
		<div>
			<label class="check">
				<input type="checkbox" bind:checked={visible} disabled={busy} />{zh
					? '将团队列入公开名录'
					: 'List this team publicly'}
			</label>
			<p class="hint">
				{zh
					? '本站用户可以找到团队、查看成员名单并将项目共享给团队。团队项目本身不会因此公开。'
					: 'Other accounts can discover this team, see its roster and share projects with it. Existing projects stay private.'}
			</p>
		</div>
	{/if}
	{#if fault}<p role="alert" class="critical">{fault}</p>{/if}
	<div class="sharing-actions">
		<button class="action frame" onclick={cancel} disabled={busy}>
			{fault ? (zh ? '返回核对' : 'Back to review') : localize('misc.cancel', zh ? '取消' : 'Cancel')}
		</button>
		<button class="action solid" disabled={!valid} onclick={save}>
			<Check size={16} />{busy
				? localize('misc.saving', zh ? '保存中…' : 'Saving…')
				: team
					? localize('misc.save', zh ? '保存修改' : 'Save changes')
					: localize('team.create.title', zh ? '创建团队' : 'Create team')}
		</button>
	</div>
</article>

<style>
	.profile {
		padding: clamp(14px, 2.4vw, 25px);
		max-width: 840px;
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 14px;
	}
	.profile :global(.editor) {
		min-height: 160px;
	}
	.profile .sharing-actions {
		justify-content: flex-end;
	}
</style>
