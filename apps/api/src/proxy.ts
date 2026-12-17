/** Number of trusted proxy hops configured (`true` means 1; a positive integer means `n`; otherwise 0). */
export function trustedHops(trustProxy: boolean | number | undefined): number {
	if (trustProxy === true) return 1;
	if (typeof trustProxy === 'number' && Number.isInteger(trustProxy) && trustProxy >= 1) return trustProxy;
	return 0;
}

/**
 * Picks the client-facing value from a comma-separated proxy header, `hops` from the right.
 * Returns null when `hops < 1` or the header has no non-empty entries.
 */
export function forwardedHop(value: string | null | undefined, hops: number): string | null {
	if (hops < 1 || !value) return null;
	const parts = value
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
	return parts.length ? parts[Math.max(0, parts.length - hops)] : null;
}
