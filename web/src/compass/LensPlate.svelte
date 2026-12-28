<script lang="ts">
	import { COMPASS_KINDS } from './constants'
	import { pad, type Book } from './model'
	let { selected, choose, zh }: { selected: Book['kind']; choose: (i: number) => void; zh: boolean } =
		$props()
	const uid = $props.id()
	// Anchor the printed number and its interactive twin in the same 500 x 304
	// coordinate system. Distinct from the 3D camera projection.
	const settings = [
		[95, 39, -13, 12, 212, 0, '#f2dfbe'],
		[119, 54, -8, 140, -212, 70, '#ed9566'],
		[141, 62, 26, 226, -212, -74, '#93cbe1'],
		[166, 69, 22, 28, 212, 96, '#f2c882'],
		[184, 82, -15, 330, 212, -96, '#dcdbe6'],
	] as const
	const orbits = settings.map(([rx, ry, tilt, angle, px, py, tint], i) => {
		const a = (angle * Math.PI) / 180
		const t = (tilt * Math.PI) / 180
		const x = rx * Math.cos(a) * Math.cos(t) - ry * Math.sin(a) * Math.sin(t)
		const y = rx * Math.cos(a) * Math.sin(t) + ry * Math.sin(a) * Math.cos(t)
		const line = 'M' + x + ' ' + y + ' L' + px * 0.81 + ' ' + py + ' H' + px
		return { tag: COMPASS_KINDS[i], rx, ry, tilt, x, y, px, py, tint, line }
	})
</script>

<div class="field">
	<svg viewBox="-250 -152 500 304" aria-hidden="true">
		<defs>
			<radialGradient id={uid + '-ink'} cx=".26" cy=".2" r=".82">
				<stop stop-color="#477c95" />
				<stop offset=".44" stop-color="#164361" />
				<stop offset="1" stop-color="#041422" />
			</radialGradient>
			<pattern width="3" height="3" id={uid + '-hatch'} patternUnits="userSpaceOnUse">
				<circle cx="1" cy="1" r=".66" fill="#efe9c4" />
			</pattern>
		</defs>
		<g fill="none" stroke="#fff9">
			<path d="M0 -150v300M-226 0h452" stroke-dasharray="2 5" />
			<circle r="144" stroke-dasharray="1 3" stroke-width="2.4" />
			<circle r="136" stroke-opacity=".48" />
			<circle r="124" stroke-opacity=".33" />
			<g transform="rotate(-12)" stroke="#d7bb7f">
				<path d="M0 -111V111" stroke-width="2.5" />
				<circle cy="-110" r="4.25" fill="#f3ce8a" />
				<path d="M-25 109H25M-12 103H12" stroke-width="3" />
			</g>
		</g>
		{#each orbits as orbit}
			<ellipse
				rx={orbit.rx}
				ry={orbit.ry}
				transform={'rotate(' + orbit.tilt + ')'}
				fill="none"
				stroke={orbit.tag === selected ? 'var(--cs-hot)' : orbit.tint}
				stroke-width={orbit.tag === selected ? 2.8 : 1}
				opacity={selected && selected !== orbit.tag ? 0.6 : 1}
			/>
		{/each}
		<g transform="rotate(-12)" stroke="#ecd594" fill="none">
			<circle r="68" stroke-width="3" />
			<circle r="57" fill={'url(#' + uid + '-ink)'} stroke-width="1.25" />
			<path
				d="M12 -56A57 57 0 0 1 -11 56Q55 6 12 -56"
				fill={'url(#' + uid + '-hatch)'}
				opacity=".55"
				stroke="none"
			/>
			<g stroke-width=".76" stroke="#fdf1cc98">
				<ellipse rx="25" ry="57" /><ellipse rx="45" ry="57" />
				<ellipse rx="57" ry="14" /><ellipse rx="57" ry="33" />
				<path d="M0-57V57M-57 0H57" />
			</g>
			<path d="M-63 0C-63 29 63 29 63 0" transform="rotate(-25)" stroke-width="2.3" />
			<path
				transform="translate(-22 -28)"
				d="M0-11L2-2 10 0 2 2 0 11-2 2-10 0-2-2Z"
				fill="#fcf1d2"
				stroke="none"
			/>
		</g>
		{#each orbits as orbit}
			<g color={selected === orbit.tag ? 'var(--cs-hot)' : orbit.tint}>
				<path
					d={orbit.line}
					stroke="currentColor"
					fill="none"
					stroke-width={selected === orbit.tag ? 1.8 : 1}
				/>
				<circle
					cx={orbit.x}
					cy={orbit.y}
					r={selected === orbit.tag ? 9 : 6}
					stroke="var(--cs-deep)"
					stroke-width="1.5"
					fill="currentColor"
				/>
				{#if selected === orbit.tag}<circle
						cx={orbit.x}
						cy={orbit.y}
						r="12"
						stroke="currentColor"
						stroke-width="1.5"
						fill="none"
					/>{/if}
			</g>
		{/each}
	</svg>
	{#each orbits as orbit, i}
		<button
			style:left={50 + orbit.px / 5 + '%'}
			style:top={50 + orbit.py / 3.04 + '%'}
			aria-label={(zh ? '星轨 ' : 'Orbit ') + pad(i + 1)}
			aria-pressed={selected === orbit.tag}
			onclick={() => choose(i)}
		>
			<span>{pad(i + 1)}</span>
		</button>
	{/each}
</div>

<style>
	.field {
		position: absolute;
		width: min(100%, 164.47cqh);
		aspect-ratio: 500/304;
		left: 50%;
		top: 50%;
		transform: translate(-50%, -50%);
	}
	svg {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
	}
	button {
		position: absolute;
		transform: translate(-50%, -50%);
		width: 44px;
		height: 44px;
		display: grid;
		place-items: center;
		padding: 0;
	}
	span {
		display: grid;
		place-items: center;
		width: max(34px, 1.29rem);
		height: max(26px, 1.15rem);
		white-space: nowrap;
		color: #fffcf2;
		background: var(--cs-deep);
		border: 1px solid currentColor;
		font: 650 0.75rem/1 var(--mono);
	}
	button:hover span {
		color: var(--cs-hot);
	}
	button[aria-pressed='true'] span {
		color: var(--cs-deep);
		background: var(--cs-hot);
	}
	@media (forced-colors: active) {
		button[aria-pressed='true'] span {
			border: 3px solid Highlight;
		}
	}
</style>
