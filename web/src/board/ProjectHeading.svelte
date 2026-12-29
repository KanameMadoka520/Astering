<script lang="ts">
	import { ChevronDown } from '@lucide/svelte'
	import type { Project } from './types'

	let {
		project,
		masked,
		maskedTitle,
		actionLabel,
		accessLabel,
		showIndicator = false,
		open,
	}: {
		project: Project
		masked: boolean
		maskedTitle: string
		actionLabel?: string
		accessLabel?: string
		showIndicator?: boolean
		open: () => void
	} = $props()
	const headingId = $props.id()
	const identifierId = headingId + '-identifier'
	const accessId = headingId + '-access'
	let title = $derived(masked ? maskedTitle : project.title)
	let identifier = $derived(
		!masked && (project.id ?? 0) > 0 ? project.identifier?.trim() || '#' + project.id : '',
	)
	let access = $derived(masked ? undefined : accessLabel)
	let description = $derived(
		[identifier && identifierId, access && accessId].filter(Boolean).join(' ') || undefined,
	)
</script>

<h1 class="ba-project-heading" aria-labelledby={headingId}>
	<button
		class="ba-project"
		{title}
		aria-label={actionLabel}
		aria-labelledby={actionLabel ? undefined : headingId}
		aria-describedby={description}
		aria-haspopup={masked ? undefined : 'dialog'}
		disabled={masked}
		onclick={open}
	>
		<span class="ba-project-content">
			<span class="ba-project-line">
				<span class="ba-project-label" id={headingId}>{title}</span>
				{#if access}<span class="ba-access" id={accessId}>{access}</span>{/if}
			</span>
			{#if identifier}<span class="ba-project-code" id={identifierId}>{identifier}</span>{/if}
		</span>
		{#if showIndicator && !masked}<ChevronDown size={16} />{/if}
	</button>
</h1>
