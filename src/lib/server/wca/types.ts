/**
 * TypeScript interfaces matching the WCA API v0 response shapes.
 * Source: https://www.worldcubeassociation.org/api/v0
 */

/** Competition from /api/v0/competitions, without the delegate and organizer profiles. */
export interface WCACompetition {
	id: string;
	name: string;
	short_name: string;
	short_display_name: string;
	start_date: string;
	end_date: string;
	registration_open: string;
	registration_close: string;
	announced_at: string;
	cancelled_at: string | null;
	results_posted_at: string | null;
	competitor_limit: number;
	venue: string;
	venue_address: string;
	venue_details: string;
	city: string;
	country_iso2: string;
	latitude_degrees: number;
	longitude_degrees: number;
	url: string;
	website: string;
	event_ids: string[];
	date_range: string;
	time_until_registration: string;
	class: 'competition';
}

// ── WCIF Public Data Types ──────────────────────────────────────────

export interface WCIFRegistrationInfo {
	openTime: string;
	closeTime: string;
	baseEntryFee: number;
	currencyCode: string;
	onTheSpotRegistration: boolean;
	useWcaRegistration: boolean;
}

export interface WCIFActivity {
	id: number;
	name: string;
	activityCode: string;
	startTime: string;
	endTime: string;
	childActivities: WCIFActivity[];
}

export interface WCIFRoom {
	id: number;
	name: string;
	activities: WCIFActivity[];
}

export interface WCIFVenue {
	id: number;
	name: string;
	latitudeMicrodegrees: number;
	longitudeMicrodegrees: number;
	countryIso2: string;
	timezone: string;
	rooms: WCIFRoom[];
}

export interface WCIFSchedule {
	startDate: string;
	numberOfDays: number;
	venues: WCIFVenue[];
}

/** Trimmed WCIF public data — only the fields CubeTrip needs. */
export interface WCIFPublicData {
	id: string;
	name: string;
	competitorLimit: number | null;
	competitorCount: number;
	registrationInfo: WCIFRegistrationInfo;
	schedule: WCIFSchedule;
	/** When WCA sent this (epoch ms). Missing in records cached by older versions. */
	fetchedAt?: number;
}

// ── Enriched Competition (WCA + WCIF merged) ───────────────────────

export type RegistrationStatus = 'open' | 'waitlist' | 'on-the-spot' | 'not-open-yet' | 'closed';

/** WCA's own word on a competition's registration. It says nothing about on-the-spot entries. */
export interface RegistrationAnswer {
	status: Exclude<RegistrationStatus, 'on-the-spot'>;
	/** When WCA sent this (epoch ms). */
	fetchedAt: number;
}

export interface EventScheduleRound {
	activityCode: string;
	name: string;
	startTime: string;
	endTime: string;
}

export interface EventScheduleWindow {
	eventId: string;
	round1StartTime: string;
	firstStartTime: string;
	lastEndTime: string;
	rounds: EventScheduleRound[];
}

export interface EnrichedWCIF {
	onTheSpotRegistration: boolean;
	competitorLimit: number | null;
	competitorCount: number;
	registrationStatus: RegistrationStatus;
	scheduleStartTime: string | null;
	scheduleEndTime: string | null;
	/**
	 * IANA timezone of the first venue (e.g. "America/Chicago"). Needed to
	 * compare the UTC schedule times above against naive venue-local flight
	 * arrival times.
	 */
	venueTimezone: string | null;
	baseEntryFee?: number | null;
	currencyCode?: string | null;
	eventSchedules?: Record<string, EventScheduleWindow>;
	/** When these details were read. Only set if they have expired and need checking again. */
	staleFrom?: string;
	/** When WCA sent these details (epoch ms). */
	fetchedAt?: number;
}

/** WCA competition enriched with WCIF data. wcif is null if WCIF fetch failed. */
export interface EnrichedCompetition extends WCACompetition {
	wcif: EnrichedWCIF | null;
	/** Read the status through getRegistrationStatus, which weighs this against `wcif`. */
	registrationAnswer?: RegistrationAnswer;
}
