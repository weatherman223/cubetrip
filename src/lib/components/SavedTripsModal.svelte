<script lang="ts">
	import type { BookmarkedComp } from '$lib/stores/bookmarks.svelte';
	import { formatMoney } from '$lib/utils/currency';
	import EventIcon from './EventIcon.svelte';

	let {
		open = false,
		onClose,
		items = [],
		onRemove,
		onUpdateNote,
		onClear,
		onInspect = undefined
	}: {
		open?: boolean;
		onClose: () => void;
		items: BookmarkedComp[];
		onRemove: (id: string) => void;
		onUpdateNote: (id: string, note: string) => void;
		onClear: () => void;
		onInspect?: (comp: BookmarkedComp) => void;
	} = $props();

	let panelEl = $state<HTMLDivElement | undefined>(undefined);
	let lastTrigger: HTMLElement | null = null;
	let clearConfirmPending = $state(false);
	let clearConfirmTimer: ReturnType<typeof setTimeout> | undefined;

	// Draw a very long list in steps: the next one before the end of the last is reached.
	const STEP = 100;
	let shownCount = $state(STEP);

	function handleScroll(e: Event & { currentTarget: HTMLElement }) {
		const { scrollHeight, scrollTop, clientHeight } = e.currentTarget;
		if (scrollHeight - scrollTop < 3 * clientHeight && shownCount < items.length) {
			shownCount += STEP;
		}
	}

	$effect(() => {
		if (open) {
			shownCount = STEP;
			clearConfirmPending = false;
			clearTimeout(clearConfirmTimer);
			if (panelEl && !lastTrigger && document.activeElement instanceof HTMLElement) {
				lastTrigger = document.activeElement;
				panelEl.focus();
			}
		} else {
			clearConfirmPending = false;
			clearTimeout(clearConfirmTimer);
			if (lastTrigger) {
				lastTrigger.focus();
				lastTrigger = null;
			}
		}
		return () => {
			clearTimeout(clearConfirmTimer);
		};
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

	function handleClearClick() {
		if (clearConfirmPending) {
			clearTimeout(clearConfirmTimer);
			clearConfirmPending = false;
			onClear();
		} else {
			clearConfirmPending = true;
			clearConfirmTimer = setTimeout(() => {
				clearConfirmPending = false;
			}, 3000);
		}
	}

	function countryFlag(iso2: string): string {
		if (!iso2 || iso2.length !== 2) return '';
		return [...iso2.toUpperCase()]
			.map((c) => String.fromCodePoint(0x1f1e6 - 65 + c.charCodeAt(0)))
			.join('');
	}
</script>

{#if open}
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		class="fixed inset-0 z-[1000] flex items-center justify-center p-4"
		onmousedown={handleBackdrop}
		onkeydown={handleKeydown}
	>
		<div class="pointer-events-none absolute inset-0 bg-black/60 backdrop-blur-sm"></div>

		<div
			bind:this={panelEl}
			role="dialog"
			aria-modal="true"
			aria-labelledby="saved-trips-title"
			tabindex="-1"
			class="modal-enter relative flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-airline-slate/40 bg-airline-navy text-slate-100 shadow-2xl shadow-black/50 focus:outline-none"
		>
			<!-- Header -->
			<div
				class="flex items-center justify-between border-b border-airline-slate/30 bg-airline-midnight px-6 py-4"
			>
				<div>
					<div class="flex items-center gap-2">
						<p
							id="saved-trips-title"
							class="font-mono text-[10px] tracking-[0.3em] text-airline-amber uppercase"
						>
							★ SAVED TRIPS
						</p>
						<span
							class="rounded-full bg-airline-slate/40 px-2 py-0.5 font-mono text-[10px] text-slate-300"
						>
							{items.length}
						</span>
					</div>
					<p class="mt-0.5 text-xs text-slate-400">
						Shortlisted competitions, last-seen fares, and personal notes
					</p>
				</div>

				<div class="flex items-center gap-2">
					{#if items.length > 0}
						<button
							type="button"
							onclick={handleClearClick}
							class="cursor-pointer rounded-lg border px-2.5 py-1.5 font-mono text-[10px] tracking-wider uppercase transition-colors {clearConfirmPending
								? 'border-airline-cancelled bg-airline-cancelled/20 text-airline-cancelled'
								: 'border-airline-slate/40 text-slate-400 hover:border-airline-cancelled/50 hover:text-airline-cancelled'}"
						>
							{clearConfirmPending ? 'CONFIRM CLEAR?' : 'CLEAR ALL'}
						</button>
					{/if}
					<button
						type="button"
						onclick={onClose}
						aria-label="Close saved trips"
						class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-airline-slate/30 hover:text-white"
					>
						<span aria-hidden="true">✕</span>
					</button>
				</div>
			</div>

			<!-- Body -->
			<div class="flex-1 overflow-y-auto px-6 py-5" onscroll={handleScroll}>
				{#if items.length === 0}
					<div
						class="rounded-xl border border-dashed border-airline-slate/40 bg-airline-midnight/40 px-6 py-10 text-center"
					>
						<p class="text-2xl text-airline-amber/60" aria-hidden="true">☆</p>
						<p class="mt-2 font-mono text-xs tracking-wider text-slate-300 uppercase">
							NO SAVED TRIPS YET
						</p>
						<p class="mt-1 text-xs text-slate-400">
							Click the star on any competition card or drawer to shortlist it here.
						</p>
					</div>
				{:else}
					<div class="space-y-3">
						{#each items.slice(0, shownCount) as item (item.id)}
							<article
								class="rounded-xl border border-airline-slate/40 bg-airline-midnight/80 p-4 transition-colors hover:border-airline-slate/70"
							>
								<div class="flex flex-wrap items-start justify-between gap-3">
									<div class="min-w-0 flex-1">
										<div class="flex flex-wrap items-center gap-2">
											<span class="font-mono text-[10px] font-semibold text-airline-amber">
												{item.date_range}
											</span>
											<span class="text-xs text-slate-300">
												{countryFlag(item.country_iso2)}
												{item.city}
											</span>
										</div>
										<h3 class="mt-0.5 truncate text-base font-bold text-white">
											{item.name}
										</h3>

										{#if item.event_ids.length > 0}
											<div class="mt-2 flex flex-wrap gap-1.5 text-sm text-slate-300">
												{#each item.event_ids as eventId (eventId)}
													<EventIcon {eventId} />
												{/each}
											</div>
										{/if}
									</div>

									<div class="shrink-0 text-right">
										{#if item.lastPrice != null}
											<p class="font-mono text-base font-bold text-airline-amber">
												{formatMoney(item.lastPrice, item.lastCurrency ?? 'USD')}
											</p>
										{/if}
										{#if item.lastRoute}
											<p class="font-mono text-[10px] text-slate-400">{item.lastRoute}</p>
										{/if}
									</div>
								</div>

								<!-- Personal Note -->
								<div class="mt-3">
									<label class="block">
										<span class="mb-1 block font-mono text-[9px] text-slate-400 uppercase">
											PERSONAL NOTE
										</span>
										<textarea
											rows="2"
											value={item.note}
											placeholder="Hotel ideas, carpool notes, target events..."
											oninput={(e) =>
												onUpdateNote(item.id, (e.currentTarget as HTMLTextAreaElement).value)}
											class="w-full resize-y rounded-lg border border-airline-slate/40 bg-airline-navy px-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-airline-amber focus:outline-none"
										></textarea>
									</label>
								</div>

								<!-- Actions -->
								<div class="mt-3 flex flex-wrap items-center justify-between gap-2">
									<div class="flex items-center gap-2">
										{#if onInspect}
											<button
												type="button"
												onclick={() => onInspect(item)}
												class="cursor-pointer rounded-lg border border-airline-amber/50 bg-airline-amber/10 px-2.5 py-1 font-mono text-[10px] font-semibold tracking-wider text-airline-amber uppercase transition-colors hover:bg-airline-amber/20"
											>
												INSPECT →
											</button>
										{/if}
										{#if item.url?.startsWith('https://')}
											<a
												href={item.url}
												target="_blank"
												rel="noopener noreferrer external"
												class="rounded-lg border border-airline-slate/40 px-2.5 py-1 font-mono text-[10px] tracking-wider text-airline-sky transition-colors hover:border-airline-sky/60 hover:text-airline-sky-light"
											>
												WCA ↗
											</a>
										{/if}
									</div>

									<button
										type="button"
										onclick={() => onRemove(item.id)}
										aria-label="Remove {item.name} from saved trips"
										class="cursor-pointer rounded-lg px-2.5 py-1 font-mono text-[10px] tracking-wider text-slate-400 uppercase transition-colors hover:bg-airline-cancelled/15 hover:text-airline-cancelled"
									>
										REMOVE
									</button>
								</div>
							</article>
						{/each}
					</div>
				{/if}
			</div>
		</div>
	</div>
{/if}

<style>
	@keyframes modal-in {
		from {
			opacity: 0;
			transform: scale(0.96);
		}
		to {
			opacity: 1;
			transform: scale(1);
		}
	}
	.modal-enter {
		animation: modal-in 0.16s ease-out;
	}
</style>
