<script lang="ts">
	import { localize } from '../i18n/messages.svelte'
	import { Activity, RefreshCw, X, Server, Box } from '@lucide/svelte'
	import { onMount } from 'svelte'
	import type { Monitor } from './monitor.svelte'
	import type { Lang } from '../board/types'
	import { duration, meters, percent, bytes, measured } from './metric'
	let { meter, lang, timezone }: { meter: Monitor; lang: Lang; timezone?: string } = $props()
	let dialog: HTMLDialogElement
	let zh = $derived(lang === 'zh-CN')
	let data = $derived(meter.server.data)
	let app = $derived(data?.application)
	let drive = $derived(app?.storage)
	let title = $derived(zh ? '服务器负载' : 'Server load')
	let host = $derived(meters(data, lang))
	let sample = $derived((value: string | null | undefined) => measured(value, lang, timezone))
	onMount(() => {
		dialog.showModal()
		return () => dialog.close()
	})
</script>

<dialog bind:this={dialog} onclose={meter.close} aria-label={title}>
	<header>
		<Activity size={22} />
		<h2>{title}</h2>
		<button
			class="icon-key"
			disabled={meter.server.isFetching}
			aria-label={zh ? '刷新' : 'Refresh'}
			onclick={() => meter.server.refetch()}
		>
			<RefreshCw size={17} />
		</button>
		<button class="icon-key" aria-label={localize('misc.close', zh ? '关闭' : 'Close')} onclick={() => dialog.close()}>
			<X size={20} />
		</button>
	</header>
	<div class="body">
		{#if meter.server.isError}
			<p role="alert">
				{zh
					? '未能读取最新负载。若有显示，均为上次读数。'
					: 'Could not refresh. Any values shown are from the last successful sample.'}
			</p>
		{:else if !data}
			<p role="status">{zh ? '正在读取服务器指标…' : 'Reading server metrics…'}</p>
		{/if}
		{#if data}
			<div class="sampled">
				<strong class={{ bad: data.healthy === false }}>
					Astering · {data.healthy === true
						? zh
							? '服务正常'
							: 'Healthy'
						: data.healthy === false
							? zh
								? '服务异常'
								: 'Degraded'
							: '—'}
				</strong>
				<span>{sample(data.sampled)} · {zh ? '每 5 秒' : '5 s'}</span>
			</div>
			<h3><Server size={17} />{zh ? '主机' : 'Server'}</h3>
			<div class="metrics">
				{#each host as item}
					<div>
						<span>{item.name}</span>
						<strong>{percent(item.value)}</strong>
						<div class="track"><i style:width={Math.min(item.value ?? 0, 100) + '%'}></i></div>
						<small>{item.hint}</small>
					</div>
				{/each}
			</div>
			{#if !data.host_metrics_available}
				<p>
					{zh
						? '未接入主机采样。CPU 和内存不使用容器读数替代。'
						: 'Host sampling is unavailable. CPU and RAM require host metrics.'}
				</p>
			{/if}
			<dl>
				<dt>{zh ? '运行时长' : 'Uptime'}</dt>
				<dd>{duration(data.host_uptime_seconds, lang)}</dd>
				<dt>{zh ? '平均负载 · 1 / 5 / 15 分钟' : 'Load · 1 / 5 / 15 min'}</dt>
				<dd>{data.load_average?.map((n) => n.toFixed(2)).join(' / ') || '—'}</dd>
				<dt>{zh ? 'I/O 等待 / 虚拟机等待' : 'I/O wait / CPU steal'}</dt>
				<dd>{percent(data.cpu_io_wait_percent)} / {percent(data.cpu_steal_percent)}</dd>
				<dt>{zh ? '可用内存' : 'Available RAM'}</dt>
				<dd>{bytes(data.memory_available)}</dd>
			</dl>
			<h3><Box size={17} />Astering <small>{data.version || '—'}</small></h3>
			<dl>
				<dt>{zh ? '已运行' : 'Uptime'}</dt>
				<dd>{duration(data.uptime_seconds, lang)}</dd>
				<dt>{zh ? '启动于' : 'Started'}</dt>
				<dd>{sample(data.started)}</dd>
				<dt>CPU</dt>
				<dd>
					{percent(app?.cpu_percent)}
					{#if app?.cpu_cores != null}
						· {app.cpu_cores} {zh ? '核额度' : 'cores available'}{/if}
				</dd>
				<dt>GPU</dt>
				<dd>
					{app?.gpu_percent != null
						? percent(app.gpu_percent)
						: app?.gpu_status === 'not_assigned'
							? zh
								? '未分配'
								: 'Not assigned'
							: zh
								? '无可靠读数'
								: 'Unavailable'}
				</dd>
				<dt>{zh ? '内存 / 限额' : 'RAM / limit'}</dt>
				<dd>{bytes(app?.memory_used)} / {bytes(app?.memory_limit)}</dd>
				<dt>{zh ? '文件 / 数据库' : 'Files / database'}</dt>
				<dd>{bytes(drive?.files_bytes)} / {bytes(drive?.database_bytes)}</dd>
				<dt>{zh ? '存储采样' : 'Storage sample'}</dt>
				<dd>{drive?.refreshing ? (zh ? '更新中…' : 'Updating…') : sample(drive?.sampled)}</dd>
			</dl>
			<details>
				<summary>{zh ? '这些指标表示什么？' : 'How to read these numbers'}</summary>
				<p>
					{zh
						? '服务健康状态来自依赖服务检查。主机 CPU 以所有核心为基准，扣除 I/O 等待。主机磁盘是上传文件所在分区，含其他应用。平均负载不是百分比。'
						: 'Health checks service dependencies. Host CPU spans all cores, excluding I/O wait. Host disk includes other apps on the data volume. Load averages are not percentages.'}
				</p>
				<p>
					{zh
						? 'Astering 的 CPU 每满用 1 核记 100%，可以超过 100%。内存包含容器的缓存。未分配 GPU 或无法可靠计量时不显示百分比，也不计远程模型的 GPU。存储单独采样，包含所有用户。'
						: 'Astering CPU counts 100% per fully used core. RAM includes cached pages. GPU percentages require a measured local device. Remote GPUs are excluded. Application storage is measured separately and covers all accounts.'}
				</p>
			</details>
		{/if}
	</div>
</dialog>

<style>
	dialog {
		padding: 0;
		background: var(--surface);
		color: var(--ink);
		border: 1px solid var(--ink);
		border-top-width: 5px;
		width: min(36rem, 96vw);
		max-width: 96vw;
		max-height: calc(100dvh - 2rem);
		overscroll-behavior: contain;
	}
	dialog::backdrop {
		background: rgb(10 20 24 / 0.44);
	}
	header,
	h3,
	.sampled {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	header {
		position: sticky;
		top: 0;
		padding: 4px 10px 4px 18px;
		background: var(--surface);
		border-bottom: 1px solid var(--line);
		z-index: 1;
	}
	h2 {
		margin: 0 auto 0 0;
		font-size: 1.04rem;
	}
	h3 {
		margin: 16px 0 10px;
		border-bottom: 1px solid var(--ink);
		font-size: 0.93rem;
		padding-bottom: 7px;
	}
	h3::after {
		content: '';
		margin-left: auto;
		background: repeating-linear-gradient(-60deg, var(--ink) 0px 2px, var(--accent) 2px 6px);
		width: 3rem;
		height: 0.5rem;
	}
	.body {
		padding: 12px clamp(14px, 4vw, 25px) 18px;
		overflow-wrap: anywhere;
	}
	.sampled {
		flex-wrap: wrap;
		justify-content: space-between;
		font-size: 0.81rem;
	}
	.sampled span,
	p,
	dt,
	small {
		color: var(--muted);
	}
	.metrics {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 6px;
	}
	.metrics > div {
		padding: 10px;
		background: var(--dim);
		display: flex;
		flex-direction: column;
		gap: 5px;
		align-items: start;
	}
	.metrics span {
		font-size: 0.79rem;
	}
	.metrics strong {
		font: 650 clamp(1.05rem, 3vw, 1.35rem) var(--mono);
		letter-spacing: -0.04em;
	}
	.track {
		height: 5px;
		width: 100%;
		background: var(--line);
	}
	i {
		display: block;
		height: 100%;
		background: var(--blue);
	}
	small {
		font-size: 0.74rem;
		line-height: 1.4;
	}
	dl {
		font-size: 0.84rem;
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		gap: 8px 10px;
		margin: 12px 0;
	}
	dt {
		max-width: 36vw;
	}
	dd {
		margin: 0;
		text-align: end;
		font-variant-numeric: tabular-nums;
	}
	p,
	summary {
		font-size: 0.83rem;
		line-height: 1.55;
	}
	[role='alert'],
	.bad {
		color: var(--error);
	}
	summary {
		cursor: pointer;
		min-height: 42px;
		padding: 10px 0;
	}
	details {
		border-top: 1px dashed var(--line);
	}
	@media (max-width: 470px) {
		.metrics {
			grid-template-columns: minmax(0, 1fr);
		}
		.metrics > div {
			display: grid;
			grid-template-columns: 3rem minmax(0, 1fr) 4rem;
			align-items: center;
			padding: 6px 10px;
		}
		.metrics strong {
			grid-column: 3;
			text-align: end;
		}
		.track {
			grid-area: 1/2;
		}
		small {
			grid-column: 2/-1;
		}
	}
</style>
