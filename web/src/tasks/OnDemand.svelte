<script lang="ts" generics="T">
	import { createQuery, type CreateQueryOptions, type CreateQueryResult } from '@tanstack/svelte-query'
	import type { Snippet } from 'svelte'

	// Nest inside the picker. Closing it destroys the observer as well as its
	// request, while the shared cache remains available to other subscribers.
	let {
		options,
		children,
	}: { options: () => CreateQueryOptions<T>; children: Snippet<[CreateQueryResult<T>]> } = $props()
	const result = createQuery(() => options())
</script>

{@render children(result)}
