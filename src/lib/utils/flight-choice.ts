import type { EnrichedCompetition } from '$lib/server/wca/types';
import type { CompFlightData } from '$lib/types';
import { getRegistrationStatus } from './enrich-wcif';
import { computeTargetReturnDate, isFlightLate } from './flight-search';

/** What a flight choice depends on besides the fares: the picked events, buffers and so on. */
export type Schedule = NonNullable<Parameters<typeof computeTargetReturnDate>[1]> & {
	arrivalBufferMinutes?: number;
};

const remembered = new WeakMap<
	CompFlightData,
	{ wcif: EnrichedCompetition['wcif']; schedule: string; answer: boolean }
>();

/**
 * Whether a new search could choose other flights than `data`, because the event filter or
 * the competition's details have changed since. Whether an arrival is late depends on one
 * cut-off time, so while the last arrival in time and the first one too late still are, every
 * fare counts as it did, and a new search would end the same.
 */
export function isChoiceOutdated(
	data: CompFlightData,
	comp: Pick<EnrichedCompetition, 'start_date' | 'end_date' | 'wcif'>,
	schedule: Schedule
): boolean {
	const { decidingArrivals, returnDateUsed } = data;
	if (!decidingArrivals) return false;
	const key = JSON.stringify(schedule);
	const last = remembered.get(data);
	if (last && last.wcif === comp.wcif && last.schedule === key) return last.answer;

	const isLate = (arrivalTime: string) => isFlightLate({ arrivalTime }, comp, undefined, schedule);
	const { inTime, late } = decidingArrivals;
	const answer =
		returnDateUsed !== computeTargetReturnDate(comp, schedule) ||
		(inTime !== undefined && isLate(inTime)) ||
		(late !== undefined && !isLate(late));
	remembered.set(data, { wcif: comp.wcif, schedule: key, answer });
	return answer;
}

/**
 * Makes the last answer for `data` a no until the schedule or the details change again. For
 * when a search starts because of it: that can end without replacing `data`, and must not
 * start over for the same reason then.
 */
export function noteChoosingAgain(data: CompFlightData): void {
	const last = remembered.get(data);
	if (last) last.answer = false;
}

/**
 * Whether to search a competition again on its own, so that its card shows what a fresh
 * search would. Not after an edit on the card itself: that has a RE-SEARCH button.
 */
export function shouldChooseAgain(
	comp: EnrichedCompetition,
	data: CompFlightData | undefined,
	schedule: Schedule,
	{ isEdited, isDriveable, skipClosed }: Record<'isEdited' | 'isDriveable' | 'skipClosed', boolean>
): boolean {
	if (!data || isEdited || isDriveable) return false;
	if (skipClosed && getRegistrationStatus(comp) === 'closed') return false;
	return isChoiceOutdated(data, comp, schedule);
}

/**
 * What a card gets from such a search, and the status to show on it: none if its flights
 * stay the same. If lookups failed, e.g. offline, and nothing was found, the earlier fare
 * stays with a retry button, and the competition isn't searched again on its own.
 */
export function afterChoosingAgain(
	before: CompFlightData | undefined,
	result: CompFlightData
): { fares: CompFlightData; status: 'done' | 'error' | null } {
	const { failedAirports, failedLookups } = result;
	if (before?.primary && !result.primary && failedAirports) {
		const kept = { ...before, failedAirports, failedLookups, decidingArrivals: undefined };
		return { fares: kept, status: 'error' };
	}
	const [old, now] = [before, result].map((d) =>
		JSON.stringify([d?.primary, d?.cheaperAlt, d?.cheaperFromAlt])
	);
	if (old !== now) return { fares: result, status: 'done' };
	// Return flights loaded in the panel still belong to this outbound flight.
	const noFailures = { failedAirports: undefined, failedLookups: undefined };
	return { fares: { ...before, ...noFailures, ...result }, status: null };
}
