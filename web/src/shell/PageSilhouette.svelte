<script module lang="ts">
	import type { route } from '../core/navigation.svelte'

	type Scene =
		'deck' | 'archive' | 'dial' | 'track' | 'folio' | 'orbit' | 'relay' | 'storage' | 'console' | 'network'
	const scenes: Partial<Record<ReturnType<typeof route>['name'], Scene>> = {
		home: 'deck',
		projects: 'archive',
		projectAction: 'archive',
		filters: 'archive',
		labels: 'archive',
		versions: 'track',
		history: 'track',
		calendar: 'dial',
		upcoming: 'dial',
		timeTracking: 'dial',
		notes: 'folio',
		wellness: 'track',
		compass: 'orbit',
		ai: 'relay',
		aiSettings: 'relay',
		notifications: 'relay',
		push: 'relay',
		drive: 'storage',
		storage: 'storage',
		export: 'storage',
		exportDownload: 'storage',
		automations: 'console',
		settings: 'console',
		management: 'console',
		background: 'console',
		layouts: 'console',
		teams: 'network',
		share: 'network',
		showcase: 'network',
		mcpKeys: 'network',
		apiKeys: 'network',
		caldav: 'network',
		webhooks: 'network',
		projectHooks: 'network',
		bots: 'network',
		feeds: 'network',
		migrate: 'network',
		about: 'orbit',
	}

	export function silhouetteFor(name: ReturnType<typeof route>['name']): Scene | undefined {
		return scenes[name]
	}
</script>

<script lang="ts">
	let { scene }: { scene: Scene } = $props()
</script>

<svg
	class="silhouette"
	data-scene={scene}
	viewBox="0 0 480 224"
	width="480"
	height="224"
	aria-hidden="true"
	focusable="false"
>
	<g class="datum" fill="none" stroke="currentColor">
		<path
			d="M56 185H435l26-26v-116M191 24H426l24 24v60M127 197h285M433 165v22h-22M406 23v7M419 23v7M432 24v7M443 33l-4 4"
		/>
		<path stroke-dasharray="2 7" d="M118 160H440M342 41v149M204 52H446M233 49v139" />
	</g>
	<g class="plates" fill="currentColor">
		{#if scene === 'deck'}
			<path d="m88 157 133-88 199 4-121 94zm141-100 38-25 121 3-37 25zm95 107 102-80 17 10-104 79z" />
			<path class="facet" d="m141 149 81-54 117 2-81 57zm125-5 80-58 45 1-81 60z" />
		{:else if scene === 'archive'}
			<path
				d="m166 58 47-27 79 4 25 20 85 3 6 22-82 57-164-9zm-4 78 166 10 87-61v18l-87 61-166-10zm3 26 162 12 88-61v15l-89 66-161-13z"
			/>
			<path class="facet" d="m183 73 43-26 64 4 25 21 73 2-65 47-143-8z" />
		{:else if scene === 'dial'}
			<path
				fill-rule="evenodd"
				d="M293 26a77 77 0 1 0 0 154 77 77 0 0 0 0-154zm0 13a64 64 0 1 1 0 128 64 64 0 0 1 0-128z"
			/>
			<path d="m291 59 4 1 3 43 23 19-4 7-30-21zm85-30h55v25h-55zm13 56h42v8h-42zm-4 23h39v6h-39z" />
		{:else if scene === 'track'}
			<path
				d="m119 147 51-32 58 13 61-72 38 23 77-44 12 15-89 53-34-20-62 70-56-14-49 30zm34 26h44v8h-44zm83-14h26v19h-26zm35-31h35v50h-35zm66-13h34v63h-34zm51-34h35v97h-35z"
			/>
		{:else if scene === 'folio'}
			<path
				d="m172 50 176-21-19 118-176 23zm193-20 15 15-18 117-184 23-19-9 177-23zm-26 98 62-75 10 8-63 77-16 7z"
			/>
			<path
				class="facet"
				d="m196 65 127-15-3 5-125 16zm-4 19 124-16-2 6-124 15zm-5 17 85-11-2 6-84 10zm-4 22 107-14-2 6-106 14z"
			/>
		{:else if scene === 'orbit'}
			<path d="M338 34a78 78 0 1 0 38 124c-72 12-113-72-38-124z" />
			<path class="facet" d="M346 38a76 76 0 0 1 37 109c-55 16-102-50-37-109z" />
			<path d="m397 43 5 13 13 5-13 5-5 13-5-13-13-5 13-5zM198 131l4 9 9 4-9 4-4 9-4-9-9-4 9-4z" />
		{:else if scene === 'relay'}
			<path
				d="m258 113 23-21 25 22-22 21zm-23 51 24-38 12 11-16 27h70l18 13H215zm60-41 48 41-15 3-44-31zm-49-33c34-32 68-34 102-2l-15 14c-22-21-48-20-71 2zm-27-23c49-46 106-51 155-4l-13 13c-41-38-87-34-127 5zm-22-23c65-57 134-62 199-6l-12 12c-58-47-114-43-174 8z"
			/>
		{:else if scene === 'storage'}
			<path
				d="m176 65 37-27h174l23 24-32 27H183zm0 35h207l27-23v24l-29 24H178zm2 37h203l29-25v24l-29 25H178zm0 36h203l29-25v16l-29 25H179z"
			/>
			<path class="facet" d="M201 107h132v9H201zm0 37h132v8H201zm0 36h132v4H201z" />
		{:else if scene === 'console'}
			<path d="M182 40h213l25 25v102l-24 19H182l-18-20V62z" />
			<path class="facet" d="M183 59h137v106H183zm151 2h60v41h-60zm0 53h60v50h-60z" />
			<path
				d="M201 76h7v77h-7zm41 0h7v77h-7zm41 0h7v77h-7zM191 92h28v13h-28zm41 35h28v13h-28zm41-9h28v13h-28z"
			/>
		{:else}
			<path
				d="m164 123 61-50 67 21 59-46 8 9-65 52-65-22-59 47zm70-35 17 60 49 18 74-56 7 12-78 59-61-22-20-69z"
			/>
			<path
				d="M169 110l18 15-18 15-18-15zm57-53 20 17-20 17-20-17zm70 32 19 16-19 16-19-16zm58-55 22 17-22 17-22-17zm23 68 21 18-21 18-21-18zm-75 51 21 18-21 18-21-18z"
			/>
		{/if}
	</g>
	{#if scene === 'orbit' || scene === 'dial'}
		<ellipse
			class="datum"
			cx="309"
			cy="107"
			rx="136"
			ry="28"
			transform="rotate(-24 309 107)"
			fill="none"
			stroke="currentColor"
		/>
	{/if}
</svg>

<style>
	.silhouette {
		position: absolute;
		z-index: -1;
		pointer-events: none;
		inset-block-start: 4px;
		inset-inline-end: clamp(8px, 3vw, 52px);
		inline-size: min(44%, 470px);
		block-size: auto;
		color: color-mix(in srgb, var(--blue) 46%, var(--ink));
		opacity: 0.26;
		mask-image: linear-gradient(113deg, transparent 4%, #000 48%, #000 78%, transparent 100%);
	}
	.plates {
		opacity: 0.56;
	}
	.facet {
		fill: var(--paper);
		opacity: 0.65;
	}
	.datum {
		opacity: 0.6;
	}
	@media screen and (prefers-reduced-motion: no-preference) {
		.silhouette {
			animation: reveal 320ms var(--ease) both;
		}
	}
	@keyframes reveal {
		from {
			opacity: 0;
			transform: translateY(7px);
		}
	}
	@media print, (forced-colors: active) {
		.silhouette {
			display: none;
		}
	}
</style>
