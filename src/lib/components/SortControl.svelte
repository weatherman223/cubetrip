<script lang="ts">
	const SORT_OPTIONS = [
		{ value: 'cost', label: 'COST' },
		{ value: 'distance', label: 'DISTANCE' },
		{ value: 'date', label: 'DATE' },
		{ value: 'name', label: 'NAME' }
	] as const;

	let {
		currentSort,
		onSort,
		flightsLoading = false,
		newPriceCount = null
	}: {
		currentSort: string;
		onSort: (sort: string) => void;
		flightsLoading?: boolean;
		/** Prices not in the order yet, or null while the order follows by itself. */
		newPriceCount?: number | null;
	} = $props();

	let announcement = $state('');

	function updateOrder() {
		const s = newPriceCount === 1 ? '' : 's';
		if (newPriceCount) announcement = `Put ${newPriceCount} new price${s} in order`;
		onSort('cost');
	}
</script>

<div class="flex flex-wrap items-center gap-1.5">
	<span class="mr-1 font-mono text-[10px] tracking-widest text-airline-slate-light uppercase">
		SORT
	</span>
	{#each SORT_OPTIONS as opt (opt.value)}
		<button
			aria-pressed={currentSort === opt.value}
			onclick={() => onSort(opt.value)}
			class="cursor-pointer rounded-full border px-2.5 py-0.5 font-mono text-[10px] tracking-wider transition-all
				{currentSort === opt.value
				? 'border-airline-amber bg-airline-amber text-airline-midnight'
				: 'border-airline-slate/40 text-airline-slate-light hover:border-airline-slate-light hover:text-white'}"
		>
			{opt.label}
		</button>
	{/each}
	{#if currentSort === 'cost' && flightsLoading && newPriceCount !== null}
		<!-- Stays in place at 0, so that keyboard focus isn't lost when it is used -->
		<button
			type="button"
			aria-disabled={newPriceCount === 0}
			onclick={updateOrder}
			class="rounded-full border px-2.5 py-0.5 font-mono text-[10px] tracking-wider whitespace-nowrap transition-colors
				{newPriceCount === 0
				? 'border-airline-slate/40 text-airline-slate-light'
				: 'cursor-pointer border-airline-amber/60 bg-airline-amber/15 text-airline-amber hover:bg-airline-amber hover:text-airline-midnight'}"
		>
			<span aria-hidden="true">↻</span> UPDATE ORDER ({newPriceCount})
		</button>
		<span class="sr-only" role="status">{announcement}</span>
	{:else if currentSort === 'cost' && flightsLoading}
		<span class="ml-1 animate-pulse font-mono text-[9px] text-airline-slate-light"
			>(loading prices)</span
		>
	{/if}
</div>
