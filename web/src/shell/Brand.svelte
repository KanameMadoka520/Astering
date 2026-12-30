<script lang="ts">
	import { onMount } from 'svelte'

	const root = document.documentElement
	function configured(tone: 'light' | 'dark') {
		return document.querySelector<HTMLMetaElement>(`meta[name="astering-logo-${tone}"]`)?.content ?? ''
	}
	const light = configured('light')
	const dark = configured('dark')
	const isDark = () =>
		root.dataset.tone === 'dark' ||
		root.dataset.tone === 'stars' ||
		(!root.dataset.tone && matchMedia('(prefers-color-scheme: dark)').matches)
	let night = $state(isDark())
	let source = $derived(night ? dark || light : light || dark)
	let loaded = $state('')
	onMount(() => {
		if (!light || !dark || light === dark) return
		const observer = new MutationObserver(() => {
			night = isDark()
		})
		observer.observe(root, { attributes: true, attributeFilter: ['data-tone'] })
		return () => observer.disconnect()
	})
</script>

<span class="brand">
	<span class="mark" aria-hidden="true">
		<svg
			class={{ concealed: !!source && loaded === source }}
			aria-hidden="true"
			viewBox="0 0 256 256"
			width="32"
			height="32"
			fill="currentColor"
		>
			<path d="M16 216 114 40H162L96 160 139 142 119 178 78 194 66 216ZM144 120 170 74 232 216H182Z" />
			<path fill="#0284c7" d="M210 24 218 48 242 56 218 64 210 88 202 64 178 56 202 48Z" />
		</svg>
		{#if source}
			{#key source}
				<img
					width="32"
					height="32"
					alt=""
					src={source}
					crossorigin="anonymous"
					referrerpolicy="no-referrer"
					class={{ concealed: loaded !== source }}
					onload={(event) => {
						loaded = event.currentTarget.getAttribute('src') ?? ''
					}}
					onerror={() => {
						loaded = ''
					}}
				/>
			{/key}
		{/if}
	</span>
	<!-- Anybody 820, SIL OFL. Regenerate with tools/rewrite/appearance/wordmark.c.
	     The inline artwork follows the text size without fetching a heading font. -->
	<svg
		class="word"
		width="4.673em"
		height="1.016em"
		viewBox="0 0 9346 2032"
		fill="currentColor"
		aria-hidden="true"
	>
		<path
			d="M56 1560L482 1560L560 1257L975 1257L1052 1560L1478 1560L1059 209L474 209L56 1560ZM626 985L766 450L770 450L909 985L626 985ZM2137 1569Q2422 1569 2580 1483Q2739 1396 2739 1180Q2739 998 2599 925Q2460 851 2249 828Q2094 807 1995 794Q1897 780 1897 720Q1897 675 1941 651Q1985 627 2079 627Q2182 627 2258 672Q2334 717 2359 785L2717 654Q2667 494 2501 429Q2336 364 2085 364Q1823 364 1658 449Q1493 533 1493 721Q1493 906 1621 992Q1750 1078 1964 1103Q2127 1125 2231 1138Q2335 1150 2335 1211Q2335 1257 2282 1281Q2230 1305 2143 1305Q2025 1305 1946 1262Q1868 1218 1842 1143L1484 1276Q1540 1436 1715 1503Q1890 1569 2137 1569ZM3377 1576Q3527 1576 3663 1546L3663 1277Q3592 1303 3517 1303Q3448 1303 3409 1277Q3371 1250 3371 1161L3371 654L3721 654L3721 374L3371 374L3371 102L2961 102L2961 374L2694 374L2694 654L2961 654L2961 1249Q2961 1432 3082 1504Q3204 1576 3377 1576ZM4369 1572L4369 1309Q4253 1309 4183 1246Q4112 1184 4112 968Q4112 753 4182 689Q4252 624 4362 624Q4474 624 4536 681Q4576 726 4590 843L4077 843L4077 1088L4995 1088Q5004 1034 5004 968Q5004 696 4869 528Q4732 361 4361 361Q4001 361 3859 525Q3716 688 3716 967Q3716 1244 3859 1408Q4000 1572 4369 1572ZM4369 1309L4369 1572Q4562 1572 4669 1539Q4776 1508 4856 1443Q4936 1379 4961 1265L4594 1160Q4571 1210 4546 1246Q4520 1280 4478 1295Q4437 1309 4369 1309ZM5826 975L6236 975Q6236 663 6149 514Q6063 364 5810 364Q5581 364 5437 483Q5293 601 5293 778L5449 865Q5449 778 5505 711Q5561 644 5654 644Q5733 644 5779 703Q5826 762 5826 975ZM5042 1560L5451 1560L5451 567L5357 374L5042 374L5042 1560ZM6336 1560L6747 1560L6747 374L6336 374L6336 1560ZM6336 0L6336 266L6747 266L6747 0L6336 0ZM6837 1560L7246 1560L7246 558L7152 374L6837 374L6837 1560ZM7625 1560L8035 1560L8035 952Q8035 693 7945 529Q7855 365 7614 365Q7354 365 7193 530Q7033 695 7033 859L7232 941Q7232 807 7298 726Q7365 645 7458 645Q7544 645 7584 706Q7625 766 7625 959L7625 1560ZM8705 2032Q8906 2032 9035 1984Q9164 1936 9255 1815Q9346 1694 9346 1479L9346 374L9047 374L8935 603L8935 1522Q8935 1694 8874 1733Q8814 1773 8718 1773Q8662 1773 8616 1756Q8570 1740 8543 1701Q8516 1663 8509 1607L8110 1607Q8134 1841 8306 1936Q8478 2032 8705 2032ZM8564 1567Q8787 1567 8952 1469Q9117 1371 9117 1243L8934 1073Q8934 1170 8865 1230Q8796 1290 8704 1290Q8603 1290 8550 1228Q8497 1166 8497 966Q8497 768 8550 706Q8603 644 8704 644Q8796 644 8865 704Q8934 763 8934 858L9116 700Q9116 572 8949 469Q8782 365 8560 365Q8303 365 8193 530Q8083 694 8083 964Q8083 1234 8195 1401Q8308 1567 8564 1567Z"
		/>
	</svg>
	<span class="name">Astering</span>
</span>

<style>
	@media screen and (forced-colors: none) {
		.mark svg {
			color: light-dark(#191919, #38bdf8);
		}
		.mark svg path:last-child {
			fill: light-dark(#0284c7, #e0f2fe);
		}
	}
	.name {
		position: absolute;
		width: 1px;
		height: 1px;
		clip-path: inset(50%);
		overflow: hidden;
		white-space: nowrap;
	}
	.word {
		flex: none;
		overflow: visible;
	}
	.mark {
		display: grid;
		width: 32px;
		height: 32px;
		flex: none;
	}
	.mark > * {
		grid-area: 1/1;
		object-fit: contain;
	}
	.concealed {
		visibility: hidden;
	}
	.brand {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font: 820 1.27rem/1 var(--font);
		letter-spacing: -0.055em;
	}
</style>
