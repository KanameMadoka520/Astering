<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { onMount } from 'svelte'
	import { Camera, ImageUp, Upload, X } from '@lucide/svelte'
	import type { Context } from './model'
	import { avatar, changeAvatar, uploadAvatar, message } from './service'
	import { cameraAccept, cameraHelp, photoLimitText } from '../core/cameraPhoto'
	import { cameraPreview, photoFailure } from '../core/photoPreview'
	import { keepAnimatedOriginal } from '../core/animatedImage'
	import { picture, square } from './crop'
	import { size } from '../drive/model'
	let { nav, session, lang }: Pick<Context, 'nav' | 'session' | 'lang'> = $props()
	let zh = $derived(lang === 'zh-CN')
	const choices = ['default', 'initials', 'marble', 'upload', 'gravatar']
	let names = $derived([
		localize('misc.default', zh ? '默认' : 'Default'),
		localize('user.settings.avatar.initials', zh ? '首字' : 'Initials'),
		localize('user.settings.avatar.marble', zh ? '抽象图案' : 'Marble'),
		localize('user.settings.avatar.upload', zh ? '上传图片' : 'Upload'),
		localize('user.settings.avatar.gravatar', 'Gravatar'),
	])
	let now = $state.raw<Awaited<ReturnType<typeof avatar>>>(),
		pick = $state('')
	let selected = $state.raw<File>(),
		local = $state(''),
		img = $state<HTMLImageElement>()
	let width = $state(0),
		height = $state(0),
		x = $state(50),
		y = $state(50),
		zoom = $state(1),
		crop = $state(false),
		webp = $state(false)
	let animated = $state<boolean>()
	let area = $derived(
		width && height && crop && animated === false ? square(width, height, x, y, zoom) : undefined,
	)
	let busy = $state(false),
		done = $state(false),
		issue = $state(''),
		inFlight = $state(false),
		loaded = $state(0),
		rate = $state(0),
		total = $state<number>()
	let valid = $derived(
		!busy && now && pick && pick !== 'upload'
			? pick !== now?.provider
			: !busy && !!now && !!selected && !!width && !!height && animated !== undefined,
	)
	let modified = $derived(!!now && (pick !== now.provider || !!selected))
	let fileAction = $derived(selected ? (zh ? '更换图片' : 'Replace image') : zh ? '选择图片' : 'Choose image')
	const life = new AbortController()
	let upload = $state.raw<AbortController>()
	onMount(() => {
		const off = nav.guard(
			(physical) =>
				!busy &&
				(!modified || (!physical && window.confirm(zh ? '放弃尚未保存的头像？' : 'Discard avatar changes?'))),
		)
		void refresh()
		return () => {
			off()
			life.abort()
			upload?.abort()
			clear()
			if (now) URL.revokeObjectURL(now.url)
		}
	})
	function clear() {
		if (local) URL.revokeObjectURL(local)
		selected = undefined
		animated = undefined
		local = ''
		width = height = 0
		zoom = 1
		x = y = 50
	}
	async function refresh() {
		busy = true
		issue = ''
		try {
			const next = await avatar(session, life.signal)
			if (life.signal.aborted) {
				URL.revokeObjectURL(next.url)
				return
			}
			if (now) URL.revokeObjectURL(now.url)
			now = next
			pick = next.provider
		} catch (e) {
			if (!life.signal.aborted) issue = message(e, zh)
		} finally {
			busy = false
		}
	}
	async function choose(node: HTMLInputElement) {
		const next = node.files?.[0]
		node.value = ''
		if (!next || busy) return
		busy = true
		issue = ''
		done = false
		try {
			const image = await cameraPreview(session, next, life.signal, 2048)
			if (!/^image\/(?:a?png|webp|jpeg|gif|bmp)$/i.test(image.type)) throw new TypeError()
			const original = await keepAnimatedOriginal(image)
			if (life.signal.aborted || session.signal.aborted) return
			clear()
			selected = image
			local = URL.createObjectURL(image)
			animated = original
		} catch (error) {
			if (!life.signal.aborted && !session.signal.aborted) issue = photoFailure(error, zh)
		} finally {
			busy = false
		}
	}
	async function save() {
		if (!valid) return
		busy = true
		done = false
		issue = ''
		try {
			if (pick === 'upload' && selected && img) {
				const ctrl = new AbortController()
				upload = ctrl
				const original = selected
				const converted = await picture(original, img, area, webp && animated === false, ctrl.signal)
				const start = performance.now()
				inFlight = true
				loaded = rate = 0
				total = undefined
				await uploadAvatar(session, ctrl.signal, converted, webp && converted !== original, (n, t) => {
					loaded = n
					total = t
					rate = (n * 1000) / Math.max(1, performance.now() - start)
				})
			} else await changeAvatar(session, life.signal, pick)
			if (life.signal.aborted) return
			clear()
			done = true
			await refresh()
		} catch (e) {
			if (!life.signal.aborted)
				issue = upload?.signal.aborted
					? zh
						? '已取消传输。重新提交前请先核对当前头像。'
						: 'Transfer stopped. Check your avatar before retrying.'
					: message(e, zh)
		} finally {
			busy = false
			inFlight = false
			upload = undefined
		}
	}
</script>

<section>
	<div class="row">
		<h3><Camera size={19} />{localize('user.settings.avatar.title', zh ? '个人头像' : 'Avatar')}</h3>
		<button class="action" disabled={busy} onclick={refresh}>{zh ? '核对当前头像' : 'Refresh avatar'}</button>
	</div>
	{#if now}
		<div class="current">
			<img src={now.url} alt={zh ? '当前头像' : 'Current avatar'} width="78" height="78" />
			<div>
				<strong>{session.user.name || session.user.username}</strong>
				<p>@{session.user.username}</p>
			</div>
		</div>
		{#if now.provider === 'openid' || now.provider === 'ldap'}
			<p>{zh ? '头像由外部登录服务管理。' : 'Your identity provider manages this avatar.'}</p>
		{:else}
			<fieldset disabled={busy}>
				<label>
					{localize('user.settings.avatar.provider', zh ? '头像来源' : 'Source')}
					<select
						value={pick}
						onchange={(e) => {
							pick = e.currentTarget.value
							clear()
							done = false
							issue = ''
						}}
					>
						{#each choices as id, i}<option value={id}>{names[i]}</option>{/each}
					</select>
				</label>
				{#if pick === 'upload'}
					<label class="picker action">
						<ImageUp size={16} />
						{fileAction}
						<input
							type="file"
							aria-label={fileAction}
							aria-describedby={selected ? 'avatar-selected-file' : undefined}
							accept={'image/png,image/apng,image/webp,image/jpeg,image/gif,image/bmp,' + cameraAccept}
							onchange={(e) => choose(e.currentTarget)}
						/>
					</label>
					<p class="hint">{photoLimitText(zh)} {cameraHelp(zh)}</p>
					{#if selected}
						<div class="selection">
							<strong id="avatar-selected-file">{selected.name} · {size(selected.size)}</strong><button
								class="icon-key"
								onclick={clear}
								aria-label={localize('misc.cancel', zh ? '取消选择' : 'Clear selection')}
							>
								<X size={15} />
							</button>
						</div>
						<div class="preview">
							{#key local}
								<img
									bind:this={img}
									src={local}
									alt={zh ? '新头像预览' : 'New avatar preview'}
									onload={(e) => {
										if (e.currentTarget instanceof HTMLImageElement) {
											width = e.currentTarget.naturalWidth
											height = e.currentTarget.naturalHeight
										}
									}}
									onerror={() => {
										issue = zh ? '无法解码图片，请更换文件。' : 'Choose a decodable image.'
										clear()
									}}
									style:object-fit={animated ? 'cover' : undefined}
									style:width={area ? (100 * width) / area.side + '%' : '100%'}
									style:height={area ? (100 * height) / area.side + '%' : '100%'}
									style:left={area ? (-100 * area.left) / area.side + '%' : '0'}
									style:top={area ? (-100 * area.top) / area.side + '%' : '0'}
								/>
							{/key}
						</div>
						{#if animated}
							<p>
								{localize(
									'imageUpload.avatarAnimatedOriginal',
									zh
										? '上传动图原件，显示头像时按原图居中裁切。'
										: 'The original animation is uploaded. The avatar uses a centered crop when displayed.',
								)}
							</p>
						{:else if animated === false}
							<label class="check">
								<input type="checkbox" bind:checked={crop} />{zh ? '裁剪为方形' : 'Crop to square'}
							</label>
							{#if crop}
								<label>
									{zh ? '缩放' : 'Zoom'}<input type="range" min="1" max="4" step=".05" bind:value={zoom} />
								</label>
								<div class="grid">
									<label>
										{zh ? '水平位置' : 'Horizontal'}<input
											type="range"
											min="0"
											max="100"
											step="1"
											bind:value={x}
										/>
									</label>
									<label>
										{zh ? '垂直位置' : 'Vertical'}<input
											type="range"
											min="0"
											max="100"
											step="1"
											bind:value={y}
										/>
									</label>
								</div>
							{/if}
							<label class="check">
								<input type="checkbox" bind:checked={webp} />{zh ? '压缩为 WebP' : 'Compress as WebP'}
							</label>
							<p>
								{crop || webp
									? zh
										? '上传处理后的静态图片，最长边 1024 像素。'
										: 'Uploads a still picture up to 1024 px on the longest side.'
									: zh
										? '上传原图可能保留 EXIF 和拍摄位置等元数据。'
										: 'The original may contain EXIF data such as location.'}
							</p>
						{/if}
					{/if}
				{:else if pick === 'gravatar'}
					<p>
						{#if now.gravatar === 'off'}
							{zh
								? '管理员未启用 Gravatar。保存后暂时显示默认头像，服务开启后自动使用。'
								: 'Gravatar is disabled. Your choice takes effect when the site administrator enables it.'}
						{:else}
							{zh
								? '查看头像时，本站会向头像服务发送你的邮箱哈希值。服务不可用时显示默认头像。'
								: 'When your avatar is viewed, this site sends a hash of your email address to the avatar service. If unavailable, the default avatar is shown.'}
						{/if}
					</p>
				{/if}
				<button class="action solid" onclick={save} disabled={!valid}>
					<Upload size={16} />{localize('misc.save', zh ? '保存头像' : 'Save avatar')}
				</button>
			</fieldset>
		{/if}
	{/if}
	{#if inFlight}
		<progress max={total ?? 1} value={total ? loaded : undefined}></progress>
		<p>{total ? Math.round((100 * loaded) / total) + '% · ' : ''}{size(loaded)} · {size(rate)}/s</p>
		<button class="action" onclick={() => upload?.abort()}>
			{localize('misc.cancel', zh ? '取消上传' : 'Cancel upload')}
		</button>
	{:else if busy}<p role="status">{zh ? '正在处理…' : 'Processing…'}</p>{/if}
	{#if issue}<p role="alert" class="issue">{issue}</p>
	{:else if done}<p role="status">
			{localize('user.settings.avatar.setSuccess', zh ? '头像已更新。' : 'Avatar updated.')}
		</p>{/if}
</section>

<style>
	fieldset {
		max-width: 34rem;
	}
	.current {
		display: flex;
		align-items: center;
		gap: 14px;
	}
	.current img {
		border-radius: 50%;
		object-fit: cover;
	}
	.current p {
		margin-block: 2px;
	}
	.picker.action {
		position: relative;
		display: inline-flex;
		align-items: center;
		width: fit-content;
	}
	.picker:focus-within {
		outline: 2px solid var(--blue);
		outline-offset: 2px;
	}
	fieldset:disabled .picker {
		opacity: 0.55;
	}
	.picker input {
		position: absolute;
		inset: 0;
		width: 100%;
		opacity: 0;
		cursor: pointer;
	}
	.picker input:disabled {
		cursor: default;
	}
	.selection {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		gap: 8px;
		overflow-wrap: anywhere;
	}
	.preview {
		position: relative;
		overflow: hidden;
		aspect-ratio: 1;
		width: min(220px, 100%);
		background: var(--paper);
		border: 1px solid var(--ink);
		margin: 10px auto;
	}
	.preview img {
		position: absolute;
		object-fit: contain;
		max-width: none;
	}
	progress {
		display: block;
		width: 100%;
		margin-top: 12px;
		accent-color: var(--blue);
	}
</style>
