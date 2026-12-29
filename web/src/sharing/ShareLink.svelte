<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { Check, Copy, ShieldCheck } from '@lucide/svelte'
	import { onMount, tick, untrack } from 'svelte'
	import Modal from '../drive/Modal.svelte'
	import { describe, makeLink, readLink } from './service'
	import { role, shareURL, validPassword, type Context } from './model'
	import type { LinkShareReadBody, Project } from '@sdk/types.gen'
	import Permission from './Permission.svelte'
	let {
		nav,
		session,
		lang,
		project,
		id,
		openingViews,
		finish,
	}: Context & {
		project: Project
		id?: number
		openingViews: Map<number, number>
		finish: (refresh: boolean) => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let value = $state.raw<LinkShareReadBody>(),
		level = $state(0),
		name = $state(''),
		password = $state(''),
		busy = $state(false),
		created = $state(false),
		error = $state(''),
		ack = $state(false)
	let openId = $state(untrack(() => id)),
		view = $state(
			untrack(() => {
				const saved = id ? openingViews.get(id) : undefined
				return saved && project.views?.some((item) => item.id === saved) ? saved : 0
			}),
		)
	let link = $derived(value ? shareURL(location.origin, value, view) : '')
	let input = $state<HTMLInputElement>(),
		copied = $state(false),
		manual = $state(false)
	let valid = $derived(
		!busy && !error && validPassword(password) && (!password || !!password.trim()) && (level === 0 || ack),
	)
	const controller = new AbortController()
	$effect(() => nav.guard(() => !busy))
	onMount(() => {
		if (id) void resolve(id)
		return () => controller.abort()
	})
	async function resolve(share: number) {
		error = ''
		try {
			value = await readLink(session, project.id!, share, controller.signal)
			if (!link) throw new Error()
		} catch (e) {
			if (!controller.signal.aborted) error = describe(e, zh)
		}
	}
	async function create() {
		if (!valid || openId) return
		busy = true
		try {
			const share = await makeLink(session, project.id!, { name: name.trim(), permission: level, password })
			created = true
			openId = share
			password = ''
			await resolve(share)
		} catch (e) {
			error = describe(e, zh)
		} finally {
			busy = false
		}
	}
	async function copy() {
		if (!link) return
		try {
			await navigator.clipboard.writeText(link)
			copied = true
		} catch {
			manual = true
			await tick()
			input?.focus()
			input?.select()
		}
	}
	function close() {
		value = undefined
		password = ''
		finish(!!error || created)
	}
</script>

<Modal
	{lang}
	kicker={project.title || '#' + project.id}
	title={created
		? zh
			? '链接已创建'
			: 'Link created'
		: id
			? zh
				? '获取分享链接'
				: 'Get share link'
			: localize('project.share.links.create', zh ? '新建分享链接' : 'Create share link')}
	locked={busy}
	{close}
>
	{#if error}
		<p class="critical" role="alert">{error}</p>
	{:else if openId}
		{#if !value}<p role="status">{zh ? '正在核实链接…' : 'Verifying link…'}</p>
		{:else}
			<div class="summary">
				<strong class="row-name">{value.name || '#' + openId}</strong> · {role(value.permission, zh)}
				{#if value.sharing_type === 2}<span>
						<ShieldCheck size={15} />{zh ? '有密码' : 'Password required'}
					</span>{/if}
			</div>
			<label class="field">
				{localize('project.share.links.view', zh ? '首选视图' : 'Opening view')}
				<select
					bind:value={view}
					onchange={(event) => {
						if (openId) openingViews.set(openId, Number(event.currentTarget.value))
						manual = false
						copied = false
					}}
				>
					<option value={0}>{zh ? '默认视图' : 'Default view'}</option>
					{#each project.views ?? [] as item (item.id)}
						<option value={item.id}>{item.title || item.view_kind}</option>
					{/each}
				</select>
			</label>
			<p class="notice">
				{zh
					? '仅限本项目。视图决定打开位置，不能限制可见内容。请只把链接交给可信的人。'
					: 'Only this project is shared. The opening view does not restrict visibility. Send this link only to trusted people.'}
			</p>
			{#if manual}
				<label class="field">
					{zh ? '剪贴板不可用，请手动复制' : 'Clipboard unavailable. Copy manually.'}<input
						bind:this={input}
						readonly
						value={link}
						autocomplete="off"
						spellcheck="false"
						onclick={() => input?.select()}
					/>
				</label>
			{/if}
			{#if copied}<p class="notice" role="status">{zh ? '已复制到剪贴板。' : 'Copied to clipboard.'}</p>{/if}
		{/if}
	{:else}
		<Permission
			{zh}
			bind:level={
				() => level,
				(value) => {
					level = value
					ack = false
				}
			}
			link
			disabled={busy}
		/>
		<label class="field">
			{localize('project.share.links.name', zh ? '链接备注（可选）' : 'Link name (optional)')}<input
				autocomplete="off"
				placeholder={zh ? '例如，发给评审组' : 'e.g. Review group'}
				disabled={busy}
				bind:value={name}
			/>
		</label>
		<label class="field">
			{localize('project.share.links.password', zh ? '访问密码（可选）' : 'Password (optional)')}<input
				type="password"
				autocomplete="new-password"
				disabled={busy}
				bind:value={password}
			/>
		</label>
		{#if !validPassword(password) || (password && !password.trim())}<p role="alert" class="critical">
				{zh
					? '密码最多为 72 字节，不能全是空白字符。'
					: 'Maximum 72 bytes. The password cannot consist of spaces alone.'}
			</p>
		{:else}<p class="hint">
				{password
					? zh
						? '创建后无法查看密码，请单独妥善保管。'
						: 'Store the password separately. It cannot be shown again.'
					: zh
						? '未设置密码，拿到链接的人都可以访问本项目。'
						: 'Without a password, everyone with the link can access this project.'}
			</p>{/if}
		{#if level > 0}<label class="check">
				<input type="checkbox" disabled={busy} bind:checked={ack} />{level === 2
					? zh
						? '确认授予访客项目管理权限'
						: 'Grant visitors project administration access'
					: zh
						? '确认允许访客修改任务'
						: 'Allow visitors to edit tasks'}
			</label>{/if}
	{/if}
	{#snippet footer()}
		<button class="action frame" disabled={busy} onclick={close}>
			{openId || error
				? localize('misc.close', zh ? '关闭' : 'Close')
				: localize('misc.cancel', zh ? '取消' : 'Cancel')}
		</button>
		{#if error && openId}<button class="action solid" disabled={busy} onclick={() => resolve(openId!)}>
				{zh ? '重试获取链接' : 'Retry loading link'}
			</button>{:else if !error}
			{#if !openId}<button class="action solid" onclick={create} disabled={!valid}>
					{busy
						? zh
							? '正在创建…'
							: 'Creating…'
						: localize('project.share.links.create', zh ? '创建链接' : 'Create link')}
				</button>
			{:else if link}<button class="action solid" onclick={copy}>
					{#if copied}<Check size={16} />{:else}<Copy size={16} />{/if}{localize(
						'misc.copy',
						zh ? '复制链接' : 'Copy link',
					)}
				</button>{/if}
		{/if}
	{/snippet}
</Modal>

<style>
	.summary,
	.field {
		margin-bottom: 12px;
	}
	.check {
		margin-top: 8px;
	}
	.summary {
		overflow-wrap: anywhere;
		line-height: 1.75;
	}
	.summary span {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		color: var(--blue);
	}
</style>
