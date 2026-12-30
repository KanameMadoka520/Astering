<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { createQuery } from '@tanstack/svelte-query'
	import {
		ArrowUpRight,
		ChevronDown,
		Image,
		Mail,
		Monitor,
		KeyRound,
		UserRound,
		Shield,
	} from '@lucide/svelte'
	import { section, sections, captions, route, type Context } from './model'
	import { general, capabilities, message } from './service'
	import { access, destinations } from '../management/access'
	import General from './General.svelte'
	import Avatar from './Avatar.svelte'
	import Devices from './Devices.svelte'
	import Credentials from './Credentials.svelte'
	import Factor from './Factor.svelte'
	let { nav, session, lang, language, theme, appearance, projects, exit }: Context = $props()
	let zh = $derived(lang === 'zh-CN'),
		tab = $derived(section(nav.url))
	let names = $derived.by(() => {
		const [general, avatar, email, sessions, password, factor] = captions(zh)
		return [
			localize('user.settings.general.title', general),
			localize('user.settings.avatar.title', avatar),
			localize('user.auth.email', email),
			localize('user.settings.sessions.title', sessions),
			localize('user.auth.password', password),
			localize('user.settings.totp.title', factor),
		]
	})
	const moreId = $props.id()
	let expanded = $state(false)
	const icons = [UserRound, Image, Mail, Monitor, KeyRound, Shield]
	const accessQuery = createQuery(() => access(session, true))
	const info = createQuery(() => ({ ...capabilities(session), enabled: !session.guest }))
	const query = createQuery(() => ({ ...general(session), enabled: !session.guest && tab === 'general' }))
	let totp = $derived(info.data?.totp_enabled && session.user.is_local_user)
	let more = $derived([
		['/notifications', localize('notification.title', zh ? '通知中心' : 'Notifications')],
		['/user/settings/push', localize('bark.title', zh ? '手机推送' : 'Mobile push')],
		['/user/settings/feeds', localize('user.settings.feeds.title', zh ? '通知订阅' : 'Atom feed')],
		['/user/settings/bots', localize('user.settings.bots.title', zh ? '机器人账户' : 'Bot accounts')],
		...(info.data?.webhooks_enabled
			? [
					[
						'/user/settings/webhooks',
						localize('user.settings.webhooks.title', zh ? '个人 Webhook' : 'Personal webhooks'),
					],
				]
			: []),
		['/user/settings/mcp', zh ? 'MCP 接入' : 'MCP access'],
		['/user/settings/api-tokens', localize('user.settings.apiTokens.title', zh ? 'API 令牌' : 'API tokens')],
		...(info.data?.caldav_enabled ? [['/user/settings/caldav', 'CalDAV']] : []),
		['/user/settings/storage', localize('storage.title', zh ? '空间清理' : 'Storage')],
		['/wellness?tab=settings', zh ? '休养生息与可见范围' : 'Wellness and sharing'],
		[
			'/user/settings/data-export',
			localize('user.export.title', zh ? '导出个人数据' : 'Export personal data'),
		],
		['/user/settings/migrate', localize('migrate.title', zh ? '导入数据' : 'Import data')],
		['/user/settings/showcase', localize('tcymc.text.public_page', zh ? '个人公开页' : 'Public page')],
		['/user/settings/ai', localize('tcymc.text.ai_and_voice_settings', zh ? '模型接入' : 'AI connections')],
		...destinations(zh, accessQuery.data)
			.filter((d) => !['users', 'projects', 'invites'].includes(d.key))
			.map((d) => [d.href, d.label]),
	])
	function go(e: MouseEvent & { currentTarget: HTMLAnchorElement }) {
		if (e.ctrlKey || e.altKey || e.shiftKey || e.metaKey || e.button !== 0) return
		e.preventDefault()
		nav.go(e.currentTarget.href)
	}
</script>

{#if session.guest}<p class="stage">{zh ? '访客无法管理账户。' : 'Guests cannot manage accounts.'}</p>
{:else}
	<div class="profile-page">
		<div class="profile-layout">
			<nav aria-label={localize('user.settings.title', zh ? '个人设置' : 'Account settings')}>
				<div class="profile-head">
					<span class="tape"></span>
					<h1>{localize('user.settings.title', zh ? '个人设置' : 'My account')}</h1>
					<small>@{session.user.username}</small>
				</div>
				<div class="profile-links">
					{#each sections as key, i}
						{#if (key !== 'totp' || totp || tab === key) && (key !== 'password-update' || session.user.is_local_user)}
							{const Icon = $derived(icons[i])}
							<a href={route(key)} aria-current={tab === key ? 'page' : undefined} onclick={go}>
								<Icon size={16} />{names[i]}
							</a>
						{/if}
					{/each}
				</div>
				<button
					class="more-toggle"
					aria-controls={moreId}
					aria-expanded={expanded}
					onclick={() => (expanded = !expanded)}
				>
					<strong>{zh ? '更多设置' : 'More settings'}</strong>
					<span>{zh ? '通知、模型、存储等' : 'AI, alerts, storage…'}</span>
					<ChevronDown size={16} />
				</button>
				<div class="more" id={moreId}>
					{#each more as link}
						<a href={link[0]} onclick={go}>{link[1]}<ArrowUpRight size={14} /></a>
					{/each}
					{#if accessQuery.isError || accessQuery.data?.incomplete}
						<button class="action" onclick={() => accessQuery.refetch()} disabled={accessQuery.isFetching}>
							{zh ? '重新检查管理权限' : 'Recheck access'}
						</button>
					{/if}
				</div>
			</nav>
			{#key tab}
				<div class="profile-content">
					{#if tab === 'general'}
						{#if query.isError}
							<p class="issue" role="alert">{message(query.error, zh)}</p>
							<button class="action" onclick={() => query.refetch()}>
								{localize('misc.retry', zh ? '重试' : 'Retry')}
							</button>
						{:else if query.data}<General
								{session}
								{lang}
								{nav}
								{exit}
								{projects}
								{theme}
								{appearance}
								{language}
								initial={query.data}
							/>
						{:else}<p role="status">
								{localize('misc.loading', zh ? '正在读取个人设置…' : 'Loading settings…')}
							</p>{/if}
					{:else if tab === 'avatar'}<Avatar {nav} {lang} {session} />
					{:else if tab === 'sessions'}<Devices {nav} {lang} {session} />
					{:else if tab === 'totp'}
						{#if totp}<Factor {nav} {lang} {session} {exit} />
						{:else if info.isPending}<p role="status">
								{zh ? '正在检查两步验证设置…' : 'Checking two-factor availability…'}
							</p>
						{:else if info.isError}<button class="action" onclick={() => info.refetch()}>
								{zh ? '重新检查' : 'Check again'}
							</button>
						{:else}<p>
								{zh
									? '此账户或站点未开放两步验证。'
									: 'Two-factor setup is unavailable for this site or account.'}
							</p>{/if}
					{:else}<Credentials {nav} {lang} {session} {exit} email={tab === 'email-update'} />{/if}
				</div>
			{/key}
		</div>
	</div>
{/if}

<style>
	.profile-page {
		height: 100%;
		width: 100%;
		overflow: auto;
		min-width: 0;
		min-height: 0;
		container: settings / inline-size;
		background-image: radial-gradient(var(--line) 0.74px, transparent 0.95px);
		background-size: 9px 9px;
	}
	.profile-layout {
		max-width: 76rem;
		margin-inline: auto;
		display: grid;
		grid-template-columns: clamp(12rem, 23cqi, 16rem) minmax(0, 1fr);
		gap: clamp(14px, 2.4cqi, 40px);
		padding: clamp(14px, 3.2cqi, 46px);
	}
	nav {
		background: var(--surface);
		border: 1px solid var(--line);
		border-top: 4px solid var(--ink);
		align-self: start;
		position: sticky;
		top: 12px;
		max-height: calc(100dvh - 100px);
		overflow: auto;
	}
	.profile-head {
		padding: 16px;
		overflow-wrap: anywhere;
	}
	h1 {
		font: 800 1.48rem/1.26 var(--display);
		margin: 14px 0 6px;
	}
	small {
		color: var(--muted);
	}
	.tape {
		display: block;
		width: 60px;
	}
	nav a {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 12px 15px;
		min-height: 44px;
		font-size: 0.88rem;
		font-weight: 650;
		text-decoration: none;
	}
	nav a:hover {
		background: var(--paper);
	}
	nav a[aria-current] {
		background: var(--ink);
		color: var(--surface);
		box-shadow: inset 4px 0 var(--accent);
	}
	.more {
		border-top: 1px solid var(--line);
		padding-block: 5px;
	}
	.more-toggle {
		display: none;
	}
	.more a {
		color: var(--blue);
		justify-content: space-between;
		font-size: 0.81rem;
	}
	.profile-content {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.profile-content :global(section) {
		background: var(--surface);
		border: 1px solid var(--line);
		border-top: 2px solid var(--ink);
		padding: clamp(14px, 2cqi, 28px);
		margin-bottom: 14px;
	}
	.profile-content :global(h3) {
		display: flex;
		align-items: center;
		gap: 7px;
		margin: 0;
		font: 760 1.1rem/1.4 var(--display);
	}
	.profile-content :global(fieldset) {
		padding: 0;
		margin: 0;
		border: 0;
		min-width: 0;
	}
	.profile-content :global(p) {
		color: var(--muted);
		font-size: 0.875rem;
		line-height: 1.6;
		margin-block: 12px;
	}
	.profile-content :global(p.issue) {
		color: var(--error);
	}
	.profile-content :global(label) {
		display: grid;
		gap: 6px;
		min-width: 0;
		font-size: 0.86rem;
		font-weight: 600;
		margin-block: 13px;
	}
	.profile-content :global(input),
	.profile-content :global(select) {
		width: 100%;
		max-width: 100%;
		min-height: 40px;
		margin: 0;
		border: 1px solid var(--line);
		border-radius: 0;
		padding: 7px 10px;
		font: 450 0.92rem var(--font);
		background: var(--surface);
	}
	.profile-content :global(input[type='checkbox']) {
		width: 18px;
		height: 18px;
		min-height: 0;
		flex: none;
		margin: 0;
		accent-color: var(--ink);
	}
	.profile-content :global(label.check) {
		display: flex;
		align-items: center;
		gap: 9px;
		min-height: 30px;
		font-weight: 500;
		line-height: 1.5;
		margin-block: 7px;
	}
	.profile-content :global(.grid) {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		column-gap: 18px;
	}
	.profile-content :global(.grid label) {
		margin-bottom: 5px;
	}
	.profile-content :global(.row) {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		align-items: center;
		gap: 8px;
		margin-bottom: 12px;
	}
	.profile-content :global(summary) {
		cursor: pointer;
		font-weight: 700;
	}
	@container settings (max-width:790px) {
		.profile-layout {
			display: block;
			padding: 10px;
		}
		nav {
			position: static;
			max-height: none;
			overflow: visible;
			margin-bottom: 10px;
		}
		.profile-head {
			display: flex;
			gap: 8px;
			align-items: center;
			justify-content: space-between;
			padding: 8px 10px;
			border-bottom: 1px solid var(--line);
		}
		.tape {
			display: none;
		}
		h1 {
			font-size: 1.1rem;
			margin: 0;
			flex: none;
		}
		.profile-links,
		.more {
			display: grid;
			grid-template-columns: repeat(3, minmax(0, 1fr));
			padding: 0;
		}
		.more-toggle {
			display: flex;
			align-items: center;
			gap: 8px;
			width: 100%;
			min-height: 44px;
			padding: 8px 10px;
			text-align: start;
			background: var(--paper);
			border: 0;
			border-top: 1px solid var(--line);
			color: var(--ink);
			font: inherit;
			font-size: 0.83rem;
			overflow-wrap: anywhere;
		}
		.more-toggle span {
			margin-inline-start: auto;
			color: var(--muted);
		}
		.more-toggle :global(svg) {
			flex: none;
		}
		.more-toggle[aria-expanded='true'] :global(svg) {
			transform: rotate(180deg);
		}
		.more-toggle[aria-expanded='false'] + .more:not(:focus-within) {
			display: none;
		}
		nav a,
		.more a {
			justify-content: center;
			gap: 4px;
			padding: 5px 3px;
			text-align: center;
			font-size: 0.79rem;
		}
	}
	@media (max-height: 460px) {
		@container settings (min-width: 38rem) and (max-width: 790px) {
			/* Keep the first field clear of the sticky action bar in landscape. */
			nav {
				display: grid;
				grid-template-columns: minmax(0, 1fr) minmax(0, 3fr) minmax(0, 1fr);
			}
			.profile-head {
				align-items: start;
				justify-content: center;
				flex-direction: column;
				border-bottom: 0;
				border-inline-end: 1px solid var(--line);
			}
			.more-toggle {
				display: grid;
				grid-template-columns: minmax(0, 1fr) auto;
				align-content: center;
				column-gap: 4px;
				border-top: 0;
				border-inline-start: 1px solid var(--line);
			}
			.more-toggle span {
				grid-column: 1 / -1;
				grid-row: 2;
				margin: 0;
			}
			.more {
				grid-column: 1 / -1;
			}
		}
	}
	@container settings (max-width:540px) {
		.profile-layout {
			padding: 6px;
		}
		.profile-content :global(.grid) {
			grid-template-columns: minmax(0, 1fr);
		}
		.profile-content :global(input),
		.profile-content :global(select) {
			font-size: 1rem;
		}
		.profile-content :global(label.check) {
			min-height: 40px;
		}
		.more {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		nav a :global(svg) {
			display: none;
		}
	}
</style>
