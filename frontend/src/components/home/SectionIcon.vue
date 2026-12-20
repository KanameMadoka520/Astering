<script lang="ts">
// One stroke weight and optical box for the primary navigation. One path per
// symbol keeps the drawer cheap on phones and doesn't fetch another icon font.
const paths = {
	home: 'M3.5 9.5 11 3a1.5 1.5 0 0 1 2 0l7.5 6.5v9a2 2 0 0 1-2 2H15v-6a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v6H5.5a2 2 0 0 1-2-2Z',
	upcoming: 'M10 5h10M10 12h10M10 19h10M2.5 5l1.5 1.5L6.5 3.5M2.5 12 4 13.5l2.5-3M4 19h1',
	calendar: 'M5.5 4.5h13a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-12a2 2 0 0 1 2-2ZM8 2.5v4m8-4v4M3.5 10h17M8 14h.2M12 14h.2M16 14h.2M8 17h.2M12 17h.2',
	projects: 'm2.5 7 9.5-4.5L21.5 7 12 11.5 2.5 7Zm0 5 9.5 4.5 9.5-4.5m-19 5 9.5 4.5 9.5-4.5',
	automations: 'm14 2-11 12h7l-1 8 12-13h-8Z',
	notes: 'M5 5.5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2ZM3 8h4m-4 4h4m-4 4h4m4-8h4m-4 4h3',
	compass: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Zm-5.3-3.7-2 5.4-5.4 2 2-5.4Z',
	history: 'M3 3v15a2 2 0 0 0 2 2h16M7 6h7m-4 5h10m-13 5h5',
	drive: 'M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm0 4h18',
	clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3 2',
	labels: 'M3.5 4h7.8a2 2 0 0 1 1.4.6l8 8a1.5 1.5 0 0 1 0 2.1l-6.1 6a1.5 1.5 0 0 1-2.1 0l-8.4-8.4a2 2 0 0 1-.6-1.4ZM9 8.5a.7.7 0 1 1-1.4 0 .7.7 0 1 1 1.4 0Z',
	teams: 'M12.5 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0ZM2 19.5v-1a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v1M16 5a3.2 3.2 0 0 1 0 6.3m2 3.2a4 4 0 0 1 4 4v1',
}
</script>

<script setup lang="ts">
defineProps<{name: keyof typeof paths}>()
</script>

<template>
	<svg
		width="18"
		height="18"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="1.8"
		stroke-linejoin="round"
		stroke-linecap="round"
		aria-hidden="true"
		focusable="false"
	>
		<path :d="paths[name]" />
	</svg>
</template>
