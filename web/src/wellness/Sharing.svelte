<script lang="ts">
	import { wellnessGrant, wellnessLookup, wellnessRevoke } from '@sdk/sdk.gen'
	import type { WellnessPeer, WellnessPerson } from '@sdk/types.gen'
	import {
		ChevronRight,
		LockKeyhole,
		Search,
		UsersRound,
		ShieldCheck,
		ArrowLeftRight,
		Plus,
	} from '@lucide/svelte'
	import { Failure } from '../core/session'
	import MemberAvatar from '../tasks/MemberAvatar.svelte'
	import Modal from '../drive/Modal.svelte'
	import { explain } from './model'
	import type { Journal } from './types'

	let { journal }: { journal: Journal } = $props()
	let zh = $derived(journal.lang === 'zh-CN')
	let people = $derived(journal.settings.people)
	let outgoing = $derived(people.filter((p) => p.outgoing !== null))
	let username = $state(''),
		error = $state(''),
		busy = $state(false)
	let editing = $state<{ person: WellnessPerson; previous: boolean | null; revoke: boolean }>()
	let allow = $state(false)
	function configure(person: WellnessPerson) {
		const found = people.find((p) => p.id === person.id)
		editing = { person, previous: found?.outgoing ?? null, revoke: false }
		allow = !!found?.outgoing
		error = ''
	}
	async function search(event: SubmitEvent) {
		event.preventDefault()
		if (!username.trim() || busy) return
		busy = true
		error = ''
		try {
			const { data } = await wellnessLookup({
				client: journal.session.client,
				body: { username: username.trim().replace(/^@/, '') },
			})
			journal.session.check()
			configure(data)
		} catch (e) {
			error =
				e instanceof Failure && e.status === 404
					? zh
						? '没有找到这个账号。请输入对方完整的登录用户名，不能添加自己。'
						: 'No matching account. Use their exact username. You cannot add yourself.'
					: explain(e, zh)
		} finally {
			busy = false
		}
	}
	async function save() {
		if (!editing || busy) return
		busy = true
		error = ''
		const { person, previous, revoke } = editing
		const params = { client: journal.session.client, path: { id: person.id } }
		try {
			if (revoke) await wellnessRevoke(params)
			else
				await wellnessGrant({
					...params,
					body: { username: person.username, allow_analysis: allow, previous },
				})
			journal.refresh()
			username = ''
			editing = undefined
			journal.notice(
				revoke
					? zh
						? '已取消对该用户的分享'
						: 'Sharing stopped'
					: zh
						? '可见范围已更新'
						: 'Sharing updated',
			)
		} catch (e) {
			error = explain(e, zh)
			journal.refresh()
		} finally {
			busy = false
		}
	}
	function close() {
		error = ''
		editing = undefined
	}
	function status(p: WellnessPeer) {
		if (p.outgoing === null) return zh ? '对方分享给我' : 'Shared with me'
		if (p.incoming === null) return zh ? '我分享给对方' : 'Shared by me'
		return zh ? '互相可见' : 'Mutual'
	}
</script>

<section class="wj-card wj-form">
	<div class="wj-group-name">
		<UsersRound size={20} />
		<h2>{zh ? '谁能看我的记录' : 'Who can see my journal'}</h2>
	</div>
	<p class={['wj-privacy', { shared: outgoing.length > 0 }]}>
		{#if outgoing.length}<ShieldCheck size={17} />{zh
				? `已对 ${outgoing.length} 人开放`
				: `Shared with ${outgoing.length} people`}
		{:else}<LockKeyhole size={17} />{zh ? '仅自己可见' : 'Only me'}{/if}
	</p>
	<p>
		{zh
			? '手动添加的用户可以查看历史和以后的打卡、照片及你发布的评论，也可以留言。个人目标、分析偏好和密钥始终保密。双方都添加后，动态会汇集到同一个朋友圈。'
			: 'People you add can view and comment on past and future entries, photos and your comments. Your goals, preferences and keys remain private. Add each other to see a mutual feed.'}
	</p>
	<form class="wj-search" onsubmit={search}>
		<label class="wj-field">
			<span>{zh ? '添加本站用户' : 'Add a site member'}</span>
			<input
				type="text"
				placeholder={zh ? '对方的准确用户名' : 'Exact username'}
				required
				autocomplete="off"
				disabled={busy}
				maxlength="250"
				bind:value={username}
			/>
		</label>
		<button class="wj-btn" type="submit" disabled={busy || !username.trim()}>
			<Search size={16} />{zh ? '查找' : 'Find'}
		</button>
	</form>
	{#if error && !editing}<p class="wj-feedback error" role="alert">{error}</p>{/if}
	{#each people as person (person.id)}
		<button class="wj-person" onclick={() => configure(person)}>
			<MemberAvatar session={journal.session} username={person.username} />
			<div>
				<b>{person.name}</b> <span>@{person.username}</span>
				<small>
					{status(person)}{#if person.outgoing !== null}
						· {person.outgoing
							? zh
								? '允许对方分析'
								: 'Analysis allowed'
							: zh
								? '仅查看与评论'
								: 'View and comment'}{/if}
				</small>
			</div>
			{#if person.outgoing === null}<Plus size={17} />{:else}<ChevronRight size={17} />{/if}
		</button>
	{/each}
	<small class="wj-hint">
		<ArrowLeftRight size={15} />{zh
			? '分享长期有效，点选用户可调整或撤销。移除不会更改对方给你的权限。'
			: 'Grants stay in place until revoked. Choose a person to edit or stop your outgoing share.'}
	</small>
</section>
{#if editing}
	<Modal
		title={editing.revoke
			? zh
				? '取消分享？'
				: 'Stop sharing?'
			: editing.previous === null
				? zh
					? '确认添加好友'
					: 'Confirm sharing'
				: zh
					? '修改可见范围'
					: 'Manage sharing'}
		kicker="WELLNESS / ACCESS"
		lang={journal.lang}
		{close}
		locked={busy}
	>
		<div class="wj-form">
			<div class="wj-row wj-who">
				<MemberAvatar session={journal.session} username={editing.person.username} /><b>
					{editing.person.name}
				</b><span>@{editing.person.username}</span>
			</div>
			{#if editing.revoke}
				<p>
					{zh
						? '对方将无法再查看你的记录和照片，也无法发起新的分析。已发送的评论保留，发起人仍可在“我的评论”中删除。'
						: 'They will lose access to your journal and photos. Existing comments remain and can still be deleted by the person who posted them.'}
				</p>
			{:else}
				<p>
					{zh
						? '这位用户可以查看你的全部饮食和饮水打卡、照片及你发布的评论。邀请对方把你添加到他们的可见名单，就能互相看到朋友圈动态。'
						: 'This person will see all your meals, drinks, photos and your comments. Have them share back to join your mutual circle.'}
				</p>
				<label class="wj-permit">
					<input type="checkbox" bind:checked={allow} />
					<span>
						<b>{zh ? '允许对方请阿罗娜分析我的餐食' : 'Allow them to ask Arona about my meals'}</b>
						<small>
							{zh
								? '对方点击后，你的餐食文字和照片可能会发送给对方配置的模型。对方不能使用你的模型密钥。'
								: 'Your meal text and photo may go to their configured model when they ask. They cannot use your API keys.'}
						</small>
					</span>
				</label>
				{#if editing.previous !== null}
					<button
						class="wj-link delete"
						onclick={() => {
							if (editing) editing.revoke = true
						}}
					>
						{zh ? '取消对该用户的分享' : 'Stop sharing with this person'}
					</button>
				{/if}
			{/if}
			{#if error}<p class="wj-feedback error" role="alert">{error}</p>{/if}
		</div>
		{#snippet footer()}
			<button class="wj-btn" disabled={busy} onclick={close}>{zh ? '取消' : 'Cancel'}</button>
			<button
				class={['wj-btn', { danger: editing?.revoke, solid: !editing?.revoke }]}
				onclick={save}
				disabled={busy || (!editing?.revoke && editing?.previous === allow)}
			>
				{editing?.revoke
					? zh
						? '确认取消分享'
						: 'Stop sharing'
					: editing?.previous === null
						? zh
							? '确认分享'
							: 'Share journal'
						: zh
							? '保存权限'
							: 'Save access'}
			</button>
		{/snippet}
	</Modal>
{/if}
