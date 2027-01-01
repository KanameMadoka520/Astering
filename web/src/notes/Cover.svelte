<script lang="ts">
	import { noteScope } from './link'
	import { localize } from '../i18n/messages.svelte'
	import { AudioLines, ArrowUpRight, LockKeyhole, NotebookPen, BookOpen } from '@lucide/svelte'
	import type { AsterNote } from '@sdk/types.gen'
	import { target, dateTime, type Context } from './model'
	let {
		rows,
		lang,
		page,
		zone,
		nav,
		make,
		dictate,
	}: Pick<Context, 'lang' | 'nav'> & {
		rows: AsterNote[]
		page: number
		zone: string
		make: (trigger: HTMLButtonElement) => void
		dictate: (trigger: HTMLButtonElement) => void
	} = $props()
	let zh = $derived(lang === 'zh-CN')
	let last = $derived.by(() => {
		let winner: AsterNote | undefined
		let maximum = -Infinity
		for (const note of rows) {
			const stamp = Date.parse(note.updated ?? '')
			if (stamp > maximum) {
				maximum = stamp
				winner = note
			}
		}
		return winner
	})
	function go(e: MouseEvent & { currentTarget: HTMLAnchorElement }) {
		if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.shiftKey || e.metaKey || e.altKey) return
		e.preventDefault()
		nav.go(e.currentTarget.getAttribute('href')!)
	}
	const small = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } })
		.connection
	const economy = !!small?.saveData || small?.effectiveType?.endsWith('2g')
</script>

<section class={['cover', { economy }]} aria-label={zh ? '笔记首页' : 'Notebook home'}>
	<div class="press">
		<header>
			<span><i aria-hidden="true"></i> FIELD NOTES</span>
			<small>
				<LockKeyhole size={13} />{localize(
					'notes.writing.privateByDefault',
					zh ? '新笔记默认仅自己可见' : 'New notes are private by default',
				)}
			</small>
		</header>
		<div class="story">
			<div class="edition">
				<div class="stamp" aria-hidden="true">02 <span>/</span> LOG</div>
				<h2>{zh ? '记下此刻' : 'Capture'}<br /><em>{zh ? '的想法' : 'ideas'}</em></h2>
				<p>
					{localize(
						'notes.writing.welcome',
						zh
							? '写下灵感，或边说边记。打开笔记，点「共享」即可一起编辑，每个人都能用自己的语音转写。'
							: 'Write or dictate. Open a note and choose Share to co-edit with others. Each writer can use their own speech settings.',
					)}
				</p>
				<div class="actions">
					<button class="action solid" onclick={(event) => make(event.currentTarget)}>
						<NotebookPen size={17} />{zh ? '写笔记' : 'Write'}
					</button>
					<button class="action yellow" onclick={(event) => dictate(event.currentTarget)}>
						<AudioLines size={17} />{zh ? '录音笔记' : 'Dictate'}
					</button>
				</div>
			</div>
			<div class="proof" aria-hidden="true">
				<div class="type">LOG</div>
				<div class="machine"></div>
			</div>
		</div>
		{#if last?.id}
			<section class="resume">
				<div class="caption">
					<span>{zh ? '本页最近编辑' : 'Latest edit on this page'}</span><time datetime={last.updated}>
						{dateTime(last.updated, zone, lang)}
					</time>
				</div>
				<div class="pages">
					<a
						class="heading"
						href={target(last.id, page, undefined, undefined, noteScope(nav.url.searchParams.get('scope')))}
						onclick={go}
					>
						<strong dir="auto">{last.title}</strong><ArrowUpRight size={17} />
					</a>
					<div class="links">
						{#if last.segment_count || last.matched_segment_id}
							<a
								href={target(
									last.id,
									page,
									last.matched_segment_id,
									'transcript',
									noteScope(nav.url.searchParams.get('scope')),
								)}
								onclick={go}
							>
								<AudioLines size={16} />{zh ? '查看转录' : 'Transcript'}{#if last.segment_count}<span>
										{last.segment_count}
									</span>{/if}
							</a>
						{/if}
						<a
							href={target(last.id, page, undefined, 'preview', noteScope(nav.url.searchParams.get('scope')))}
							onclick={go}
						>
							<BookOpen size={16} />{zh ? '阅读' : 'Read'}
						</a>
					</div>
				</div>
			</section>
		{:else}
			<div class="edge" aria-hidden="true"></div>
		{/if}
	</div>
</section>

<style>
	.cover {
		min-height: 0;
		flex: 1;
		overflow: auto;
		container: cover / size;
		display: flex;
		flex-direction: column;
		background: linear-gradient(
			100deg,
			color-mix(in srgb, var(--surface) 97%, transparent),
			color-mix(in srgb, var(--paper) 60%, transparent)
		);
		overflow-wrap: anywhere;
	}
	.press {
		width: min(100%, max(58rem, 142cqh), 96rem);
		margin: auto;
		padding: clamp(18px, 3.8cqh, 54px) clamp(20px, 5.6cqw, 94px);
	}
	header,
	.actions,
	.links,
	.caption,
	.pages,
	header span,
	small,
	a {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	header,
	.caption,
	.pages {
		justify-content: space-between;
	}
	header {
		border-top: 3px solid var(--ink);
		padding-block: 12px;
	}
	header span {
		font: 800 0.83rem var(--mono);
		letter-spacing: 0.025em;
	}
	header i {
		width: 3.3em;
		height: 1.04em;
		background: repeating-linear-gradient(120deg, var(--ink) 0 3px, transparent 3px 6px);
	}
	small,
	.caption {
		color: var(--muted);
		font-size: 0.8rem;
	}
	.story {
		display: grid;
		grid-template-columns: 42% 58%;
		align-items: center;
		position: relative;
		padding-block: clamp(14px, 2.1cqh, 32px) clamp(20px, 4cqh, 60px);
	}
	.edition {
		isolation: isolate;
		z-index: 1;
	}
	.stamp {
		display: inline-flex;
		gap: 12px;
		color: var(--muted);
		font: 700 0.78rem var(--mono);
		align-items: center;
		letter-spacing: 0.05em;
	}
	.stamp span {
		font-weight: 500;
		color: var(--ghost);
	}
	.stamp::after {
		content: '';
		width: 54px;
		height: 7px;
		background: var(--accent);
	}
	h2 {
		font: 890 clamp(2.4rem, min(7.4cqw, 11cqh), 6.6rem)/1.07 var(--display);
		letter-spacing: -0.05em;
		margin: 0.22em 0;
		overflow-wrap: normal;
	}
	h2 em {
		font-style: normal;
	}
	p {
		max-width: 22em;
		line-height: 1.8;
		text-wrap: pretty;
		font-size: clamp(0.9rem, 1.67cqw, 1.08rem);
		color: var(--muted);
		margin: 1rem 0 1.6rem;
	}
	.actions button {
		height: auto;
		min-height: 44px;
		font-weight: 700;
		font-size: 0.95rem;
		padding-inline: 1.15em;
	}
	.proof {
		position: relative;
		isolation: isolate;
		min-width: 0;
		align-self: stretch;
		display: grid;
		align-items: center;
	}
	.proof::before {
		content: '';
		position: absolute;
		inset: 10% 3%;
		background: repeating-radial-gradient(
			ellipse at 50% 50%,
			transparent 0 12px,
			var(--line) 12px 13px,
			transparent 13px 15px
		);
		opacity: 0.5;
		mask-image: radial-gradient(ellipse, black 64%, transparent 74%);
	}
	.type {
		position: absolute;
		right: 0;
		top: -2%;
		font: 900 min(23cqw, 34cqh)/0.87 var(--display);
		letter-spacing: -0.095em;
		color: var(--ink);
		opacity: 0.19;
		mask-image: radial-gradient(black 1px, transparent 1.3px);
		mask-size: 3px 3px;
	}
	.machine {
		aspect-ratio: 1080/892;
		position: relative;
		width: min(107%, max(23rem, 64cqh));
		justify-self: center;
		background-position: center;
		background-size: contain;
		background-repeat: no-repeat;
		filter: drop-shadow(0 18px 12px #17212829);
	}
	@container notes (min-width:861px) {
		.cover:not(.economy) .machine {
			background-image: url('./field-recorder.webp');
		}
		.economy .machine {
			max-width: 276px;
			background-image: url('./field-recorder-sm.webp');
		}
	}
	.resume,
	.edge {
		border-top: 1.5px solid var(--ink);
		padding-top: 12px;
	}
	.edge::after {
		content: '';
		display: block;
		height: 10px;
		background: repeating-linear-gradient(90deg, var(--line) 0 1px, transparent 1px 5px);
	}
	.pages {
		padding: 4px 0 8px;
		gap: 4px 18px;
		border-bottom: 1px solid var(--line);
	}
	.links {
		gap: 4px 18px;
	}
	a {
		color: var(--ink);
		text-decoration: none;
		font-size: 0.88rem;
		min-height: 44px;
		flex-wrap: nowrap;
	}
	a:hover {
		color: var(--blue);
		text-decoration: underline;
		text-underline-offset: 0.25em;
	}
	a :global(svg) {
		flex: none;
	}
	a span {
		font: 600 0.72rem var(--mono);
		color: var(--muted);
	}
	.heading {
		font: 800 clamp(1.05rem, 2cqw, 1.6rem)/1.4 var(--font);
		flex: 1 1 43%;
		min-width: 0;
	}
	.heading strong {
		display: -webkit-box;
		overflow: hidden;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
	}
	@container cover (max-width:680px) or (max-width:40rem) {
		.story {
			grid-template-columns: 46% 54%;
		}
		.actions button {
			padding-inline: 0.75em;
		}
		p {
			margin-bottom: 1rem;
		}
	}
	@container cover (max-width:510px) {
		.story {
			display: flex;
			flex-direction: column-reverse;
			align-items: start;
		}
		.proof {
			width: 65%;
			align-self: center;
		}
		h2 {
			font-size: clamp(1.25rem, 8cqw, 2.4rem);
			overflow-wrap: anywhere;
		}
		br {
			display: none;
		}
		h2 em::before {
			content: ' ';
		}
	}
	@media (prefers-reduced-motion: no-preference) and (hover: hover) {
		.machine {
			transition: transform 0.22s var(--ease);
		}
		.edition:has(button:hover) + .proof .machine {
			transform: translateY(-4px) rotate(1deg);
		}
	}
</style>
