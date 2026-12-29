<script lang="ts">
	import type { Site } from './types'

	let { scene }: { scene: Site } = $props()
	const outlines = {
		coast: 'M-25 210Q74 148 140 151T273 190Q384 154 484 226Q538 229 627 169T762 159Q839 112 1010 137',
		snow: 'M-25 205L85 137 145 161 254 62 306 145 402 106 504 190 597 104 643 123 717 53 816 109 902 80 1010 112',
		red: 'M-25 194Q76 140 180 158T380 147 565 106 759 91 1010 32',
	}
</script>

<svg viewBox="0 0 990 440" preserveAspectRatio="none" aria-hidden="true">
	<g fill="none" stroke="var(--survey-ink)">
		{#each Array(19) as _, i}
			<path
				d={outlines[scene]}
				transform={'translate(0 ' + (i * 22 - 125) + ')'}
				opacity={i % 5 === 0 ? 0.42 : 0.22}
				stroke-width={i % 5 === 0 ? 1.4 : 0.83}
			/>
		{/each}
	</g>
	{#if scene === 'coast'}
		<path d="M0 321Q161 293 278 327T475 344T704 319T997 324V456H0Z" fill="#b6d2d7" />
		<path
			d="M0 361Q130 325 259 363T495 376T735 359T997 369M0 390Q181 367 316 396T630 392T997 404"
			fill="none"
			stroke="#637e85"
			opacity=".55"
		/>
		<g fill="none" stroke="#222c34">
			<path
				d="M18 224Q102 201 275 209C402 209 349 277 485 277H550C655 277 662 201 764 193Q880 188 973 156"
				stroke-width="18"
			/>
			<path
				d="M18 224Q102 201 275 209C402 209 349 277 485 277H550C655 277 662 201 764 193Q880 188 973 156"
				stroke="#f5e219"
				stroke-width="3"
			/>
			<path d="M421 267v65m46-54v66m46-66v69m46-70v70m46-84v68" stroke-width="9" />
		</g>
		<g fill="#f7f8f6" stroke="#33414a" stroke-width="2">
			<path d="M138 137h110V179H138zM130 131l12-10h101l13 10zM146 151h96v10h-96z" />
			<path d="M156 121l9-10h16l-8 10zm26 0 9-10h16l-8 10zm26 0 9-10h16l-8 10z" fill="#6c7d87" />
			<path d="M470 257h66v14h-66zM477 247h50l9 10h-65z" />
			<path
				d="M748 156h59v15h-59zM759 115h35v42h-35zM756 103h41v12h-41zM762 94l15-13 15 13v9h-30zM777 81V70"
			/>
			<path d="M759 113h35v8h-35z" fill="#eed620" />
		</g>
	{:else if scene === 'snow'}
		<path
			d="M0 268L145 207 224 238 329 176 431 220 527 171 595 188 731 138 838 204 990 178"
			fill="none"
			stroke="#82a0b7"
			stroke-width="1.7"
		/>
		<path
			d="M162 162l68 35 43 2 59 64 83-6 69 47 86-25 38-42 55-7 58-48 59-22"
			fill="none"
			stroke="#345570"
			stroke-width="6"
		/>
		<path
			d="M162 162l68 35 43 2 59 64 83-6 69 47 86-25 38-42 55-7 58-48 59-22"
			fill="none"
			stroke="#eff5f8"
			stroke-width="1.1"
			stroke-dasharray="5 5"
		/>
		<g fill="#f8fbfc" stroke="#334b5d" stroke-width="2">
			<path d="M148 137h88v29h-88zM143 137l8-15h83l8 15zM194 122V101m-13 6h26" />
			<path d="M449 264h94v30h-94zM441 264l13-16h82l14 16zM461 272h67v9h-67z" />
			<path d="M716 133h134v42H716zM732 108a27 27 0 0 1 54 0v34h-54zM734 115h50m-27-33v58" />
			<path d="M796 112h41v25h-41zM806 112V88m-16 8h32" />
			<path d="M711 165h143v10H711zM816 139h11v18h-11z" fill="#e9d72b" />
		</g>
	{:else}
		<path
			d="M177 147L305 185 454 269 500 269 577 222 690 188 779 142M690 188L667 113m23 75L872 211"
			fill="none"
			stroke="#6c6258"
			stroke-width="6"
		/>
		<path
			d="M177 147L305 185 454 269 500 269 577 222 690 188 779 142M690 188L667 113m23 75L872 211"
			fill="none"
			stroke="#f5eadb"
			stroke-width="1.4"
			stroke-dasharray="5 5"
		/>
		<g fill="#ede8e0" stroke="#514e4a" stroke-width="2">
			<path
				d="M139 119h99v40h-99zM131 119l11-12h97l9 12zM150 133h18v13h-18zm27 0h18v13h-18zm27 0h18v13h-18z"
			/>
			<path d="M442 273h109v18H442zM450 247h25v27h-25zm34 0h25v27h-25zm35 0h25v27h-25z" />
			{#each [[667, 111, 0.54], [779, 147, 1.18], [872, 210, 0.65]] as [x, y, scale]}
				<g transform={'translate(' + x + ' ' + y + ') scale(' + scale + ')'}>
					<path d="M-24 13H23v10h-47zM-5-5h10v20H-5z" />
					<ellipse cx="0" cy="-24" rx="33" ry="22" transform="rotate(-22)" fill="#f7f6f1" />
					<path d="M-24-11L-8-28 15-3M-8-28L-9-49" />
					<circle cx="-8" cy="-28" r="3" fill="#f6e420" />
				</g>
			{/each}
		</g>
	{/if}
</svg>

<style>
	svg {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		pointer-events: none;
	}
</style>
