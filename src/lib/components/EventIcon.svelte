<script lang="ts">
	import { EVENT_NAMES } from '$lib/utils/events';

	let { eventId, class: className = '' }: { eventId: string; class?: string } = $props();

	const label = $derived(EVENT_NAMES[eventId] ?? eventId);
</script>

{#if eventId === 'fto'}
	<span
		class="inline-flex items-center justify-center {className}"
		title={label}
		aria-label={label}
	>
		<svg
			class="h-[1em] w-[1em]"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="1.8"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<polygon points="12,2 20.5,7 20.5,17 12,22 3.5,17 3.5,7" />
			<polygon points="12,2 20.5,17 3.5,17" fill="currentColor" fill-opacity="0.14" />
			<polygon points="12,17 16.25,9.5 7.75,9.5" />
		</svg>
	</span>
{:else}
	<span class="cubing-icon event-{eventId} {className}" title={label} aria-label={label}></span>
{/if}
