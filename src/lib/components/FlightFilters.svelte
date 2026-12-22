<script lang="ts">
	import { SUPPORTED_CURRENCIES, type SupportedCurrency } from '$lib/stores/preferences.svelte';
	import { formatMoney } from '$lib/utils/currency';

	let {
		maxPrice = null,
		maxStops = null,
		allowSameDayArrival = false,
		allowSameDayReturn = false,
		currency = 'USD',
		onChange
	}: {
		maxPrice?: number | null;
		maxStops?: 0 | 1 | null;
		allowSameDayArrival?: boolean;
		allowSameDayReturn?: boolean;
		currency?: SupportedCurrency;
		onChange: (partial: {
			maxPrice?: number | null;
			maxStops?: 0 | 1 | null;
			allowSameDayArrival?: boolean;
			allowSameDayReturn?: boolean;
			currency?: SupportedCurrency;
		}) => void;
	} = $props();

	const uid = $props.id();

	const STOP_OPTIONS: { value: 0 | 1 | null; label: string }[] = [
		{ value: null, label: 'ANY' },
		{ value: 1, label: '≤ 1 STOP' },
		{ value: 0, label: 'NONSTOP' }
	];

	function handleBudgetInput(raw: string) {
		const trimmed = raw.trim();
		if (!trimmed) {
			onChange({ maxPrice: null });
			return;
		}
		const num = Number(trimmed);
		if (!Number.isFinite(num) || num <= 0) {
			onChange({ maxPrice: null });
			return;
		}
		onChange({ maxPrice: Math.round(num) });
	}
</script>

<div class="space-y-3">
	<!-- Max Budget & Currency -->
	<div class="flex flex-wrap items-end gap-3">
		<div class="min-w-[160px] flex-1">
			<div class="mb-1.5 flex items-baseline justify-between gap-2">
				<label
					for="{uid}-max-budget"
					class="font-mono text-[10px] tracking-widest text-airline-amber uppercase"
				>
					MAX BUDGET
				</label>
				{#if maxPrice !== null && maxPrice > 0}
					<button
						type="button"
						onclick={() => onChange({ maxPrice: null })}
						class="cursor-pointer font-mono text-[9px] tracking-widest text-slate-400 uppercase transition-colors hover:text-airline-amber"
					>
						NO LIMIT
					</button>
				{:else}
					<span class="font-mono text-[10px] text-slate-400">NO LIMIT</span>
				{/if}
			</div>
			<div class="flex items-center gap-2">
				<input
					id="{uid}-max-budget"
					type="number"
					min="0"
					step="25"
					placeholder="No limit"
					value={maxPrice ?? ''}
					oninput={(e) => handleBudgetInput(e.currentTarget.value)}
					class="w-full rounded-lg border border-airline-slate bg-airline-midnight px-3 py-1.5 font-mono text-sm text-white transition-colors placeholder:text-slate-500 focus:border-airline-amber focus:outline-none"
				/>
				{#if maxPrice !== null && maxPrice > 0}
					<span class="shrink-0 font-mono text-[10px] text-slate-400">
						{formatMoney(maxPrice, currency)}
					</span>
				{/if}
			</div>
		</div>

		<div class="shrink-0">
			<label
				for="{uid}-currency"
				class="mb-1.5 block font-mono text-[10px] tracking-widest text-airline-amber uppercase"
			>
				CURRENCY
			</label>
			<select
				id="{uid}-currency"
				value={currency}
				onchange={(e) => onChange({ currency: e.currentTarget.value as SupportedCurrency })}
				class="cursor-pointer rounded-lg border border-airline-slate bg-airline-midnight px-2.5 py-1.5 font-mono text-sm text-white transition-colors focus:border-airline-amber focus:outline-none"
			>
				{#each SUPPORTED_CURRENCIES as code (code)}
					<option value={code}>{code}</option>
				{/each}
			</select>
		</div>
	</div>

	<!-- Stops -->
	<div>
		<p class="mb-1.5 font-mono text-[10px] tracking-widest text-airline-amber uppercase">STOPS</p>
		<div
			role="group"
			aria-label="Maximum flight stops"
			class="inline-flex rounded-lg border border-airline-slate/40 bg-airline-midnight p-0.5"
		>
			{#each STOP_OPTIONS as opt (opt.label)}
				<button
					type="button"
					aria-pressed={maxStops === opt.value}
					onclick={() => onChange({ maxStops: opt.value })}
					class="cursor-pointer rounded-md px-3 py-1 font-mono text-[10px] font-semibold tracking-wider transition-all
						{maxStops === opt.value
						? 'bg-airline-amber text-airline-midnight shadow-sm'
						: 'text-slate-400 hover:text-white'}"
				>
					{opt.label}
				</button>
			{/each}
		</div>
	</div>

	<!-- Allow Same-Day Arrival -->
	<div>
		<label class="group flex cursor-pointer items-center gap-2.5">
			<div class="relative flex items-center">
				<input
					type="checkbox"
					checked={allowSameDayArrival}
					onchange={(e) => onChange({ allowSameDayArrival: e.currentTarget.checked })}
					class="peer sr-only"
				/>
				<div
					class="h-5 w-9 rounded-full bg-airline-slate transition-colors peer-checked:bg-airline-amber"
				></div>
				<div
					class="absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform peer-checked:translate-x-4"
				></div>
			</div>
			<div>
				<span class="font-mono text-[10px] tracking-widest text-airline-amber uppercase">
					ALLOW SAME-DAY ARRIVAL
				</span>
				<p class="text-[10px] text-slate-500">
					Check morning flights landing on day 1 before your first event
				</p>
			</div>
		</label>
	</div>

	<!-- Allow Same-Day Return -->
	<div>
		<label class="group flex cursor-pointer items-center gap-2.5">
			<div class="relative flex items-center">
				<input
					type="checkbox"
					checked={allowSameDayReturn}
					onchange={(e) => onChange({ allowSameDayReturn: e.currentTarget.checked })}
					class="peer sr-only"
				/>
				<div
					class="h-5 w-9 rounded-full bg-airline-slate transition-colors peer-checked:bg-airline-amber"
				></div>
				<div
					class="absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform peer-checked:translate-x-4"
				></div>
			</div>
			<div>
				<span class="font-mono text-[10px] tracking-widest text-airline-amber uppercase">
					ALLOW SAME-DAY RETURN
				</span>
				<p class="text-[10px] text-slate-500">Return evening of last day if schedule ends early</p>
			</div>
		</label>
	</div>
</div>
