import type {
	WCIFPublicData,
	WCIFActivity,
	EnrichedWCIF,
	EnrichedCompetition,
	RegistrationAnswer,
	RegistrationStatus,
	EventScheduleRound,
	EventScheduleWindow
} from '$lib/server/wca/types';
import { utcToVenueLocal } from './dates';

const EVENT_ROUND_CODE_RE = /^([a-z0-9]+)-r(\d+)/;
const LOCAL_ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/;

function compareIsoTimes(a: string, b: string): number {
	const ta = Date.parse(a);
	const tb = Date.parse(b);
	if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) {
		return ta - tb;
	}
	return a < b ? -1 : a > b ? 1 : 0;
}

function cleanRoundName(name: string): string {
	return name.replace(/(?:,\s*|\s+[-–—]\s+|\s+)(?:Group|Attempt)\s+[A-Za-z0-9]+.*$/i, '').trim();
}

export function collectActivities(activities: WCIFActivity[]): WCIFActivity[] {
	const all: WCIFActivity[] = [];
	for (const a of activities) {
		all.push(a);
		if (a.childActivities.length > 0) {
			all.push(...collectActivities(a.childActivities));
		}
	}
	return all;
}

export function computeScheduleTimes(wcif: WCIFPublicData): {
	start: string | null;
	end: string | null;
} {
	const allActivities = wcif.schedule.venues.flatMap((v) =>
		v.rooms.flatMap((r) => collectActivities(r.activities))
	);

	if (allActivities.length === 0) return { start: null, end: null };

	let earliest = allActivities[0].startTime;
	let latest = allActivities[0].endTime;

	for (const a of allActivities) {
		if (a.startTime < earliest) earliest = a.startTime;
		if (a.endTime > latest) latest = a.endTime;
	}

	return { start: earliest, end: latest };
}

function statusFromDates(
	cancelledAt: string | null,
	openTime: string,
	closeTime: string
): 'not-open-yet' | 'open' | 'closed' {
	if (cancelledAt !== null) return 'closed';

	const now = new Date();
	const open = new Date(openTime);
	if (now >= open && now <= new Date(closeTime)) return 'open';
	return now < open ? 'not-open-yet' : 'closed';
}

export function computeRegistrationStatus(
	cancelledAt: string | null,
	wcif: WCIFPublicData
): RegistrationStatus {
	const { openTime, closeTime, onTheSpotRegistration } = wcif.registrationInfo;
	const byDate = statusFromDates(cancelledAt, openTime, closeTime);

	if (byDate === 'open') {
		const full = wcif.competitorLimit !== null && wcif.competitorCount >= wcif.competitorLimit;
		return full ? 'waitlist' : 'open';
	}
	if (byDate === 'closed' && cancelledAt === null && onTheSpotRegistration) return 'on-the-spot';
	return byDate;
}

// WCA keeps its answers this long, so one can be that old when we get it.
const WCA_ANSWER_MAX_AGE_MS = 5 * 60 * 1000;

function isNewerThan(wcif: EnrichedWCIF, answer: RegistrationAnswer): boolean {
	// WCA's "full" includes paid registrations that aren't accepted yet, which the details
	// don't count. So their "open" only overrules it once they are newer beyond doubt.
	const notCounted = answer.status === 'waitlist' && wcif.registrationStatus === 'open';
	const newerFrom = answer.fetchedAt + (notCounted ? WCA_ANSWER_MAX_AGE_MS : 0);
	return (wcif.fetchedAt ?? 0) > newerFrom;
}

/**
 * A competition's status from everything known about it. The newest answer from WCA counts:
 * its details (`wcif`) or its status alone (`registrationAnswer`).
 *
 * Until either loads, the dates in WCA's list decide. The list can't tell open from full, so
 * that is `open-unchecked`. Only details mention on-the-spot registration, so a `closed`
 * competition can still become `on-the-spot`.
 */
export function getRegistrationStatus(
	comp: Pick<
		EnrichedCompetition,
		'wcif' | 'registrationAnswer' | 'cancelled_at' | 'registration_open' | 'registration_close'
	>
): RegistrationStatus | 'open-unchecked' {
	const { wcif, registrationAnswer } = comp;
	// WCA's answer leaves out cancellations.
	const answer = comp.cancelled_at === null ? registrationAnswer : undefined;
	if (wcif && (!answer || isNewerThan(wcif, answer))) return wcif.registrationStatus;

	const byDate = statusFromDates(
		comp.cancelled_at,
		comp.registration_open,
		comp.registration_close
	);
	const fromList = byDate === 'open' ? 'open-unchecked' : byDate;
	if (!answer) return fromList;

	// Registration may have opened or closed since WCA worked this out.
	const endsAt = Date.parse(
		answer.status === 'not-open-yet' ? comp.registration_open : comp.registration_close
	);
	const ended = endsAt < Date.now() && endsAt > answer.fetchedAt - WCA_ANSWER_MAX_AGE_MS;
	const status = ended ? fromList : answer.status;
	return status === 'closed' && wcif?.onTheSpotRegistration ? 'on-the-spot' : status;
}

interface RoundAccumulator {
	activityCode: string;
	name: string;
	exactName?: string;
	startTime: string;
	endTime: string;
}

/**
 * Extract per-event round schedules from all WCIF venue/room activities.
 * Merges multi-group activities (e.g. `333-r1-g1`, `333-r1-g2`) into a single round
 * window using earliest start and latest end, then sorts rounds chronologically.
 */
export function computeEventSchedules(wcif: WCIFPublicData): Record<string, EventScheduleWindow> {
	const allActivities = wcif.schedule.venues.flatMap((v) =>
		v.rooms.flatMap((r) => collectActivities(r.activities))
	);

	const byEvent = new Map<string, Map<string, RoundAccumulator>>();

	for (const activity of allActivities) {
		if (!activity.activityCode || activity.activityCode.startsWith('other-')) continue;
		const match = EVENT_ROUND_CODE_RE.exec(activity.activityCode);
		if (!match) continue;

		const eventId = match[1];
		const roundNum = match[2];
		const roundCode = `${eventId}-r${roundNum}`;

		let roundsMap = byEvent.get(eventId);
		if (!roundsMap) {
			roundsMap = new Map();
			byEvent.set(eventId, roundsMap);
		}

		const cleaned = cleanRoundName(activity.name);
		const isExactRound = activity.activityCode === roundCode;
		const existing = roundsMap.get(roundCode);

		if (!existing) {
			roundsMap.set(roundCode, {
				activityCode: roundCode,
				name: cleaned || activity.name,
				exactName: isExactRound && cleaned ? cleaned : undefined,
				startTime: activity.startTime,
				endTime: activity.endTime
			});
		} else {
			if (compareIsoTimes(activity.startTime, existing.startTime) < 0) {
				existing.startTime = activity.startTime;
			}
			if (compareIsoTimes(activity.endTime, existing.endTime) > 0) {
				existing.endTime = activity.endTime;
			}
			if (isExactRound && cleaned) {
				existing.exactName = cleaned;
			}
		}
	}

	const schedules: Record<string, EventScheduleWindow> = {};
	for (const [eventId, roundsMap] of byEvent) {
		const rounds: EventScheduleRound[] = Array.from(roundsMap.values())
			.map((r) => ({
				activityCode: r.activityCode,
				name: r.exactName ?? r.name,
				startTime: r.startTime,
				endTime: r.endTime
			}))
			.sort(
				(a, b) =>
					compareIsoTimes(a.startTime, b.startTime) || a.activityCode.localeCompare(b.activityCode)
			);

		const firstStartTime = rounds[0].startTime;
		let lastEndTime = rounds[0].endTime;
		for (const r of rounds) {
			if (compareIsoTimes(r.endTime, lastEndTime) > 0) {
				lastEndTime = r.endTime;
			}
		}
		const round1 = rounds.find((r) => r.activityCode === `${eventId}-r1`);

		schedules[eventId] = {
			eventId,
			round1StartTime: round1 ? round1.startTime : firstStartTime,
			firstStartTime,
			lastEndTime,
			rounds
		};
	}

	return schedules;
}

/**
 * Enrich raw WCIF data into the shape the UI expects.
 * Shared by both server-side enrichment and client-side retry/refresh paths.
 */
export function enrichWCIF(cancelledAt: string | null, wcif: WCIFPublicData): EnrichedWCIF {
	const times = computeScheduleTimes(wcif);
	return {
		onTheSpotRegistration: wcif.registrationInfo.onTheSpotRegistration,
		competitorLimit: wcif.competitorLimit,
		competitorCount: wcif.competitorCount,
		registrationStatus: computeRegistrationStatus(cancelledAt, wcif),
		scheduleStartTime: times.start,
		scheduleEndTime: times.end,
		venueTimezone: wcif.schedule.venues[0]?.timezone ?? null,
		baseEntryFee: wcif.registrationInfo?.baseEntryFee ?? null,
		currencyCode: wcif.registrationInfo?.currencyCode ?? null,
		eventSchedules: computeEventSchedules(wcif),
		fetchedAt: wcif.fetchedAt
	};
}

/**
 * Add (or subtract) minutes from a naive venue-local ISO datetime string
 * ("YYYY-MM-DDTHH:MM:SS") using pure UTC calendar arithmetic so the host
 * machine's local timezone never introduces DST or offset shifts.
 */
export function addMinutesToLocal(localIso: string, minutes: number): string {
	if (!Number.isFinite(minutes)) return localIso;
	const match = LOCAL_ISO_RE.exec(localIso);
	if (!match) return localIso;

	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const hour = Number(match[4]);
	const minute = Number(match[5]);
	const second = Number(match[6] ?? '0');

	const ms = Date.UTC(year, month - 1, day, hour, minute, second) + Math.round(minutes * 60_000);
	return new Date(ms).toISOString().slice(0, 19);
}

/**
 * Compute the effective competition attendance window in both UTC and venue-local
 * time, optionally narrowed to a subset of `activeEventIds` and/or capped by a
 * `leaveEarlyLocal` cutoff.
 */
export function computeEffectiveWindow(
	comp: Pick<EnrichedCompetition, 'wcif'>,
	activeEventIds?: string[],
	leaveEarlyLocal?: string | null
): {
	startUtc: string | null;
	endUtc: string | null;
	startLocal: string | null;
	endLocal: string | null;
	activeEventIds: string[];
} {
	const schedules = comp.wcif?.eventSchedules;
	const matchedIds = Array.from(
		new Set((activeEventIds ?? []).filter((id) => Boolean(schedules?.[id])))
	);

	let startUtc: string | null = null;
	let endUtc: string | null = null;

	if (matchedIds.length > 0 && schedules) {
		for (const id of matchedIds) {
			const win = schedules[id];
			const eventStart = win.round1StartTime || win.firstStartTime;
			if (startUtc === null || compareIsoTimes(eventStart, startUtc) < 0) {
				startUtc = eventStart;
			}
			if (endUtc === null || compareIsoTimes(win.lastEndTime, endUtc) > 0) {
				endUtc = win.lastEndTime;
			}
		}
	} else {
		startUtc = comp.wcif?.scheduleStartTime ?? null;
		endUtc = comp.wcif?.scheduleEndTime ?? null;
	}

	const tz = comp.wcif?.venueTimezone;
	const startLocal = startUtc ? (tz ? utcToVenueLocal(startUtc, tz) : startUtc) : null;
	let endLocal = endUtc ? (tz ? utcToVenueLocal(endUtc, tz) : endUtc) : null;

	if (leaveEarlyLocal && (endLocal === null || leaveEarlyLocal < endLocal)) {
		endLocal = leaveEarlyLocal;
	}

	return {
		startUtc,
		endUtc,
		startLocal,
		endLocal,
		activeEventIds: matchedIds
	};
}

/**
 * Return the IDs of events whose Round 1 starts before `arrivalLocal + arrivalBufferMinutes`
 * in venue-local time (meaning arriving at that time with the buffer would miss Round 1).
 */
export function getMissedEvents(
	arrivalLocal: string,
	comp: Pick<EnrichedCompetition, 'wcif'>,
	activeEventIds?: string[],
	arrivalBufferMinutes = 0
): string[] {
	const schedules = comp.wcif?.eventSchedules;
	if (!arrivalLocal || !schedules) return [];

	const effectiveArrival = addMinutesToLocal(arrivalLocal, arrivalBufferMinutes);
	const tz = comp.wcif?.venueTimezone;
	const candidateIds =
		activeEventIds && activeEventIds.length > 0
			? Array.from(new Set(activeEventIds))
			: Object.keys(schedules).sort(
					(a, b) =>
						compareIsoTimes(schedules[a].round1StartTime, schedules[b].round1StartTime) ||
						a.localeCompare(b)
				);

	const missed: string[] = [];
	for (const eventId of candidateIds) {
		const win = schedules[eventId];
		if (!win) continue;
		const round1Local = tz ? utcToVenueLocal(win.round1StartTime, tz) : win.round1StartTime;
		if (effectiveArrival > round1Local) {
			missed.push(eventId);
		}
	}

	return missed;
}
