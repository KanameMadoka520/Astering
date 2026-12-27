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
			<path d="M24 209 124 47H195L69 209ZM132 143l57-43 43 109h-53l-25-66Z" />
			<path fill="var(--blue)" d="M216 44 222 60 238 66 222 72 216 88 210 72 194 66 210 60Z" />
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
	Astering
</span>

<style>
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
		font: 820 1.27rem/1 var(--display);
		letter-spacing: -0.055em;
	}
</style>
