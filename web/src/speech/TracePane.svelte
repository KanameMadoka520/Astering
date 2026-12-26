<script lang="ts">
	import { Activity, Clipboard, Trash2 } from '@lucide/svelte'
	import { untrack } from 'svelte'
	import type { Session } from '../core/session'
	import { activityLog, feedback } from './diagnostics'
	import type { VoiceTrace } from './trace'
	let { session, zh }: { session: Session; zh: boolean } = $props()
	const { rows, clear } = untrack(() => activityLog(session))
	let open = $state(false)
	let copied = $state<boolean>()
	let lang = $derived(zh ? 0 : 1)
	const metrics = {
		firstMs: ['首个字幕', 'First caption'],
		pauseMs: ['停顿', 'Pause'],
		asrMs: ['转写收尾', 'ASR finish'],
		intentMs: ['理解', 'Intent'],
		resolveMs: ['查找', 'Lookup'],
		routeMs: ['跳转', 'Navigation'],
	} as const
	const stages = Object.keys(metrics) as (keyof typeof metrics)[]
	const labels = {
		typed: ['键入', 'Typed'],
		balanced: ['均衡', 'Balanced'],
		clear: ['清晰', 'Clear'],
		personal: ['个人连接', 'Connection'],
		single: ['说完识别', 'Auto'],
		manual: ['手动停止', 'Manual'],
		continuous: ['连续', 'Continuous'],
		direct: ['直接匹配', 'Match'],
		shortcut: ['别名', 'Shortcut'],
		assistant: ['阿罗娜', 'Arona'],
		local: ['本站', 'Site'],
		selection: ['选项', 'Choice'],
		done: ['已完成', 'Done'],
		choose: ['等待选择', 'Choose'],
		miss: ['未匹配', 'No match'],
		unsafe: ['已拦截', 'Blocked'],
		incomplete: ['等待下句', 'Incomplete'],
		ambiguous: ['需澄清', 'Unclear'],
		expired: ['已过期', 'Expired'],
		profile: ['模板已变更', 'Profile changed'],
		network: ['连接异常', 'Connection issue'],
		microphone: ['麦克风异常', 'Microphone issue'],
		recognition: ['识别失败', 'ASR failed'],
		silent: ['没有听到语音', 'No speech'],
		cancelled: ['已取消', 'Cancelled'],
		review: ['等待确认', 'Review'],
		forbidden: ['无权访问', 'Access denied'],
		busy: ['正在使用', 'Busy'],
		context: ['上下文不足', 'Missing context'],
		ungrounded: ['依据不足', 'Not grounded'],
		uncertain: ['理解不确定', 'Uncertain'],
		invalid: ['无法解析', 'Invalid response'],
		scope: ['不在支持范围', 'Out of scope'],
	} satisfies Record<NonNullable<VoiceTrace['source' | 'mode' | 'path' | 'outcome' | 'reason']>, string[]>
	async function copy() {
		const current = $rows
		try {
			await navigator.clipboard.writeText(feedback(current))
			if ($rows === current) copied = true
		} catch {
			if ($rows === current) copied = false
		}
	}
</script>

<section>
	<button class="trace-toggle" data-voice-diagnostics aria-expanded={open} onclick={() => (open = !open)}>
		<Activity size={16} />{zh ? '指令诊断' : 'Command diagnostics'}<span>{$rows.length} / 12</span>
	</button>
	{#if open}
		<small>
			{zh
				? '仅在本次登录的当前标签页保留最近 12 条耗时和状态。无录音、原话、名称、地址或用户信息。'
				: 'Last 12 results and timings in this tab and login only. No audio, words, names, URLs or user data.'}
		</small>
		{#if $rows.length}
			<div class="commands">
				<button class="action" data-copy-trace onclick={copy}>
					<Clipboard size={14} />{zh ? '复制报告' : 'Copy report'}
				</button>
				<button
					class="action"
					data-clear-trace
					onclick={() => {
						clear()
						copied = undefined
					}}
				>
					<Trash2 size={14} />{zh ? '清空' : 'Clear'}
				</button>
			</div>
			{#if copied !== undefined}<small role="status">
					{copied
						? zh
							? '已复制诊断报告。'
							: 'Report copied.'
						: zh
							? '剪贴板不可用。'
							: 'Clipboard unavailable.'}
				</small>{/if}
			<div class="attempts">
				{#each $rows as item}
					<div class="trace-row">
						<div class="line">
							<strong>
								{labels[item.outcome][lang]}{item.choices ? ' × ' + item.choices : ''}
							</strong>{#if item.responseMs !== undefined}<b>{item.responseMs} ms</b>{/if}
						</div>
						<small>
							{labels[item.source][lang]}{item.source === 'typed' ? '' : ' · ' + labels[item.mode][lang]} / {labels[
								item.path
							][lang]}{item.preview ? (zh ? ' · 建议' : ' · Suggestion') : ''}{item.reason
								? ' · ' + labels[item.reason][lang]
								: ''}
						</small>
						<div class="metrics">
							{#each stages as stage}
								{#if item[stage] !== undefined}<span>
										{metrics[stage][lang]} <b>{item[stage]} ms</b>
									</span>{/if}
							{/each}
						</div>
					</div>
				{/each}
			</div>
			<small>
				{zh
					? '响应耗时从说完或提交指令开始，跳转仅计页面切换请求，不含后续数据加载。'
					: 'Response starts at end of speech or submit. Navigation excludes subsequent page loads.'}
			</small>
		{/if}
	{/if}
</section>

<style>
	section {
		border-top: 1px solid var(--line);
		display: grid;
		gap: 6px;
		grid-template-columns: minmax(0, 1fr);
	}
	.trace-toggle,
	.commands,
	.line,
	.metrics {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.trace-toggle {
		padding: 0 6px;
		min-height: 44px;
		background: transparent;
		color: inherit;
		cursor: pointer;
		border: 0;
		text-align: start;
		font-weight: 650;
	}
	.trace-toggle span,
	.line b {
		margin-inline-start: auto;
	}
	.trace-toggle span,
	b {
		font: 600 0.75rem var(--mono);
		white-space: nowrap;
	}
	.trace-toggle[aria-expanded='true'] {
		background: var(--paper);
	}
	.attempts {
		max-height: min(36dvh, 286px);
		overflow: auto;
		overscroll-behavior: contain;
	}
	.trace-row {
		padding: 8px 4px;
		border-top: 1px solid var(--line);
	}
	.metrics {
		flex-wrap: wrap;
		font-size: 0.74rem;
		gap: 3px 12px;
	}
	.metrics span {
		white-space: nowrap;
	}
	.commands {
		flex-wrap: wrap;
	}
	.commands button {
		min-height: 40px;
	}
</style>
