<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query'
	import { info } from '@sdk/sdk.gen'
	import { ArrowUpRight, ArrowLeft, Server, PanelsTopLeft } from '@lucide/svelte'
	import { version, license } from '../../package.json'
	import type { Navigation } from '../core/navigation.svelte'
	import type { Session } from '../core/session'
	import type { Lang } from '../board/types'
	import scene from '../art/scene-01.webp'
	let { session, lang, nav }: { session: Session; lang: Lang; nav: Navigation } = $props()
	let zh = $derived(lang === 'zh-CN')
	const api = createQuery(() => ({
		queryKey: ['settings', 'capabilities'],
		staleTime: 60000,
		enabled: !session.guest,
		queryFn: async ({ signal }) => (await info({ client: session.client, signal })).data,
	}))
	const repo = 'https://github.com/KanameMadoka520/Astering'
	const credits = [
		['YHMX', 'YHMX'],
		['MIT · YHMX', 'YHMX-MIT'],
		['CC BY-NC 4.0', 'CC-BY-NC-4.0'],
		['Three.js', 'three-LICENSE'],
		['Anybody', 'anybody-LICENSE'],
		['Martian Mono', 'martian-mono-LICENSE'],
	] as const
</script>

<div class="about">
	<section>
		<header>
			<button class="action" onclick={() => nav.go('/')}>
				<ArrowLeft size={17} />{zh ? '工作台' : 'Workspace'}
			</button>
			<span>AST / ORBIT</span>
			<a href={repo} target="_blank" rel="noopener noreferrer" class="action">
				<!-- Mark from the .81 TcyBrand component. --><svg
					viewBox="0 0 24 24"
					width="18"
					height="18"
					aria-hidden="true"
					fill="currentColor"
				>
					<path
						d="M12 .5a12 12 0 0 0-3.79 23.39c.6.11.82-.26.82-.58v-2.23c-3.34.73-4.04-1.42-4.04-1.42-.55-1.39-1.33-1.76-1.33-1.76-1.09-.75.08-.73.08-.73 1.2.08 1.84 1.23 1.84 1.23 1.07 1.83 2.81 1.3 3.49.99.11-.78.42-1.3.76-1.6-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.12-.3-.54-1.52.12-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.24 2.88.12 3.18.77.84 1.24 1.91 1.24 3.22 0 4.61-2.81 5.62-5.49 5.92.43.37.82 1.1.82 2.22v3.31c0 .32.22.7.83.58A12 12 0 0 0 12 .5Z"
					/>
				</svg>GitHub<ArrowUpRight size={14} />
			</a>
		</header>
		<div class="sky">
			<img src={scene} alt="" decoding="async" />
			<svg class="sky-map" viewBox="0 0 640 325" fill="none" aria-hidden="true">
				<g transform="translate(360 150) rotate(-17)">
					<path d="M-400 0H420M0 -200V230" stroke="#fff" stroke-dasharray="1 5" />
					<ellipse rx="293" ry="81" stroke="#fff" stroke-width=".8" />
					<ellipse rx="325" ry="100" stroke="#fff" stroke-dasharray="4 3" stroke-width=".7" />
					<g stroke="#fff" stroke-width=".7">
						{#each [12, 25, 90, 116] as r}<circle {r} />{/each}
						{#each Array(36) as _, i}<path
								d={i % 3 ? 'M110 0H116' : 'M100 0H121'}
								transform={'rotate(' + 10 * i + ')'}
							/>{/each}
					</g>
					<circle cx="-293" r="5" fill="#ffef00" />
					<path d="M-293 -14V14M-307 0H-279" stroke="#ffef00" />
					<path
						transform="translate(198 -60) rotate(17)"
						d="M0 -39L7 -7 33 0 7 7 0 39 -7 7 -33 0 -7 -7Z"
						fill="#ffef00"
					/>
				</g>
			</svg>
			<div class="brand">
				<span class="plaque">AST / 03</span>
				<h1>Astering</h1>
				<strong>{zh ? 'Aster的AI集成工业系统' : 'Aster’s AI-integrated industrial system'}</strong>
			</div>
		</div>
		<div class="print">
			<div>
				<h2>
					{zh
						? '记录行动，让一路走来的点滴渐成星群。'
						: 'Record your steps. Watch them form a constellation.'}
				</h2>
				<p>
					{zh
						? '用语音告诉阿罗娜下一步的安排，在项目和日历里跟进，在笔记和星图里留住发现。'
						: 'Talk through your next steps with Arona. Track them in projects and the calendar, and keep your insights in Notes and Compass.'}
				</p>
			</div>
			<dl>
				<dt><PanelsTopLeft size={16} /> {zh ? '网页版本' : 'Web version'}</dt>
				<dd>{version}</dd>
				<dt><Server size={16} /> {zh ? '服务端版本' : 'Server version'}</dt>
				<dd>
					{#if api.isError}<button class="action" onclick={() => api.refetch()}>
							{zh ? '重试' : 'Retry'}
						</button>
					{:else if api.isPending}…{:else}{api.data?.version || (zh ? '未提供' : 'Not reported')}{/if}
				</dd>
			</dl>
		</div>
		<footer>
			<a href={repo + '/blob/main/LICENSE'} target="_blank" rel="noopener noreferrer">{license}</a>
			<a href="https://github.com/go-vikunja/vikunja" target="_blank" rel="noopener noreferrer">
				{zh ? '感谢参考项目 Vikunja' : 'Thanks to Vikunja for inspiration'}
			</a>
			<span>{zh ? '美术与组件署名' : 'Artwork and components'}</span>
			{#each credits as item}
				<a href={'/credits/' + item[1] + '.txt'} target="_blank" rel="noopener noreferrer">{item[0]}</a>
			{/each}
		</footer>
	</section>
</div>

<style>
	.about {
		flex: 1;
		overflow: auto;
		min-width: 0;
		padding: clamp(8px, 2.4vw, 36px);
		background-image: radial-gradient(var(--line) 0.6px, transparent 0.6px);
		background-size: 9px 9px;
	}
	section {
		max-width: 1180px;
		margin: auto;
		background: var(--surface);
		border: 1px solid var(--ink);
		box-shadow: 4px 4px var(--ink);
	}
	header,
	footer {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font: 520 0.72rem/1.35 var(--mono);
		gap: 8px;
		padding: 8px 14px;
		flex-wrap: wrap;
	}
	header {
		border-bottom: 1px solid var(--ink);
	}
	header span {
		margin-inline: auto;
	}
	.sky {
		position: relative;
		display: grid;
		align-items: end;
		isolation: isolate;
		overflow: hidden;
		min-height: clamp(240px, 44vh, 600px);
		background: #212225;
		color: white;
	}
	img,
	.sky:after,
	.sky:before,
	.sky-map {
		position: absolute;
		inset: 0;
		pointer-events: none;
	}
	img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		object-position: 70% 54%;
		filter: grayscale(0.72);
		z-index: -3;
	}
	.sky:before {
		content: '';
		background:
			linear-gradient(20deg, #0b141fef, transparent 58%),
			linear-gradient(to right, #07112060, transparent 80%);
		z-index: -2;
	}
	.sky:after {
		content: '';
		background: radial-gradient(#13141985 0.6px, transparent 0.8px);
		background-size: 3px 3px;
		mask-image: linear-gradient(110deg, black, transparent);
		z-index: -1;
	}
	.sky-map {
		inset-inline-start: auto;
		height: 100%;
		width: min(82%, 940px);
	}
	.brand {
		margin: clamp(14px, 3vw, 46px);
		position: relative;
		isolation: isolate;
	}
	h1 {
		margin: 0.3em 0 0.11em;
		font: 850 clamp(2.6rem, 8vw, 7.2rem)/1 var(--display);
		letter-spacing: -0.064em;
	}
	strong {
		font-size: clamp(0.8rem, 1.12vw, 1.1rem);
		letter-spacing: 0.04em;
	}
	.plaque {
		display: inline-flex;
		align-items: center;
		gap: 12px;
		background: var(--accent);
		color: var(--hot);
		font: 700 0.72rem/1.45 var(--mono);
		padding: 4px 7px;
	}
	.plaque:after {
		content: '';
		width: 30px;
		height: 12px;
		background: repeating-linear-gradient(120deg, var(--hot) 0 2px, transparent 2px 4px);
	}
	.print {
		display: flex;
		align-items: center;
		gap: 24px;
		padding: clamp(14px, 2.7vw, 34px);
		border-block: 1px solid var(--ink);
	}
	.print > div {
		flex: 1;
	}
	h2 {
		font: 700 clamp(1.05rem, 2vw, 1.65rem)/1.44 var(--display);
		margin: 0;
		text-wrap: balance;
	}
	p {
		font-size: 0.875rem;
		line-height: 1.75;
		color: var(--muted);
		max-width: 67ch;
		margin: 0.7em 0 0;
	}
	dl {
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 14px 28px;
		border-inline-start: 1px solid var(--line);
		padding-inline-start: clamp(14px, 2vw, 26px);
		font-size: 0.85rem;
		max-width: 45%;
		margin: 0;
	}
	dt {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	dd {
		font: 500 0.78rem/1.4 var(--mono);
		text-align: end;
		overflow-wrap: anywhere;
		min-width: 0;
		margin: 0;
	}
	footer {
		justify-content: flex-start;
		font-size: 0.67rem;
		padding-block: 4px;
	}
	footer a {
		min-height: 38px;
		display: inline-flex;
		align-items: center;
		overflow-wrap: anywhere;
		padding-inline: 5px;
	}
	footer span {
		color: var(--muted);
		font-family: var(--font);
		font-size: 0.78rem;
		margin-left: auto;
	}
	@media (max-width: 820px) {
		.print {
			flex-direction: column;
			align-items: stretch;
			gap: 16px;
		}
		dl {
			max-width: none;
			padding-inline-start: 0;
			padding-top: 14px;
			border: 0;
			border-top: 1px solid var(--line);
		}
		footer {
			gap: 0 10px;
		}
		.sky-map {
			width: 100%;
			height: 82%;
			top: -12%;
		}
	}
	@media (max-width: 460px) {
		header {
			padding: 5px;
		}
		header span {
			display: none;
		}
		footer span {
			flex-basis: 100%;
		}
		footer a {
			min-height: 44px;
		}
	}
</style>
