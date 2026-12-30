<script lang="ts">
	import type { CompassContributor, CompassRevisionSource } from '@sdk/types.gen'
	import { localize } from '../i18n/messages.svelte'
	import { id } from './model'

	let {
		person,
		account,
		source,
		zh,
		original = false,
	}: {
		person?: CompassContributor
		account?: number
		source?: CompassRevisionSource
		zh: boolean
		original?: boolean
	} = $props()
	let profile = $derived(id(account) && person?.id === account ? person : undefined)
	let name = $derived(profile?.name?.trim())
	let username = $derived(profile?.username?.trim())
	let fallback = $derived(
		id(account)
			? localize('compass.people.account', zh ? '账号' : 'Account') + ' #' + account
			: original
				? localize('compass.people.unknownAuthor', zh ? '作者未知' : 'Unknown author')
				: localize('compass.people.unknownEditor', zh ? '编辑者未知' : 'Unknown editor'),
	)
	let via = $derived(
		source === 'arona'
			? localize('compass.people.viaArona', zh ? '阿罗娜代为操作' : 'via Arona')
			: source === 'api_token'
				? localize('compass.people.viaApiToken', zh ? '通过 API 令牌' : 'via API token')
				: '',
	)
</script>

<span class="signature">
	{#if name}<bdi>{name}</bdi>{/if}
	{#if username && name !== username}
		<bdi>@{username}</bdi>
	{:else if name && !username}
		<span>#{account}</span>
	{:else if !name}
		{fallback}
	{/if}
	{#if via}<span> · {via}</span>{/if}
</span>

<style>
	.signature {
		overflow-wrap: anywhere;
	}
</style>
