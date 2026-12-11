export const SUPPORTED_CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY'] as const;

export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];

/**
 * Format a whole-unit currency amount (e.g. flight prices) with zero decimal places.
 * Falls back gracefully for invalid or unknown ISO currency codes.
 */
export function formatMoney(amount: number, currency = 'USD'): string {
	const code = currency.trim().toUpperCase();
	try {
		return new Intl.NumberFormat('en-US', {
			style: 'currency',
			currency: code,
			maximumFractionDigits: 0
		}).format(amount);
	} catch {
		const rounded = Math.round(amount).toLocaleString('en-US');
		return code ? `${code} ${rounded}` : rounded;
	}
}

/**
 * Format an ISO-4217 minor-unit amount (e.g. WCIF `baseEntryFee`: USD 2000 -> "$20.00",
 * JPY 2000 -> "¥2,000"). Uses `Intl.NumberFormat`'s `maximumFractionDigits` to scale
 * by the currency's minor-unit exponent, falling back to 2 decimals for unknown codes.
 */
export function formatMinorCurrency(minorAmount: number, currency = 'USD'): string {
	const code = currency.trim().toUpperCase();
	try {
		const fmt = new Intl.NumberFormat('en-US', {
			style: 'currency',
			currency: code
		});
		const fractionDigits = fmt.resolvedOptions().maximumFractionDigits ?? 2;
		const majorAmount = minorAmount / 10 ** fractionDigits;
		return fmt.format(majorAmount);
	} catch {
		const major = (minorAmount / 100).toFixed(2);
		return code ? `${code} ${major}` : major;
	}
}
