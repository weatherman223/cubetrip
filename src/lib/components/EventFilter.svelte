<script lang="ts">
	import { ALL_EVENT_IDS, EVENT_NAMES } from '$lib/utils/events';
	import type { EventMatchMode } from '$lib/stores/preferences.svelte';
	import EventIcon from './EventIcon.svelte';

	let {
		selectedEvents,
		onToggle,
		matchMode = 'any',
		onMatchModeChange
	}: {
		selectedEvents: Set<string>;
		onToggle: (eventId: string) => void;
		matchMode?: EventMatchMode;
		onMatchModeChange?: (mode: EventMatchMode) => void;
	} = $props();

	const hasSelection = $derived(selectedEvents.size > 0);
</script>

<div
	class="flex items-center gap-1.5 overflow-x-auto pb-1 md:flex-wrap md:overflow-visible md:pb-0"
>
	<span
		class="mr-1 shrink-0 cursor-help font-mono text-[10px] tracking-widest text-airline-slate-light uppercase"
		title="Events you plan to sign up for — filters comps & sets arrival/departure times"
	>
		MY EVENTS
	</span>

	{#each ALL_EVENT_IDS as eventId (eventId)}
		{@const isSelected = selectedEvents.has(eventId)}
		<button
			type="button"
			aria-pressed={isSelected}
			onclick={() => onToggle(eventId)}
			class="flex shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2 py-1.5 font-mono text-[10px] transition-all
				{isSelected
				? 'border-airline-amber bg-airline-amber text-airline-midnight shadow-sm shadow-airline-amber/20'
				: 'border-airline-slate/40 text-airline-slate-light hover:border-airline-slate-light hover:text-white'}"
			title={EVENT_NAMES[eventId]}
		>
			<EventIcon {eventId} class="text-xs" />
			<span class="tracking-wider">{EVENT_NAMES[eventId]}</span>
		</button>
	{/each}

	{#if onMatchModeChange && selectedEvents.size >= 2}
		<div
			role="group"
			aria-label="Event match mode"
			class="ml-1 inline-flex shrink-0 rounded-full border border-airline-slate/40 bg-airline-midnight p-0.5"
		>
			<button
				type="button"
				aria-pressed={matchMode === 'any'}
				onclick={() => onMatchModeChange('any')}
				title="Show competitions with ANY of the selected events"
				class="cursor-pointer rounded-full px-2 py-0.5 font-mono text-[9px] font-semibold tracking-wider transition-all
					{matchMode === 'any'
					? 'bg-airline-amber text-airline-midnight shadow-sm'
					: 'text-airline-slate-light hover:text-white'}"
			>
				ANY
			</button>
			<button
				type="button"
				aria-pressed={matchMode === 'all'}
				onclick={() => onMatchModeChange('all')}
				title="Show competitions with ALL of the selected events"
				class="cursor-pointer rounded-full px-2 py-0.5 font-mono text-[9px] font-semibold tracking-wider transition-all
					{matchMode === 'all'
					? 'bg-airline-amber text-airline-midnight shadow-sm'
					: 'text-airline-slate-light hover:text-white'}"
			>
				ALL
			</button>
		</div>
	{/if}

	{#if hasSelection}
		<button
			type="button"
			onclick={() => {
				for (const id of [...selectedEvents]) onToggle(id);
			}}
			class="ml-1 shrink-0 cursor-pointer rounded-full border border-airline-slate/40 px-2 py-0.5 font-mono text-[9px] tracking-wider text-airline-slate-light transition-colors hover:border-airline-cancelled/50 hover:text-airline-cancelled"
		>
			CLEAR
		</button>
	{/if}
</div>
