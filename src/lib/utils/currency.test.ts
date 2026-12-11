import { describe, it, expect } from 'vitest';
import { SUPPORTED_CURRENCIES, formatMoney, formatMinorCurrency } from './currency';

describe('SUPPORTED_CURRENCIES', () => {
	it('exports the expected list of currencies', () => {
		expect(SUPPORTED_CURRENCIES).toEqual(['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY']);
	});
});

describe('formatMoney', () => {
	it('formats whole amounts with 0 fraction digits for USD by default', () => {
		expect(formatMoney(250)).toBe('$250');
		expect(formatMoney(1234)).toBe('$1,234');
	});

	it('formats all supported currencies with 0 fraction digits', () => {
		expect(formatMoney(250, 'USD')).toBe('$250');
		expect(formatMoney(250, 'EUR')).toBe('€250');
		expect(formatMoney(250, 'GBP')).toBe('£250');
		expect(formatMoney(250, 'CAD')).toBe('CA$250');
		expect(formatMoney(250, 'AUD')).toBe('A$250');
		expect(formatMoney(150000, 'JPY')).toBe('¥150,000');
	});

	it('accepts lowercase and whitespace-padded currency codes', () => {
		expect(formatMoney(99, ' usd ')).toBe('$99');
	});

	it('falls back gracefully on invalid or empty currency codes', () => {
		expect(formatMoney(250, 'INVALID')).toBe('INVALID 250');
		expect(formatMoney(250, '')).toBe('250');
	});
});

describe('formatMinorCurrency', () => {
	it('formats 2-decimal minor-unit currencies accurately', () => {
		expect(formatMinorCurrency(2000, 'USD')).toBe('$20.00');
		expect(formatMinorCurrency(1550, 'USD')).toBe('$15.50');
		expect(formatMinorCurrency(0)).toBe('$0.00');
		expect(formatMinorCurrency(2500, 'EUR')).toBe('€25.00');
		expect(formatMinorCurrency(1999, 'GBP')).toBe('£19.99');
		expect(formatMinorCurrency(3000, 'CAD')).toBe('CA$30.00');
		expect(formatMinorCurrency(3500, 'AUD')).toBe('A$35.00');
	});

	it('respects 0-decimal currencies like JPY', () => {
		expect(formatMinorCurrency(2000, 'JPY')).toBe('¥2,000');
		expect(formatMinorCurrency(1500, 'jpy')).toBe('¥1,500');
	});

	it('respects 3-decimal currencies like BHD', () => {
		const formatted = formatMinorCurrency(2000, 'BHD');
		expect(formatted).toContain('BHD');
		expect(formatted).toContain('2.000');
	});

	it('falls back gracefully on invalid or empty currency codes', () => {
		expect(formatMinorCurrency(2000, 'INVALID')).toBe('INVALID 20.00');
		expect(formatMinorCurrency(2000, '')).toBe('20.00');
	});
});
