<script lang="ts">
	const id = $props.id()
</script>

<svg viewBox="0 0 360 224" aria-hidden="true">
	<defs>
		<pattern {id} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(32)">
			<rect width="1.8" height="6" fill="currentColor" />
		</pattern>
	</defs>
	<g fill="none" stroke="currentColor">
		<path
			d="M13 180H348 M17 140H344 M32 96H348 M20 52H342 M292 14v196 M112 15v191 M204 15v195"
			opacity=".23"
			stroke-dasharray="2 4"
		/>
		<circle cx="204" cy="111" r="84" stroke-width="1.5" stroke-dasharray="1 3.4" />
		<path d="M204 8V28 M204 194V214 M103 111H120 M287 111H305 M145 52L133 40 M263 52L275 40" />
		<circle cx="204" cy="111" r="67" fill={'url(#' + id + ')'} stroke="none" />
		<circle cx="204" cy="111" r="48" stroke-width="1.7" fill="var(--surface)" />
	</g>
	<g transform="rotate(-27 200 112)" stroke="currentColor" fill="none">
		{#each Array(7) as _, i}
			<ellipse cx="198" cy="112" rx={152 - i * 5} ry={23 + i * 4} stroke-width={i === 5 ? 1.8 : 0.6} />
		{/each}
	</g>
	<path
		d="M204 71L211 103 236 111 211 118 204 151 197 119 172 111 197 103Z"
		fill="var(--accent)"
		stroke="var(--hot)"
		stroke-width="2"
	/>
	<g stroke="currentColor">
		<circle cx="87" cy="129" r="7" fill="var(--surface)" stroke-width="2" />
		<circle cx="308" cy="52" r="9" fill="var(--accent)" stroke="var(--hot)" stroke-width="2" />
		<path d="M87 121V80H40M308 61V154H341" fill="none" />
	</g>
	<path d="M42 77H28V83H42Z M339 151H347V158H339Z M56 44H70V46H56Z M62 38H64V52H62Z" fill="currentColor" />
</svg>

<style>
	svg {
		width: 100%;
		height: 100%;
		display: block;
	}
</style>
