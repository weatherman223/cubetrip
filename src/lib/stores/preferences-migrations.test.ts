import { describe, it, expect } from 'vitest';
import { migratePrefs, PREFS_SCHEMA_VERSION } from './preferences-migrations';

describe('preferences migrations', () => {
	it('sets schemaVersion on a v0 blob with no schemaVersion field', () => {
		const result = migratePrefs({ driveableRadius: 300, unit: 'miles' });
		expect(result.schemaVersion).toBe(PREFS_SCHEMA_VERSION);
	});

	it('does not re-run migrations on a blob already at current version', () => {
		const input = {
			schemaVersion: PREFS_SCHEMA_VERSION,
			homeAirport: 'JFK',
			homeLatitude: null,
			homeLongitude: null
		};
		const result = migratePrefs(input);
		// Already at v1, so the v0->v1 migration should NOT run.
		// homeAirport should remain untouched because the migration wasn't applied.
		expect(result.homeAirport).toBe('JFK');
		expect(result.schemaVersion).toBe(PREFS_SCHEMA_VERSION);
	});

	describe('v0 -> v1: homeAirport/coords atomicity', () => {
		it('preserves homeAirport when both coords are present', () => {
			const result = migratePrefs({
				homeAirport: 'LAX',
				homeLatitude: 33.9425,
				homeLongitude: -118.408
			});
			expect(result.homeAirport).toBe('LAX');
			expect(result.homeLatitude).toBe(33.9425);
			expect(result.homeLongitude).toBe(-118.408);
		});

		it('clears all three when homeLatitude is null', () => {
			const result = migratePrefs({
				homeAirport: 'LAX',
				homeLatitude: null,
				homeLongitude: -118.408
			});
			expect(result.homeAirport).toBeNull();
			expect(result.homeLatitude).toBeNull();
			expect(result.homeLongitude).toBeNull();
		});

		it('clears all three when homeLongitude is null', () => {
			const result = migratePrefs({
				homeAirport: 'LAX',
				homeLatitude: 33.9425,
				homeLongitude: null
			});
			expect(result.homeAirport).toBeNull();
			expect(result.homeLatitude).toBeNull();
			expect(result.homeLongitude).toBeNull();
		});

		it('clears all three when both coords are null', () => {
			const result = migratePrefs({
				homeAirport: 'LAX',
				homeLatitude: null,
				homeLongitude: null
			});
			expect(result.homeAirport).toBeNull();
			expect(result.homeLatitude).toBeNull();
			expect(result.homeLongitude).toBeNull();
		});

		it('clears all three when coords are missing entirely (undefined)', () => {
			const result = migratePrefs({ homeAirport: 'LAX' });
			expect(result.homeAirport).toBeNull();
			expect(result.homeLatitude).toBeNull();
			expect(result.homeLongitude).toBeNull();
		});

		it('leaves null homeAirport alone', () => {
			const result = migratePrefs({ homeAirport: null });
			expect(result.homeAirport).toBeNull();
		});

		it('leaves absent homeAirport alone', () => {
			const result = migratePrefs({ unit: 'km' });
			expect(result.homeAirport).toBeUndefined();
		});
	});

	it('preserves extra fields through migration', () => {
		const result = migratePrefs({
			homeAirport: null,
			customField: 'keep-me',
			nested: { a: 1 }
		});
		expect(result.customField).toBe('keep-me');
		expect(result.nested).toEqual({ a: 1 });
	});

	describe('v2 -> v3: maxDistanceKm + allowedCountries defaults', () => {
		it('defaults maxDistanceKm to MAX_DISTANCE_KM (~half equator) when missing', () => {
			const result = migratePrefs({ schemaVersion: 2 });
			expect(result.maxDistanceKm).toBe(20037);
		});

		it('defaults allowedCountries to empty array when missing', () => {
			const result = migratePrefs({ schemaVersion: 2 });
			expect(result.allowedCountries).toEqual([]);
		});

		it('preserves a valid existing maxDistanceKm', () => {
			const result = migratePrefs({ schemaVersion: 2, maxDistanceKm: 5000 });
			expect(result.maxDistanceKm).toBe(5000);
		});

		it('preserves an existing allowedCountries array (even non-empty)', () => {
			const result = migratePrefs({ schemaVersion: 2, allowedCountries: ['US', 'CA'] });
			expect(result.allowedCountries).toEqual(['US', 'CA']);
		});

		it('replaces a non-array allowedCountries with []', () => {
			const result = migratePrefs({ schemaVersion: 2, allowedCountries: 'US' });
			expect(result.allowedCountries).toEqual([]);
		});

		it('replaces a zero/negative maxDistanceKm with the default', () => {
			const r1 = migratePrefs({ schemaVersion: 2, maxDistanceKm: 0 });
			expect(r1.maxDistanceKm).toBe(20037);
			const r2 = migratePrefs({ schemaVersion: 2, maxDistanceKm: -100 });
			expect(r2.maxDistanceKm).toBe(20037);
		});
	});

	describe('v3 -> v4: currency, flight filters, eventMatchMode, and travel buffers', () => {
		it('sets all v4 defaults when migrating from v3 with none of the new fields', () => {
			const result = migratePrefs({ schemaVersion: 3 });
			expect(result.schemaVersion).toBe(PREFS_SCHEMA_VERSION);
			expect(result.currency).toBe('USD');
			expect(result.maxPrice).toBeNull();
			expect(result.maxStops).toBeNull();
			expect(result.eventMatchMode).toBe('any');
			expect(result.allowSameDayReturn).toBe(false);
			expect(result.allowSameDayArrival).toBe(false);
			expect(result.arrivalBufferMinutes).toBe(90);
			expect(result.departureBufferMinutes).toBe(120);
		});

		it('validates currency against supported codes and defaults invalid values to USD', () => {
			for (const code of ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY']) {
				expect(migratePrefs({ schemaVersion: 3, currency: code }).currency).toBe(code);
			}
			for (const bad of ['XYZ', 'usd', 'BTC', '', null, 123]) {
				expect(migratePrefs({ schemaVersion: 3, currency: bad }).currency).toBe('USD');
			}
		});

		it('validates maxPrice as a finite number > 0 or null', () => {
			expect(migratePrefs({ schemaVersion: 3, maxPrice: 450 }).maxPrice).toBe(450);
			expect(migratePrefs({ schemaVersion: 3, maxPrice: 0.01 }).maxPrice).toBe(0.01);
			for (const bad of [0, -50, Number.NaN, Infinity, -Infinity, '300', null, undefined]) {
				expect(migratePrefs({ schemaVersion: 3, maxPrice: bad }).maxPrice).toBeNull();
			}
		});

		it('validates maxStops as 0, 1, or null', () => {
			expect(migratePrefs({ schemaVersion: 3, maxStops: 0 }).maxStops).toBe(0);
			expect(migratePrefs({ schemaVersion: 3, maxStops: 1 }).maxStops).toBe(1);
			for (const bad of [2, -1, 0.5, '0', '1', Number.NaN, null, undefined]) {
				expect(migratePrefs({ schemaVersion: 3, maxStops: bad }).maxStops).toBeNull();
			}
		});

		it('validates eventMatchMode as any or all, defaulting to any', () => {
			expect(migratePrefs({ schemaVersion: 3, eventMatchMode: 'any' }).eventMatchMode).toBe('any');
			expect(migratePrefs({ schemaVersion: 3, eventMatchMode: 'all' }).eventMatchMode).toBe('all');
			for (const bad of ['ALL', 'none', 1, null, undefined]) {
				expect(migratePrefs({ schemaVersion: 3, eventMatchMode: bad }).eventMatchMode).toBe('any');
			}
		});

		it('validates allowSameDayReturn as boolean, defaulting to false', () => {
			expect(migratePrefs({ schemaVersion: 3, allowSameDayReturn: true }).allowSameDayReturn).toBe(
				true
			);
			expect(migratePrefs({ schemaVersion: 3, allowSameDayReturn: false }).allowSameDayReturn).toBe(
				false
			);
			for (const bad of ['true', 1, null, undefined]) {
				expect(migratePrefs({ schemaVersion: 3, allowSameDayReturn: bad }).allowSameDayReturn).toBe(
					false
				);
			}
		});

		it('clamps and rounds arrivalBufferMinutes and departureBufferMinutes to 0..360', () => {
			const clampedLow = migratePrefs({
				schemaVersion: 3,
				arrivalBufferMinutes: -30,
				departureBufferMinutes: -0.2
			});
			expect(clampedLow.arrivalBufferMinutes).toBe(0);
			expect(Object.is(clampedLow.departureBufferMinutes, -0)).toBe(false);
			expect(clampedLow.departureBufferMinutes).toBe(0);

			const clampedHigh = migratePrefs({
				schemaVersion: 3,
				arrivalBufferMinutes: 500,
				departureBufferMinutes: 360.9
			});
			expect(clampedHigh.arrivalBufferMinutes).toBe(360);
			expect(clampedHigh.departureBufferMinutes).toBe(360);

			const rounded = migratePrefs({
				schemaVersion: 3,
				arrivalBufferMinutes: 45.6,
				departureBufferMinutes: 105.4
			});
			expect(rounded.arrivalBufferMinutes).toBe(46);
			expect(rounded.departureBufferMinutes).toBe(105);

			const nonFinite = migratePrefs({
				schemaVersion: 3,
				arrivalBufferMinutes: Number.NaN,
				departureBufferMinutes: Infinity
			});
			expect(nonFinite.arrivalBufferMinutes).toBe(90);
			expect(nonFinite.departureBufferMinutes).toBe(120);
		});

		it('migrates a v0 blob all the way to v6 with all defaults applied', () => {
			const result = migratePrefs({
				unit: 'km',
				homeAirport: 'DEN',
				homeLatitude: 39.8,
				homeLongitude: -104.6
			});
			expect(result.schemaVersion).toBe(PREFS_SCHEMA_VERSION);
			expect(result.unit).toBe('km');
			expect(result.homeAirport).toBe('DEN');
			expect(result.maxDaysBeforeComp).toBe(3);
			expect(result.maxDistanceKm).toBe(20037);
			expect(result.allowedCountries).toEqual([]);
			expect(result.currency).toBe('USD');
			expect(result.maxPrice).toBeNull();
			expect(result.maxStops).toBeNull();
			expect(result.eventMatchMode).toBe('any');
			expect(result.allowSameDayArrival).toBe(false);
			expect(result.allowSameDayReturn).toBe(false);
			expect(result.hideWaitlist).toBe(false);
			expect(result.arrivalBufferMinutes).toBe(90);
			expect(result.departureBufferMinutes).toBe(120);
		});
	});

	describe('v4 -> v5: allowSameDayArrival', () => {
		it('defaults allowSameDayArrival to false when migrating from v4', () => {
			const result = migratePrefs({ schemaVersion: 4 });
			expect(result.schemaVersion).toBe(PREFS_SCHEMA_VERSION);
			expect(result.allowSameDayArrival).toBe(false);
			expect(result.hideWaitlist).toBe(false);
		});

		it('preserves valid boolean allowSameDayArrival and replaces non-boolean with false', () => {
			expect(
				migratePrefs({ schemaVersion: 4, allowSameDayArrival: true }).allowSameDayArrival
			).toBe(true);
			expect(
				migratePrefs({ schemaVersion: 4, allowSameDayArrival: false }).allowSameDayArrival
			).toBe(false);
			for (const bad of ['true', 1, null, undefined]) {
				expect(
					migratePrefs({ schemaVersion: 4, allowSameDayArrival: bad }).allowSameDayArrival
				).toBe(false);
			}
		});
	});

	describe('v5 -> v6: hideWaitlist', () => {
		it('defaults hideWaitlist to false when migrating from v5', () => {
			const result = migratePrefs({ schemaVersion: 5 });
			expect(result.schemaVersion).toBe(PREFS_SCHEMA_VERSION);
			expect(result.hideWaitlist).toBe(false);
		});

		it('preserves valid boolean hideWaitlist and replaces non-boolean with false', () => {
			expect(migratePrefs({ schemaVersion: 5, hideWaitlist: true }).hideWaitlist).toBe(true);
			expect(migratePrefs({ schemaVersion: 5, hideWaitlist: false }).hideWaitlist).toBe(false);
			for (const bad of ['true', 1, null, undefined]) {
				expect(migratePrefs({ schemaVersion: 5, hideWaitlist: bad }).hideWaitlist).toBe(false);
			}
		});
	});
});
