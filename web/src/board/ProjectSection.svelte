<script lang="ts">
	import { Crosshair } from '@lucide/svelte'
	import { hasFilters } from './cards'
	import type { BoardModel } from './model.svelte'
	import { sectionColumns, sectionGeometry, sectionPlot } from './projectSection'

	let { board, jump }: { board: BoardModel; jump: (id: number) => void } = $props()
	const id = $props.id()
	const { width, height, left, right, top, bottom } = sectionPlot
	let value = $state<number>()
	let t = $derived(board.t)
	let format = $derived(new Intl.NumberFormat(board.props.lang))
	let axisFormat = $derived(
		new Intl.NumberFormat(board.props.lang, { notation: 'compact', maximumFractionDigits: 1 }),
	)
	let drawing = $derived(sectionGeometry(sectionColumns(board.columns)))
	let selected = $derived(
		drawing.stations.find((station) => station.id === (value ?? board.active?.id)) ?? drawing.stations[0],
	)
	let every = $derived(Math.ceil(drawing.stations.length / 7))
	let incomplete = $derived(drawing.stations.some((station) => station.pending !== 0))
	let family = $derived(!!board.scope.family)
	let local = $derived(hasFilters({ ...board.filters, sort: 'original' }))
	let server = $derived(!!board.props.serverFilter?.active)
</script>

<div class="project-section" data-project-section>
	{#if selected}
		<div class="scope">
			<p>
				{t('sectionScope')}{#if server}<span>{t('sectionServer')}</span>{/if}{#if local}<span>
						{t('sectionLocal')}
					</span>{/if}{#if family}<span>{t('sectionFamily')}</span>{/if}
			</p>
			<b aria-hidden="true">{selected.number} / {String(drawing.stations.length).padStart(2, '0')}</b>
		</div>
		<figure>
			<svg viewBox="0 0 {width} {height}" aria-hidden="true" focusable="false">
				<defs>
					<pattern id={id + '-section'} width="5" height="5" patternUnits="userSpaceOnUse">
						<path class="hatch" d="M-1 1L1 -1M0 5L5 0M4 6L6 4" />
					</pattern>
					<linearGradient id={id + '-fill'} x2="0" y2="100%">
						<stop class="crest-color" offset="0%" />
						<stop class="base-color" offset="100%" />
					</linearGradient>
					<clipPath id={id + '-cut'}><path d={drawing.face} /></clipPath>
				</defs>
				<rect class="plot" x={left} y={top} width={right - left} height={bottom - top} />
				<rect
					class="locator"
					x={selected.x - drawing.spacing * 0.34}
					y={top}
					width={drawing.spacing * 0.68}
					height={bottom - top}
				/>
				{#each drawing.axis as mark (mark.value)}
					<line class="axis" x1={left} x2={right} y1={mark.y} y2={mark.y} />
					<text class="scale" x={left - 6} y={mark.y + 3} text-anchor="end">
						{axisFormat.format(mark.value)}
					</text>
				{/each}
				{#each drawing.stations as station, index (station.id)}
					<line class="guide" x1={station.x} x2={station.x} y1={top} y2={bottom} />
					{#if station.pending !== 0}
						<line
							class="pending"
							x1={station.x - drawing.spacing * 0.32}
							x2={station.x + drawing.spacing * 0.32}
							y1={bottom + 4}
							y2={bottom + 4}
						/>
					{/if}
					{#if index === drawing.stations.length - 1 || (index % every === 0 && index < drawing.stations.length - every)}
						<text class="number" x={station.x} y={height - 7} text-anchor="middle">{station.number}</text>
					{/if}
				{/each}
				<path d={drawing.face} fill={'url(#' + id + '-fill)'} />
				<g clip-path={'url(#' + id + '-cut)'}>
					<rect
						x={left}
						y={top}
						width={right - left}
						height={bottom - top}
						fill={'url(#' + id + '-section)'}
					/>
					{#each drawing.axis as mark (mark.value)}
						<line class="contour" x1={left} x2={right} y1={mark.y} y2={mark.y} />
					{/each}
				</g>
				<path class="crest" d={drawing.crest} />
				<line class="datum" x1={selected.x} x2={selected.x} y1={top} y2={bottom} />
				{#if selected.observed}
					<circle class="pin" cx={selected.x} cy={selected.y} r="3.3" />
				{/if}
			</svg>
			<figcaption>
				{#if board.props.view.bucket_configuration_mode === 'filter'}<span>
						{t('sectionRuleColumns')}
					</span>{/if}
				<span><i class="sample" aria-hidden="true"></i>{t('sectionAxis')}</span>
				{#if incomplete}<span><i class="sample dashed" aria-hidden="true"></i>{t('sectionGaps')}</span>{/if}
			</figcaption>
		</figure>
		<div class="column-controls">
			<label>
				<span>{t('chooseLane')}</span>
				<select
					class="ba-field"
					title={selected.title || t('sectionUnnamed')}
					value={selected.id}
					onchange={(event) => (value = Number(event.currentTarget.value))}
				>
					{#each drawing.stations as station (station.id)}
						<option value={station.id}>{station.number} · {station.title || t('sectionUnnamed')}</option>
					{/each}
				</select>
			</label>
			<button class="ba-control locate" onclick={() => jump(selected.id)}>
				<Crosshair size={15} aria-hidden="true" />
				{t('laneLocate')}
			</button>
		</div>
		<div class="column-values" aria-live="polite">
			<dl>
				<div>
					<dt>{t('sectionOpen')}</dt>
					<dd>{format.format(selected.open)}</dd>
				</div>
				<div>
					<dt>{t('sectionLoaded')}</dt>
					<dd>{format.format(selected.matches)}</dd>
				</div>
				{#if selected.pending !== null && selected.pending > 0}
					<div>
						<dt>{t('sectionPending')}</dt>
						<dd>{format.format(selected.pending)}</dd>
					</div>
				{/if}
			</dl>
			{#if selected.matches === 0}
				<p>
					{t(
						local || server || family
							? 'noMatches'
							: selected.pending === 0
								? 'sectionEmpty'
								: 'sectionEmptyLoaded',
					)}
				</p>
			{/if}
			{#if selected.pending === null}<p>{t('sectionUnknown')}</p>{/if}
			{#if selected.pending !== 0}<p>
					{t(local || family ? 'sectionPendingScope' : 'sectionPendingStatus')}
				</p>{/if}
		</div>
	{:else}
		<p>{t('noLane')}</p>
	{/if}
</div>

<style>
	.project-section {
		--section-paper: color-mix(in srgb, var(--blue) 4%, var(--surface));
		container-type: inline-size;
		display: grid;
		gap: 0.55rem;
		min-width: 0;
		padding: 0.65rem;
		border: 1px solid var(--line);
		border-block-start: 2px solid var(--blue);
		background: var(--section-paper);
	}
	p,
	figure,
	dd,
	dl {
		margin: 0;
	}
	p,
	figcaption,
	dt,
	label span {
		color: var(--muted);
		font-size: 0.75rem;
		line-height: 1.4;
	}
	.scope {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		gap: 0.6rem;
	}
	.scope p {
		color: var(--ink);
		font-weight: 650;
	}
	.scope span::before {
		content: ' · ';
	}
	.scope b {
		white-space: nowrap;
		color: var(--blue);
		font: 650 0.75rem var(--ba-mono);
	}
	svg {
		display: block;
		width: 100%;
		height: auto;
		direction: ltr;
	}
	.plot {
		fill: var(--surface);
		stroke: var(--line);
	}
	.locator {
		fill: color-mix(in srgb, var(--blue) 12%, transparent);
	}
	.axis,
	.guide {
		stroke: var(--line);
		stroke-width: 0.75;
	}
	.guide {
		stroke-dasharray: 1 4;
	}
	.scale,
	.number {
		fill: var(--muted);
		font: 11px var(--ba-mono);
	}
	.crest-color {
		stop-color: var(--blue);
		stop-opacity: 0.33;
	}
	.base-color {
		stop-color: var(--blue);
		stop-opacity: 0.07;
	}
	.crest,
	.contour,
	.datum,
	.pending {
		fill: none;
		stroke: var(--blue);
	}
	.crest {
		stroke-width: 1.6;
		stroke-linejoin: round;
	}
	.contour {
		stroke-opacity: 0.46;
		stroke-width: 0.7;
	}
	.hatch {
		fill: none;
		stroke: var(--blue);
		stroke-opacity: 0.24;
		stroke-width: 0.6;
	}
	.datum {
		stroke-dasharray: 2 3;
		stroke-width: 1.15;
	}
	.pin {
		fill: var(--surface);
		stroke: var(--blue);
		stroke-width: 1.7;
	}
	.pending {
		stroke: var(--muted);
		stroke-dasharray: 1.75 1.25;
		stroke-width: 1.5;
	}
	figcaption {
		display: grid;
		gap: 0.15rem;
	}
	figcaption span {
		display: flex;
		align-items: baseline;
		gap: 0.4rem;
	}
	.sample {
		flex: 0 0 0.9rem;
		border-block-start: 2px solid var(--blue);
		transform: translateY(-0.15em);
	}
	.sample.dashed {
		border-color: var(--muted);
		border-block-start-style: dashed;
	}
	.column-controls {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: end;
		gap: 0.4rem;
	}
	label {
		display: grid;
		gap: 0.2rem;
		min-width: 0;
	}
	select {
		width: 100%;
		min-inline-size: 0;
		text-overflow: ellipsis;
	}
	.locate {
		white-space: normal;
		justify-content: center;
	}
	@container (max-width: 19.5rem) {
		.column-controls {
			grid-template-columns: minmax(0, 1fr);
		}
		.locate {
			border: 1px solid var(--line);
		}
	}
	.column-values {
		border-block-start: 1px solid var(--line);
		padding-block-start: 0.35rem;
	}
	dl > div {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		gap: 0.5rem;
		padding-block: 0.13rem;
	}
	dd {
		font: 650 0.9rem var(--ba-mono);
	}
	.column-values p {
		margin-block-start: 0.25rem;
	}
	@media (pointer: coarse) {
		:is(select, .locate) {
			min-height: 44px;
		}
	}
</style>
