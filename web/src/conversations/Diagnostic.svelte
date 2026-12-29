<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { Activity, Check, X } from '@lucide/svelte'
	import { tcyAiTest } from '@sdk/sdk.gen'
	import type { Connection, AiTextResponseBody } from '@sdk/types.gen'
	import { onDestroy } from 'svelte'
	import type { Session } from '../core/session'
	import { AudioIssue, convertAudio } from '../speech/file'
	import { asBase64 } from '../speech/language/utterance'
	import { closeModal, diagnose, modal } from './model-settings'

	let {
		session,
		zh,
		connection,
		onclose,
	}: {
		session: Session
		zh: boolean
		connection: Connection
		onclose: () => void
	} = $props()
	const voice = $derived(connection.kind === 'transcription')
	const probe = $derived(['dashscope-asr', 'qwen-asr-realtime'].includes(connection.protocol ?? ''))
	const wav = $derived(
		probe ||
			['elevenlabs-realtime', 'openai-realtime', 'volcengine-asr', 'soniox-realtime'].includes(
				connection.protocol ?? '',
			),
	)
	let request: AbortController | undefined
	let busy = $state(false),
		error = $state('')
	let file = $state.raw<File>(),
		result = $state.raw<AiTextResponseBody>()
	const invalid = $derived(file && (file.size < 1 || file.size > 16 * 1024 * 1024))
	let preview = $state('')
	$effect(() => {
		const url = file && !invalid ? URL.createObjectURL(file) : ''
		preview = url
		return () => {
			if (url) URL.revokeObjectURL(url)
		}
	})
	onDestroy(() => request?.abort())
	function dismiss(event: Event) {
		event.preventDefault()
		closeModal(event, onclose)
	}

	async function run() {
		if (busy || invalid || (voice && !file && !probe)) return
		request = new AbortController()
		const signal = request.signal
		const owner = session
		error = ''
		busy = true
		result = undefined
		try {
			const selected = file
			const format = wav
				? 'wav'
				: selected?.name.match(
						/\.(aac|aif|aiff|amr|au|caf|flac|m4a|mp3|mp4|mpeg|mpga|oga|ogg|opus|wav|webm|3gp)$/i,
					)?.[1]
			const filename = selected ? (format ? `recording.${format.toLowerCase()}` : 'recording') : undefined
			const rate = connection.protocol === 'openai-realtime' ? 24000 : 16000
			const converted = selected && wav ? await convertAudio(selected, rate, 600, signal) : selected
			const audio = converted ? await asBase64(converted) : undefined
			owner.check()
			if (signal.aborted || owner !== session) return
			const { data } = await tcyAiTest({
				client: owner.client,
				signal,
				body: { connection_id: connection.id, audio, filename },
			})
			owner.check()
			if (!signal.aborted && owner === session) result = data
		} catch (e) {
			if (!signal.aborted && owner === session) {
				error =
					e instanceof AudioIssue
						? zh
							? '无法转换音频。请选择一段较短的 WAV 文件后重试。'
							: 'Could not convert the audio. Try a shorter WAV file.'
						: diagnose(e, zh)
			}
		} finally {
			if (!signal.aborted && owner === session) busy = false
		}
	}
</script>

<dialog {@attach modal} class="ar-ui-dialog ar-small" aria-labelledby="test-heading" oncancel={dismiss}>
	<header>
		<h2 id="test-heading"><Activity size={18} />{zh ? '测试连接' : 'Test connection'}</h2>
		<button class="icon-key" aria-label={localize('misc.close', zh ? '关闭' : 'Close')} onclick={dismiss}><X size={17} /></button>
	</header>
	<div class="ar-dialog-body">
		<div>
			<small>{connection.protocol} · {connection.model}</small>
			<h3>{connection.name}</h3>
		</div>
		{#if voice}
			<label>
				{zh ? '测试音频 · 最大 16 MiB' : 'Audio sample · max 16 MiB'}
				<input
					type="file"
					data-speech-file
					accept="audio/*"
					disabled={busy}
					onchange={(e) => {
						file = e.currentTarget.files?.[0]
						result = undefined
						error = ''
					}}
				/>
			</label>
			{#if preview}
				{#key preview}
					<audio
						aria-label={zh ? '预览测试音频' : 'Preview audio sample'}
						controls
						preload="metadata"
						src={preview}
					></audio>
				{/key}
			{/if}
			{#if invalid}<span class="issue" role="alert">
					{zh ? '请选择小于等于 16 MiB 的非空音频。' : 'Choose a non-empty audio file of up to 16 MiB.'}
				</span>{/if}
			{#if probe}<p>
					{zh
						? '不选音频时只验证会话握手，不测试识别效果。'
						: 'Leave the file empty to check the session handshake only.'}
				</p>{/if}
			{#if wav}<p>
					{zh
						? '测试前会将选中的音频转为服务商所需的单声道 PCM。'
						: 'The selected audio is converted to the provider’s required mono PCM format before testing.'}
				</p>{/if}
			<p>
				{zh
					? '音频会发给此服务商进行转写。请选用不含隐私的短录音。'
					: 'The provider will transcribe this audio. Choose a short, non-sensitive recording.'}
			</p>
		{:else}
			<p>
				{zh
					? '用合成数据测试对话和工具调用，不发送项目与会话记录，不执行真实工具。'
					: 'Checks chat and tool calls with synthetic data. No projects or history are sent. No real tools run.'}
			</p>
		{/if}
		<p>
			{zh
				? '测试会使用已保存的连接，服务商可能收取费用。'
				: 'Uses your saved connection. Provider charges may apply.'}
		</p>
		{#if error}<div class="issue" role="alert">{error}</div>{/if}
		{#if result}
			<div class="ar-result" role="status" data-check-result>
				<h3 class="ar-saved">
					<Check size={16} />
					{zh ? '收到响应' : 'Received response'} · {result.elapsed_ms ?? 0} ms
				</h3>
				{#if result.warning === 'tool_test_unverified'}
					<p class="ar-warning">
						{zh
							? '模型回复了文字，但未发起工具调用。工具能力尚未验证。'
							: 'Text reply received, but tool calling was not confirmed.'}
					</p>
				{:else if result.warning === 'speech_probe_only'}
					<p>{zh ? '会话握手成功。' : 'Session handshake successful.'}</p>
				{:else if !voice}
					<p>{zh ? '模拟工具调用和结果回传成功。' : 'Synthetic tool call and result accepted.'}</p>
				{/if}
				{#if result.first_text_ms}<small>{zh ? '首字' : 'First text'} {result.first_text_ms} ms</small>{/if}
				{#if result.audio_duration_ms}<small>
						{zh ? '音频时长' : 'Audio duration'} · {result.audio_duration_ms} ms
					</small>{/if}
				{#if result.text}<div class="ar-output">{result.text}</div>{/if}
				<small>{result.endpoint}</small>
			</div>
		{/if}
	</div>
	<footer>
		<button class="action" onclick={dismiss}>{localize('misc.close', zh ? '关闭' : 'Close')}</button>
		<button
			class="action primary"
			data-test-now
			onclick={run}
			disabled={busy || invalid || (voice && !probe && !file)}
		>
			{busy
				? zh
					? '测试中…'
					: 'Testing…'
				: probe && !file
					? zh
						? '验证握手'
						: 'Check handshake'
					: zh
						? '开始测试'
						: 'Run test'}
		</button>
	</footer>
</dialog>

<style>
	audio {
		display: block;
		width: 100%;
		min-width: 0;
	}
	.ar-result {
		display: grid;
		gap: 8px;
		border-top: 1px dashed var(--line);
		padding-block-start: 12px;
	}
	.ar-output {
		white-space: pre-wrap;
		max-height: 30dvh;
		overflow: auto;
		line-height: 1.55;
		padding: 10px;
		background: var(--paper);
	}
</style>
