import type { FlightSegmentRef } from '$lib/server/flights/types';
import { isValidDate } from './validation';

const IATA_RE = /^[A-Z]{3}$/;
const AIRLINE_CODE_RE = /^[A-Z0-9]{2,3}$/;
const FLIGHT_NUMBER_RE = /^[A-Z0-9]{1,6}$/;
const MAX_SEGMENTS = 6;

/**
 * Serialize flight segment references into a compact URL query string value.
 */
export function serializeSegmentsParam(segments: FlightSegmentRef[]): string {
	return segments
		.map((s) => `${s.from}.${s.to}.${s.date}.${s.airline}.${s.flightNumber}`)
		.join(',');
}

/**
 * Parse and validate an `outboundSegments` query parameter into `FlightSegmentRef[]`.
 * Returns `null` if empty, too many segments, or any segment fails validation.
 */
export function parseSegmentsParam(raw: string): FlightSegmentRef[] | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;

	const parts = trimmed.split(',');
	if (parts.length === 0 || parts.length > MAX_SEGMENTS) return null;

	const segments: FlightSegmentRef[] = [];
	for (const part of parts) {
		const fields = part.split('.');
		if (fields.length !== 5) return null;

		const from = fields[0].toUpperCase();
		const to = fields[1].toUpperCase();
		const date = fields[2];
		const airline = fields[3].toUpperCase();
		const flightNumber = fields[4].toUpperCase();

		if (!IATA_RE.test(from) || !IATA_RE.test(to)) return null;
		if (!isValidDate(date)) return null;
		if (!AIRLINE_CODE_RE.test(airline)) return null;
		if (!FLIGHT_NUMBER_RE.test(flightNumber)) return null;

		segments.push({ from, to, date, airline, flightNumber });
	}

	return segments;
}
