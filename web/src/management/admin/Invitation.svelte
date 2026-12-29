<script lang="ts">
	import { localize } from '../../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import * as sdk from '@sdk/sdk.gen'
	import { onMount } from 'svelte'
	import { teams, inviteURL, adminFailure } from './service'
	import { check, type PanelProps } from '../access'
	let { session, lang, nav, close }: PanelProps & { close: () => void } = $props()
	let dialog: HTMLDialogElement
	let zh = $derived(lang === 'zh-CN'),
		q = $state(''),
		query = $state(''),
		page = $state(1),
		busy = $state(false),
		error = $state(''),
		link = $state(''),
		name = $state(''),
		limit = $state<number | undefined>(1),
		expiry = $state(''),
		skip = $state(false),
		review = $state(false),
		selected = $state.raw<{ id: number; name: string }[]>([]),
		show = $state(false),
		copied = $state(false),
		manual = $state(false)
	const ctl = new AbortController()
	onMount(() => {
		dialog.showModal()
		return () => {
			ctl.abort()
			dialog.close()
			link = ''
		}
	})
	const options = createQuery(() => ({ ...teams(session, page, query), enabled: show && !link }))
	$effect(() =>
		nav.guard(
			(quit) =>
				!busy &&
				(!link ||
					(!quit &&
						window.confirm(
							zh ? '离开将无法再次查看此链接。继续吗？' : 'Leave now? This link cannot be viewed again.',
						))),
		),
	)
	function toggle(id: number | undefined, label: string | undefined) {
		if (!id) return
		selected = selected.some((t) => t.id === id)
			? selected.filter((t) => t.id !== id)
			: [...selected, { id, name: label || '#' + id }]
		review = false
	}
	async function submit(e: SubmitEvent) {
		e.preventDefault()
		if (!name.trim() || link || busy || !review) return
		const date = expiry ? new Date(expiry) : undefined
		if (date && !(date.getTime() > Date.now())) {
			error = zh ? '请选择未来的到期时间。' : 'Choose an expiry in the future.'
			return
		}
		if (limit != null && (!Number.isSafeInteger(limit) || limit < 1)) {
			error = zh ? '使用次数必须是正整数。' : 'Use a positive whole number for allowed uses.'
			return
		}
		busy = true
		error = ''
		try {
			const { data } = await sdk.adminInviteLinksCreate({
				client: session.client,
				signal: ctl.signal,
				body: {
					name: name.trim(),
					expires_at: date?.toISOString() ?? null,
					max_uses: limit ?? null,
					team_ids: selected.map((t) => t.id),
					skip_email_confirm: skip,
				},
			})
			check(session, ctl.signal)
			link = inviteURL(data.token)
		} catch (e) {
			error = adminFailure(e, zh)
			review = false
		} finally {
			busy = false
		}
	}
	async function copy() {
		try {
			await navigator.clipboard.writeText(link)
			copied = true
		} catch {
			manual = true
		}
	}
</script>

<dialog
	class="mg-modal"
	bind:this={dialog}
	aria-labelledby="new-invite"
	oncancel={(e) => {
		e.preventDefault()
		if (!busy && !link) close()
	}}
>
	<div class="mg-stack">
		<h2 id="new-invite">{zh ? '创建注册邀请' : 'Create invitation'}</h2>
		{#if link}
			<p class="mg-caution">
				{zh
					? '请妥善保管，此链接仅显示一次。收到链接的人可以注册并加入指定团队。'
					: 'Keep the link private. It is shown only once and can grant registration and team access.'}
			</p>
			<label>
				{zh ? '邀请链接' : 'Invitation link'}<textarea
					readonly
					rows="4"
					value={link}
					onclick={(e) => e.currentTarget.select()}></textarea>
			</label>
			{#if manual}<p role="status">
					{zh ? '请选中链接手动复制。' : 'Select and copy the link manually.'}
				</p>{/if}
			<div class="mg-actions">
				<button class="action primary" onclick={copy}>
					{copied ? (zh ? '已复制' : 'Copied') : zh ? '复制链接' : 'Copy link'}
				</button>
				<button class="action" onclick={close}>{zh ? '已保存，关闭' : 'I saved it, close'}</button>
			</div>
		{:else}
			<form
				class="mg-stack"
				onsubmit={submit}
				autocomplete="off"
				oninput={(e) => {
					if ((e.target as HTMLInputElement).name !== 'confirm') review = false
				}}
			>
				<label>
					{zh ? '邀请名称' : 'Invitation name'}<input
						required
						maxlength="250"
						bind:value={name}
						disabled={busy}
					/>
				</label>
				<div class="mg-fields">
					<label>
						{zh ? '最多使用次数' : 'Maximum uses'}<input
							type="number"
							min="1"
							step="1"
							placeholder={zh ? '不限制' : 'Unlimited'}
							bind:value={limit}
							disabled={busy}
						/>
					</label>
					<label>
						{zh ? '到期时间（本地时间）' : 'Expires (local time)'}<input
							type="datetime-local"
							bind:value={expiry}
							disabled={busy}
						/><small>{zh ? '留空则长期有效。' : 'Leave blank for no expiry.'}</small>
					</label>
				</div>
				<label class="mg-check">
					<input type="checkbox" bind:checked={skip} disabled={busy} />{zh
						? '跳过邮箱验证'
						: 'Skip email verification'}
				</label>
				<div class="mg-actions">
					<button
						type="button"
						class="action"
						disabled={busy}
						aria-expanded={show}
						onclick={() => (show = !show)}
					>
						{zh ? '注册后加入团队' : 'Join teams on signup'} · {selected.length}
					</button>
					{#each selected as item (item.id)}
						<button type="button" class="action" disabled={busy} onclick={() => toggle(item.id, item.name)}>
							{item.name} ×
						</button>
					{/each}
				</div>
				{#if show}
					<div class="mg-stack mg-block">
						<p class="mg-muted">
							{zh
								? '只列出你管理的本地团队。成员注册时会重新检查你的权限。'
								: 'Only local teams you manage appear here. Your permissions are checked again at signup.'}
						</p>
						<label>
							{zh ? '查找团队' : 'Find teams'}<input
								type="search"
								bind:value={q}
								onkeydown={(e) => {
									if (e.key === 'Enter') {
										e.preventDefault()
										query = q.trim()
										page = 1
									}
								}}
								maxlength="250"
								disabled={busy}
							/>
						</label>
						<button
							type="button"
							class="action"
							disabled={busy}
							onclick={() => {
								query = q.trim()
								page = 1
							}}
						>
							{zh ? '搜索' : 'Search'}
						</button>
						{#if options.isError}<p role="alert">{adminFailure(options.error, zh)}</p>
						{:else if options.data}
							<div class="team-options">
								{#each options.data.items ?? [] as team (team.id)}
									<label class="mg-check">
										<input
											type="checkbox"
											disabled={busy || !team.id}
											checked={selected.some((t) => t.id === team.id)}
											onchange={() => toggle(team.id, team.name)}
										/>{team.name} · #{team.id}
									</label>
								{:else}<p>{zh ? '未找到可选团队。' : 'No eligible teams.'}</p>{/each}
							</div>
							{#if (options.data.total_pages ?? 0) > 1}
								<div class="mg-actions">
									<button type="button" class="action" disabled={page <= 1 || busy} onclick={() => page--}>
										{localize('misc.previous', zh ? '上一页' : 'Previous')}
									</button>
									{page} / {options.data.total_pages}
									<button
										type="button"
										class="action"
										disabled={page >= (options.data.total_pages ?? 1) || busy}
										onclick={() => page++}
									>
										{localize('misc.next', zh ? '下一页' : 'Next')}
									</button>
								</div>
							{/if}
						{:else}<p role="status">{zh ? '正在读取团队…' : 'Loading teams…'}</p>{/if}
					</div>
				{/if}
				<label class="mg-check">
					<input type="checkbox" bind:checked={review} name="confirm" required disabled={busy} />{zh
						? '已核对次数、有效期、邮箱验证和团队权限。'
						: 'I reviewed the usage limit, expiry, email verification and team access.'}
				</label>
				{#if error}<p role="alert" class="mg-error">{error}</p>{/if}
				<div class="mg-actions">
					<button type="button" class="action" disabled={busy} onclick={close}>
						{localize('misc.cancel', zh ? '取消' : 'Cancel')}
					</button>
					<button class="action primary" disabled={!review || !name.trim() || busy}>
						{zh ? '创建链接' : 'Create link'}
					</button>
				</div>
			</form>
		{/if}
	</div>
</dialog>

<style>
	.team-options {
		max-height: 14rem;
		overflow: auto;
	}
</style>
