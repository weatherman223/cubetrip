<script lang="ts">
	let {
		open = false,
		onClose,
		onOpenSettings = undefined
	}: {
		open?: boolean;
		onClose: () => void;
		onOpenSettings?: () => void;
	} = $props();

	interface TutorialStep {
		number: number;
		tag: string;
		icon: string;
		title: string;
		summary: string;
		bullets: string[];
		tip: string;
	}

	const STEPS: TutorialStep[] = [
		{
			number: 1,
			tag: 'HOME BASE',
			icon: '🏠',
			title: 'Set Your Home Airport(s)',
			summary:
				'Pick your primary departure airport (for example LHR, DEN, or JFK). CubeTrip uses it to calculate driving distances and anchor primary flight fares.',
			bullets: [
				'Tap any suggested + IATA chip below your airport to search nearby metro airports too (like LGW/STN/LTN or EWR/LGA).',
				'Your primary airport always holds the main fare slot; secondaries appear as sky-blue "Cheaper from …" alternatives when they undercut it.'
			],
			tip: 'Driving distance is measured from whichever home airport is closest to the competition.'
		},
		{
			number: 2,
			tag: 'DATES & SAME-DAY FLIGHTS',
			icon: '✈',
			title: 'Pick Dates & Travel Filters',
			summary:
				'Use THIS WEEKEND, NEXT WEEKEND, NEXT 30 DAYS, or custom dates (up to 90 days), then open Travel & Flight Filters for finer control.',
			bullets: [
				'Enable ALLOW SAME-DAY ARRIVAL for short hops (like London → Europe) so morning flights landing before your first event are checked.',
				'Enable ALLOW SAME-DAY RETURN to fly home the evening of the final day when the schedule ends early enough.',
				'Filter by max budget, nonstop / ≤1 stop, currency, distance cap, and countries.'
			],
			tip: 'Same-day arrival and return default to OFF so multi-day trips stay safe until you opt in.'
		},
		{
			number: 3,
			tag: 'MY EVENTS',
			icon: '🧩',
			title: 'Choose the Events You Compete In',
			summary:
				'On the results bar, MY EVENTS lets you select the events you actually plan to register for — including FTO — with ANY or ALL matching.',
			bullets: [
				'CubeTrip reads each competition’s WCIF schedule and compares your flight arrival against YOUR earliest selected event, not an 8:00 AM event you are skipping.',
				'Toggle PARTIAL / CUSTOM SCHEDULE on or off to hide or inspect competitions where flights land after your Round 1 starts.'
			],
			tip: 'You can save default events in ⚙ SETTINGS so they pre-select automatically on every search.'
		},
		{
			number: 4,
			tag: 'PER-COMP CUSTOMIZATION',
			icon: '🗓',
			title: 'Unpick Events & Set Leave Early',
			summary:
				'Every competition card lets you tailor your trip without changing your global search filters.',
			bullets: [
				'Click any event icon directly on a card to skip or re-add it for that competition, then hit ↻ RE-SEARCH FLIGHTS if your arrival day changed.',
				'Click FLIGHTS & SCHEDULE on any card (or map pin) to compare all scraped outbound itineraries, set a Leave Early time, and check catchable one-way return flight times.'
			],
			tip: 'WCA PAGE ↗ opens the official World Cube Association competition page in a new tab.'
		},
		{
			number: 5,
			tag: 'BUFFERS, MAP & SHORTLIST',
			icon: '★',
			title: 'Tune Buffers, Explore the Map & Save Trips',
			summary:
				'Fine-tune your travel margins and compare candidates side-by-side before registering.',
			bullets: [
				'In ⚙ SETTINGS, adjust your Driveable Radius, Max Days Early (1 = auto-widen only when late; 2–7 = cheapest in window), Arrival Buffer (default 90 min), and Departure Buffer (default 120 min).',
				'Switch to MAP view to explore clustered competitions worldwide and inspect deals from any marker.',
				'Click ★ on any card, drawer, or map pin to save trips to your ★ SAVED shortlist with personal notes.'
			],
			tip: 'All preferences and bookmarks stay private in your browser’s localStorage — no account required.'
		}
	];

	let currentStep = $state(0);
	let panelEl = $state<HTMLDivElement | undefined>(undefined);
	let lastTrigger: HTMLElement | null = null;

	const step = $derived(STEPS[currentStep]);
	const isFirst = $derived(currentStep === 0);
	const isLast = $derived(currentStep === STEPS.length - 1);

	$effect(() => {
		if (open) {
			currentStep = 0;
			if (panelEl && !lastTrigger && document.activeElement instanceof HTMLElement) {
				lastTrigger = document.activeElement;
				panelEl.focus();
			}
		} else if (lastTrigger) {
			lastTrigger.focus();
			lastTrigger = null;
		}
	});

	const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

	function handleBackdrop(e: MouseEvent) {
		if (e.target === e.currentTarget) onClose();
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			onClose();
			return;
		}
		if (e.key === 'ArrowRight' && !isLast) {
			currentStep++;
			return;
		}
		if (e.key === 'ArrowLeft' && !isFirst) {
			currentStep--;
			return;
		}

		if (e.key === 'Tab' && panelEl) {
			const focusable = [...panelEl.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
				(el) => !el.hasAttribute('disabled') && el.offsetParent !== null
			);
			if (focusable.length === 0) return;

			const first = focusable[0];
			const last = focusable[focusable.length - 1];

			if (e.shiftKey && document.activeElement === first) {
				e.preventDefault();
				last.focus();
			} else if (!e.shiftKey && document.activeElement === last) {
				e.preventDefault();
				first.focus();
			}
		}
	}
</script>

{#if open}
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		class="fixed inset-0 z-[1050] flex items-center justify-center p-4"
		onmousedown={handleBackdrop}
		onkeydown={handleKeydown}
	>
		<div class="pointer-events-none absolute inset-0 bg-black/65 backdrop-blur-sm"></div>

		<div
			bind:this={panelEl}
			role="dialog"
			aria-modal="true"
			aria-labelledby="tutorial-title"
			tabindex="-1"
			class="modal-enter relative w-full max-w-lg overflow-hidden rounded-2xl border border-airline-slate/50 bg-airline-navy shadow-2xl shadow-black/60 focus:outline-none"
		>
			<!-- Header -->
			<div
				class="flex items-center justify-between border-b border-airline-slate/30 bg-airline-midnight px-6 py-4"
			>
				<div>
					<p
						id="tutorial-title"
						class="font-mono text-[10px] tracking-[0.3em] text-airline-amber uppercase"
					>
						CUBETRIP WALKTHROUGH · STEP {step.number} OF {STEPS.length}
					</p>
					<p class="mt-0.5 text-xs text-slate-400">
						How to set up &amp; get the most out of CubeTrip
					</p>
				</div>
				<button
					type="button"
					onclick={onClose}
					aria-label="Close tutorial"
					class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-airline-slate/30 hover:text-white"
				>
					<span aria-hidden="true">✕</span>
				</button>
			</div>

			<!-- Step progress bar / clickable pills -->
			<div
				class="flex items-center gap-1.5 border-b border-airline-slate/20 bg-airline-midnight/50 px-6 py-2.5"
			>
				{#each STEPS as s, idx (s.number)}
					<button
						type="button"
						onclick={() => (currentStep = idx)}
						aria-label={`Go to step ${s.number}: ${s.title}`}
						aria-current={idx === currentStep ? 'step' : undefined}
						class="flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-md py-1 font-mono text-[10px] font-semibold transition-all
							{idx === currentStep
							? 'bg-airline-amber text-airline-midnight shadow-sm'
							: idx < currentStep
								? 'bg-airline-slate/40 text-airline-amber hover:bg-airline-slate/60'
								: 'bg-airline-midnight text-slate-400 hover:text-white'}"
					>
						<span>{s.number}</span>
					</button>
				{/each}
			</div>

			<!-- Body -->
			<div class="max-h-[60vh] space-y-4 overflow-y-auto px-6 py-5">
				<div class="flex items-start gap-3">
					<div
						class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-airline-amber/30 bg-airline-amber/10 text-xl"
						aria-hidden="true"
					>
						{step.icon}
					</div>
					<div>
						<p class="font-mono text-[10px] tracking-widest text-airline-sky uppercase">
							{step.tag}
						</p>
						<h2 class="mt-0.5 text-lg font-bold text-white">{step.title}</h2>
					</div>
				</div>

				<p class="text-sm leading-relaxed text-slate-300">{step.summary}</p>

				<ul class="space-y-2">
					{#each step.bullets as bullet (bullet)}
						<li
							class="flex items-start gap-2.5 rounded-lg border border-airline-slate/30 bg-airline-midnight/60 px-3 py-2 text-xs leading-relaxed text-slate-300"
						>
							<span class="mt-0.5 font-mono text-airline-amber" aria-hidden="true">▸</span>
							<span>{bullet}</span>
						</li>
					{/each}
				</ul>

				<div
					class="flex items-start gap-2 rounded-lg border border-airline-sky/30 bg-airline-sky/5 px-3 py-2"
				>
					<span class="font-mono text-xs text-airline-sky" aria-hidden="true">ⓘ</span>
					<p class="font-mono text-[10px] leading-relaxed text-airline-slate-light">
						<span class="font-semibold text-airline-sky">Tip:</span>
						{step.tip}
					</p>
				</div>
			</div>

			<!-- Footer -->
			<div
				class="flex flex-wrap items-center justify-between gap-2 border-t border-airline-slate/30 bg-airline-midnight/60 px-6 py-4"
			>
				<button
					type="button"
					onclick={() => (currentStep = Math.max(0, currentStep - 1))}
					disabled={isFirst}
					class="cursor-pointer rounded-lg border border-airline-slate/50 px-4 py-2 font-mono text-xs font-semibold tracking-wider text-slate-300 uppercase transition-colors hover:border-airline-amber/50 hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
				>
					← BACK
				</button>

				<div class="flex items-center gap-2">
					{#if isLast && onOpenSettings}
						<button
							type="button"
							onclick={() => {
								onClose();
								onOpenSettings();
							}}
							class="cursor-pointer rounded-lg border border-airline-sky/50 bg-airline-sky/10 px-3.5 py-2 font-mono text-xs font-semibold tracking-wider text-airline-sky uppercase transition-colors hover:bg-airline-sky/20"
						>
							⚙ OPEN SETTINGS
						</button>
					{/if}
					{#if isLast}
						<button
							type="button"
							onclick={onClose}
							class="cursor-pointer rounded-lg bg-airline-amber px-5 py-2 font-mono text-xs font-bold tracking-wider text-airline-midnight uppercase transition-colors hover:bg-airline-amber-light"
						>
							DONE ✓
						</button>
					{:else}
						<button
							type="button"
							onclick={() => (currentStep = Math.min(STEPS.length - 1, currentStep + 1))}
							class="cursor-pointer rounded-lg bg-airline-amber px-5 py-2 font-mono text-xs font-bold tracking-wider text-airline-midnight uppercase transition-colors hover:bg-airline-amber-light"
						>
							NEXT →
						</button>
					{/if}
				</div>
			</div>
		</div>
	</div>
{/if}

<style>
	@keyframes modal-in {
		from {
			opacity: 0;
			transform: translateY(12px) scale(0.97);
		}
		to {
			opacity: 1;
			transform: translateY(0) scale(1);
		}
	}
	.modal-enter {
		animation: modal-in 0.25s ease-out;
	}
</style>
