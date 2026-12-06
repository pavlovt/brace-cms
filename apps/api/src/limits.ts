/**
 * A limit on how often something may be done, per key, in memory. `hit` counts one go and says how many
 * seconds to wait when the key has used up its `max` in the window, or 0 when it may go ahead.
 */
export function createLimiter({ max, windowMs }: { max: number; windowMs: number }) {
	const seen = new Map<string, { count: number; until: number }>();
	return {
		hit(key: string): number {
			const now = Date.now();
			if (seen.size > 10_000) for (const [k, old] of seen) if (old.until <= now) seen.delete(k);
			const entry = seen.get(key);
			if (!entry || entry.until <= now) {
				seen.set(key, { count: 1, until: now + windowMs });
				return 0;
			}
			entry.count++;
			return entry.count > max ? Math.ceil((entry.until - now) / 1000) : 0;
		},
	};
}
