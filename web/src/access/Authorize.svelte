<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { oauthAuthorize } from '@sdk/sdk.gen'
	import { ArrowRight, MonitorSmartphone } from '@lucide/svelte'
	import type { Session } from '../core/session'
	import type { Entry } from './entry'
	import { nativeTarget } from './entry'
	import Brand from '../shell/Brand.svelte'
	let {
		entry,
		session,
		zh,
		leave,
	}: { entry: Extract<Entry, { kind: 'authorize' }>; session: Session; zh: boolean; leave: () => void } =
		$props()
	let running = $state(false),
		error = $state(false),
		sent = $state(false)
	async function accept() {
		if (running || sent) return
		running = true
		error = false
		try {
			const body = entry.body
			const next = nativeTarget(body.redirect_uri ?? '')
			if (!next) throw Error()
			const { data } = await oauthAuthorize({ body, client: session.client })
			if (
				!data.code ||
				data.redirect_uri !== body.redirect_uri ||
				data.state !== body.state ||
				session.signal.aborted
			)
				throw Error()
			next.searchParams.set('code', data.code)
			if (data.state) next.searchParams.set('state', data.state)
			sent = true
			location.assign(next.href)
		} catch {
			error = true
		} finally {
			running = false
		}
	}
</script>

<main>
	<section>
		<Brand />
		<div class="tape"></div>
		<MonitorSmartphone size={32} />
		<h1>{zh ? '允许应用登录？' : 'Sign in to this app?'}</h1>
		<p>
			{zh
				? '此应用将以你的身份访问并更改你有权限使用的数据。仅在你刚刚从该设备发起登录，且信任此应用时继续。'
				: 'This application can read and change data as you. Continue only if you started sign-in on this device and trust the application.'}
		</p>
		<dl>
			<dt>{localize('user.settings.groups.account', zh ? '账号' : 'Account')}</dt>
			<dd>{session.user.username}</dd>
			<dt>{zh ? '应用标识（自报）' : 'App identifier (unverified)'}</dt>
			<dd><bdi>{entry.body.client_id}</bdi></dd>
			<dt>{zh ? '返回地址' : 'Return to'}</dt>
			<dd><bdi>{entry.body.redirect_uri}</bdi></dd>
		</dl>
		{#if error}<p role="alert" class="issue">
				{zh ? '授权未完成。请从原应用重新登录。' : 'Authorization failed. Start again from the app.'}
			</p>
		{:else if sent}<p role="status">
				{zh ? '已发送授权。请回到原应用继续。' : 'Authorization sent. Return to the app to continue.'}
			</p>{/if}
		<div class="controls">
			<button class="action" disabled={running} onclick={leave}>
				{sent || error
					? zh
						? '返回工作台'
						: 'Back to workspace'
					: localize('misc.cancel', zh ? '取消' : 'Cancel')}
			</button>
			{#if !sent && !error}<button class="primary action" onclick={accept} disabled={running}>
					{zh ? '允许登录' : 'Allow sign-in'}<ArrowRight class="flow-icon" size={18} />
				</button>{/if}
		</div>
	</section>
</main>

<style>
	main {
		height: 100%;
		display: grid;
		place-items: center;
		overflow: auto;
		padding: 16px;
		background: var(--paper);
	}
	section {
		width: min(100%, 32rem);
		min-width: 0;
		background: var(--surface);
		border: 1px solid var(--line);
		padding: clamp(18px, 4vw, 36px);
		overflow-wrap: anywhere;
	}
	.tape {
		margin: 18px 0;
	}
	h1 {
		font-size: clamp(1.45rem, 4vw, 2rem);
		line-height: 1.13;
	}
	p {
		line-height: 1.65;
	}
	dl {
		margin-block: 20px;
		display: grid;
		grid-template-columns: minmax(auto, 35%) 1fr;
		gap: 12px;
		padding: 14px 0;
		border-block: 1px solid var(--line);
	}
	dt {
		color: var(--muted);
	}
	dd {
		font-weight: 620;
		margin: 0;
	}
	.controls {
		display: flex;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 10px;
	}
	@media (max-width: 420px) {
		dl {
			display: block;
		}
		dd {
			margin-top: 4px;
		}
		dd + dt {
			margin-top: 12px;
			font-size: 0.875rem;
		}
		dt {
			font-size: 0.875rem;
		}
	}
</style>
