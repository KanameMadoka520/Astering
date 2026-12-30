<script lang="ts">
	import { ArrowUpRight, MessageCirclePlus } from '@lucide/svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import { onDestroy } from 'svelte'
	import { panelFor } from '../conversations/companion'
	import { models } from '../conversations/live'
	import { settings } from '../conversations/modelQuery'
	import portrait from '../conversations/portrait'
	import Modal from '../drive/Modal.svelte'
	import type { Journal } from './types'

	let { journal, day }: { journal: Journal; day: string } = $props()
	let zh = $derived(journal.lang === 'zh-CN')
	let title = $derived(zh ? '让阿罗娜帮我记' : 'Log with Arona')
	let open = $state(false)
	let busy = $state(false)
	let error = $state(false)
	let selected = $state<string>()
	let alive = true
	const services = createQuery(() => ({ ...settings(journal.session), enabled: open }))
	let list = $derived(models(services.data))
	// A refreshed default cannot silently replace the connection shown at consent.
	$effect(() => {
		if (open && selected === undefined && services.data) selected = services.data.assistant ?? ''
	})
	let model = $derived(list.find((item) => item.id === selected))
	let audience = $derived(journal.settings.people.filter((p) => p.outgoing !== null).length)
	onDestroy(() => (alive = false))
	function close() {
		if (busy) return
		open = error = false
		selected = undefined
	}
	async function start() {
		if (busy || !model || !services.data || services.isError) return
		const { session, nav } = journal
		const here = nav.url
		const date = day
		const connection = model.id
		const version = services.data.preferences?.revision ?? 0
		const settingsVersion = services.data.settingsVersion
		const active = () =>
			alive &&
			open &&
			session === journal.session &&
			!session.signal.aborted &&
			nav.url === here &&
			day === date &&
			!services.isError &&
			services.data?.settingsVersion === settingsVersion &&
			(services.data?.preferences?.revision ?? 0) === version &&
			model?.id === connection
		busy = true
		error = false
		try {
			const { newWellnessChat } = await import('../conversations/wellnessChat')
			const id = await newWellnessChat(session, date, connection, version, zh, active)
			if (!id || !active()) {
				error = true
				return
			}
			const panel = panelFor(session)
			if (panel) panel.showChat(id)
			else nav.go('/ai?chat=' + id)
			busy = false
			close()
		} catch {
			error = true
		} finally {
			busy = false
		}
	}
</script>

<button
	class="wj-btn arona-log"
	data-log-with-arona
	aria-label={title}
	aria-haspopup="dialog"
	onclick={() => (open = true)}
>
	<img src={portrait} width="30" height="30" alt="" />
	<strong>{title}</strong>
	<span>
		{zh
			? '发照片或说说吃了什么、喝了多少水、睡了多久'
			: 'Share a photo or describe your meals, water or sleep'}
	</span>
	<ArrowUpRight size={17} />
</button>
{#if open}
	<Modal {title} lang={journal.lang} {close} locked={busy} kicker={'ARONA　/　' + day}>
		<div class="wj-form">
			<p>
				{zh
					? '新对话会带上所选日期。添加餐食照片和说明，或直接写“午餐吃了牛肉面，喝水 300 毫升”。由你点击发送。'
					: 'The new chat starts with your selected date. Attach a meal photo and a note, or write “I had beef noodles and 300 mL of water for lunch.” You decide when to send.'}
			</p>
			{#if services.isError}
				<p role="alert" class="wj-feedback error">
					{zh ? '无法读取模型连接。' : 'Could not load models.'}
					<button class="wj-link" onclick={() => services.refetch()}>{zh ? '重试' : 'Retry'}</button>
				</p>
			{:else if services.isPending}
				<p role="status">{zh ? '正在读取模型连接…' : 'Loading models…'}</p>
			{:else if !list.length}
				<p>{zh ? '请先为阿罗娜添加或选择一个对话模型。' : 'Add or choose a chat model for Arona first.'}</p>
				<button class="wj-btn" onclick={() => journal.nav.go('/user/settings/ai')}>
					{zh ? '设置模型接入' : 'Set up AI connections'}<ArrowUpRight size={16} />
				</button>
			{:else}
				<label class="wj-field">
					<span>{zh ? '接收消息和所需记录的模型' : 'Model receiving your message and relevant records'}</span>
					<select
						value={model?.id ?? ''}
						disabled={busy}
						onchange={(e) => (selected = e.currentTarget.value)}
					>
						<option disabled value="">{zh ? '请选择模型' : 'Choose a model'}</option>
						{#each list as item (item.id)}
							<option value={item.id}>
								{[
									item.name,
									item.model !== item.name ? item.model : '',
									item.shared,
									item.images ? (zh ? '图文' : 'Text + images') : zh ? '仅文字' : 'Text only',
								]
									.filter(Boolean)
									.join(' · ')}
							</option>
						{/each}
					</select>
				</label>
				{#if model && !model.images}
					<small>
						{zh
							? '该模型只支持文字。要发照片，请选择支持图片的模型。'
							: 'This model accepts text only. Choose an image-capable model for photos.'}
					</small>
				{/if}
				<p>
					{zh
						? '仅在这个新对话中允许阿罗娜查看你的饮食、饮水、睡眠和复盘。新增或修改打卡都需你确认。不开启删除、联网或其他模块，不改已有模板。'
						: 'Only this new chat can read your meals, water, sleep and reviews with this permission. You approve each addition or edit. Deletion, web search and other tools stay off. Your scenarios stay unchanged.'}
				</p>
				<small>
					{audience
						? zh
							? `餐饮记录和照片按现有设置对 ${audience} 位好友可见。睡眠和复盘仅自己可见。`
							: `Your current settings share meal and water logs and photos with ${audience} people. Sleep and reviews remain private.`
						: zh
							? '按当前设置，打卡和复盘仅自己可见。'
							: 'Your current settings keep logs and reviews private.'}
				</small>
			{/if}
			{#if error}<p class="wj-feedback error" role="alert">
					{zh
						? '未能打开对话，请检查模型和对话列表后重试。'
						: 'Could not open the chat. Check your model and chat list before retrying.'}
				</p>{/if}
		</div>
		{#snippet footer()}
			<button class="wj-btn" onclick={close} disabled={busy}>{zh ? '取消' : 'Cancel'}</button>
			{#if list.length && !services.isError}
				<button class="wj-btn solid" data-start-wellness-chat onclick={start} disabled={busy || !model}>
					<MessageCirclePlus size={16} />
					{busy ? (zh ? '正在打开…' : 'Opening…') : zh ? '同意并打开对话' : 'Allow and open chat'}
				</button>
			{/if}
		{/snippet}
	</Modal>
{/if}

<style>
	.wj-field select {
		border: 1px solid var(--line);
		background: var(--surface);
		border-radius: 6px;
		min-width: 0;
		width: 100%;
		min-height: 42px;
		font: inherit;
		color: inherit;
		padding-inline: 8px;
	}
	.wj-btn.arona-log {
		width: 100%;
		gap: 0.62rem;
		padding-block: 0.36rem;
		padding-left: 0.5rem;
		border-color: color-mix(in srgb, var(--well-blue) 30%, var(--surface));
		background: linear-gradient(
			100deg,
			color-mix(in srgb, var(--well-blue) 10%, var(--surface)),
			var(--surface) 80%
		);
		color: var(--well-blue);
	}
	.arona-log img {
		object-fit: cover;
		object-position: center 20%;
		border-radius: 50%;
	}
	.arona-log span {
		font-weight: 450;
		font-size: 0.8rem;
		color: var(--muted);
	}
	.arona-log :global(svg) {
		margin-inline-start: auto;
	}
	@container wellness (max-width: 39rem) {
		.arona-log span {
			display: none;
		}
	}
	@media print {
		.wj-btn.arona-log {
			display: none;
		}
	}
</style>
