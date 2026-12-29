<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount } from 'svelte'
	import { ArrowRight, ExternalLink } from '@lucide/svelte'
	import type { Session } from '../core/session'
	import { size } from '../drive/model'
	import { providers, files, oauth, upload, endpoint, type ReturnCode, type Provider } from './model'
	import { auth, type Start } from './service'

	let {
		session,
		source,
		zh,
		callback,
		clearCode,
		begin,
		lock,
		changed,
	}: {
		session: Session
		source: Provider
		zh: boolean
		callback?: ReturnCode
		clearCode: () => void
		begin: (action: Start, count: number) => void
		lock: (value: boolean) => void
		changed: (value: boolean) => void
	} = $props()
	let file = $state.raw<File>(),
		node = $state<HTMLInputElement>()
	let url = $state(''),
		token = $state(''),
		username = $state(''),
		password = $state('')
	let method = $state<'token' | 'password'>('token')
	let validUrl = $derived(endpoint(url.trim()))
	let plankaReady = $derived(validUrl && (method === 'token' ? token.trim() : username.trim() && password))
	let controller = $state.raw<AbortController>(),
		problem = $state('')
	let title = $derived(providers[source].name)
	onMount(() => {
		const clear = () => {
			token = password = ''
			clearCode()
			controller?.abort()
		}
		window.addEventListener('pagehide', clear)
		return () => {
			clear()
			window.removeEventListener('pagehide', clear)
		}
	})
	async function login() {
		if (!oauth(source) || controller) return
		const c = new AbortController()
		controller = c
		problem = ''
		lock(true)
		try {
			const next = await auth(session, source, c.signal)
			if (!c.signal.aborted) {
				lock(false)
				location.assign(next)
			}
		} catch {
			if (!c.signal.aborted)
				problem = zh
					? '无法打开授权页面，请检查服务配置后重试。'
					: 'Could not start authorization. Check the service settings and retry.'
		} finally {
			controller = undefined
			lock(false)
		}
	}
	function choose(value?: File) {
		if (!value || !upload(source)) return
		file = undefined
		changed(false)
		if (node) node.value = ''
		if (!value.size || !value.name.toLowerCase().endsWith('.' + files[source].label.toLowerCase())) {
			problem = zh
				? '请检查文件扩展名，并确认文件不为空。'
				: 'Check the file extension and confirm the file is not empty.'
			return
		}
		file = value
		changed(true)
		problem = ''
	}
	function review() {
		if (upload(source) && file) begin({ kind: 'file', source, file }, 0)
		else if (oauth(source) && callback) begin({ kind: 'oauth', source, body: callback }, 0)
		else if (source === 'planka' && plankaReady)
			begin(
				{
					kind: 'credentials',
					body: {
						url: validUrl,
						...(method === 'token' ? { token: token.trim() } : { username: username.trim(), password }),
					},
				},
				0,
			)
	}
</script>

<section>
	{#if upload(source)}
		<div class="group spread">
			<h2>{zh ? '选择导出文件' : 'Choose export file'} · {files[source].label}</h2>
			<input
				type="file"
				hidden
				bind:this={node}
				accept={files[source].accept}
				onchange={(e) => choose(e.currentTarget.files?.[0])}
			/>
			<button class="action frame" onclick={() => node?.click()}>
				{file ? (zh ? '更换文件' : 'Choose another file') : zh ? '选择文件' : 'Select file'}
			</button>
		</div>
		<p class="hint">
			{zh
				? '请选择来自 ' + title + ' 的原始导出文件。确认后才会上传。'
				: 'Use an original ' + title + ' export. Upload starts after confirmation.'}
		</p>
		{#if file}
			<div class="group spread">
				<strong>{file.name} · {size(file.size)}</strong>
				<button
					class="action frame"
					onclick={() => {
						file = undefined
						changed(false)
					}}
				>
					{zh ? '移除文件' : 'Remove file'}
				</button>
			</div>
			<div>
				<button class="action solid" onclick={review}>
					{zh ? '核对导入' : 'Review import'}<ArrowRight size={16} />
				</button>
			</div>
		{/if}
	{:else if oauth(source)}
		<h2>{title} · {zh ? '授权导入' : 'Authorize import'}</h2>
		{#if callback}
			<p>
				{zh
					? '已收到授权回调。请在 10 分钟内确认导入，离开后需要重新授权。'
					: 'Authorization received. Confirm within 10 minutes. Leaving requires reauthorization.'}
			</p>
			<div class="group">
				<button class="action solid" onclick={review}>
					{zh ? '核对导入' : 'Review import'}<ArrowRight size={16} />
				</button>
				<button class="action frame" onclick={clearCode}>{zh ? '放弃授权' : 'Discard authorization'}</button>
			</div>
		{:else}
			<p class="hint">
				{zh
					? '将跳转到 ' + title + ' 进行授权。返回本站后还需确认才会导入。'
					: 'Continue to ' + title + ' to authorize access. Confirm the import after returning.'}
			</p>
			<div>
				<button class="action solid" disabled={!!controller} onclick={login}>
					{zh ? '前往授权' : 'Authorize'}
					<ExternalLink size={16} />
				</button>
			</div>
		{/if}
	{:else if source === 'planka'}
		<form
			class="integration-form"
			autocomplete="off"
			oninput={() => changed(true)}
			onsubmit={(e) => {
				e.preventDefault()
				review()
			}}
		>
			<h2>{zh ? '从 Planka 导入' : 'Import from Planka'}</h2>
			<p class="hint">
				{zh
					? '仅使用可信实例。确认导入时，本站服务器会使用凭据向指定服务读取数据。'
					: 'Use a trusted instance. After confirmation this server uses your credentials to fetch data from that instance.'}
			</p>
			<div class="pair">
				<label class="field">
					{zh ? 'Planka 实例地址' : 'Planka URL'}<input
						type="url"
						required
						bind:value={url}
						placeholder="https://planka.example.com"
					/>
				</label>
				<label class="field">
					{zh ? '身份验证' : 'Authentication'}
					<select
						bind:value={method}
						onchange={() => {
							token = password = ''
						}}
					>
						<option value="token">{zh ? '访问令牌' : 'Access token'}</option>
						<option value="password">{zh ? '用户名和密码' : 'Username and password'}</option>
					</select>
				</label>
			</div>
			{#if url && !validUrl}<p class="issue">
					{zh
						? '使用 HTTPS 地址，无需添加账户信息、查询参数或锚点。'
						: 'Enter an HTTPS URL without credentials, query or fragment.'}
				</p>{/if}
			{#if method === 'token'}
				<label class="field">
					{zh ? '访问令牌' : 'Access token'}<input
						type="password"
						autocomplete="off"
						bind:value={token}
						required
					/>
				</label>
			{:else}
				<div class="pair">
					<label class="field">
						{zh ? '用户名或邮箱' : 'Username or email'}<input bind:value={username} required />
					</label>
					<label class="field">
						{localize('user.auth.password', zh ? '密码' : 'Password')}<input
							type="password"
							bind:value={password}
							autocomplete="off"
							required
						/>
					</label>
				</div>
			{/if}
			<div>
				<button class="action solid" disabled={!plankaReady}>
					{zh ? '核对导入' : 'Review import'}<ArrowRight size={16} />
				</button>
			</div>
		</form>
	{/if}
	{#if problem}<p class="issue" role="alert">{problem}</p>{/if}
</section>
