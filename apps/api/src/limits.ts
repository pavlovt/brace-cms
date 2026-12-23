const defaultCapacity = 10_000;
const purgeBatch = 64;

/**
 * Bounded LRU store with bounded-batch expiry cleanup.
 * `entries` maintains LRU order (oldest first, most recently used last); `expiry` tracks `until`
 * order separately so expired entries can be cleaned in O(1) batches even after LRU refreshes.
 */
export function createBoundedLru<V extends { until: number }>(
	capacity = defaultCapacity,
	evictable: (entry: V) => boolean = () => true,
) {
	const cap = Math.max(1, Math.floor(capacity));
	const entries = new Map<string, V>();
	const expiry = new Map<string, number>();

	const remove = (key: string) => {
		entries.delete(key);
		expiry.delete(key);
	};

	const prune = (now: number, scanFullBatch = false) => {
		let checked = 0;
		for (const [key, until] of expiry) {
			if (until <= now) {
				remove(key);
			} else if (!scanFullBatch) {
				break;
			}
			if (++checked >= purgeBatch) break;
		}
	};

	/** The least recently used entry that may go, looking at a bounded batch; the oldest when all of them are locked. */
	const victim = () => {
		let checked = 0;
		for (const [key, entry] of entries) {
			if (evictable(entry)) return key;
			if (++checked >= purgeBatch) break;
		}
		return entries.keys().next().value;
	};

	return {
		/** Returns the active entry for `key`, or deletes and returns undefined if expired. */
		get(key: string, now: number): V | undefined {
			const entry = entries.get(key);
			if (!entry) return undefined;
			if (entry.until <= now) {
				remove(key);
				return undefined;
			}
			return entry;
		},
		/** Refreshes `key` to the most-recently-used position without changing `expiry` order. */
		touch(key: string) {
			const entry = entries.get(key);
			if (!entry) return;
			entries.delete(key);
			entries.set(key, entry);
		},
		/** Stores `key`, pruning expired entries in a bounded batch and evicting LRU if full. */
		set(key: string, value: V, now: number) {
			prune(now, entries.size >= cap);
			if (!entries.has(key) && entries.size >= cap) {
				const oldest = victim();
				if (oldest !== undefined) remove(oldest);
			}
			entries.delete(key);
			entries.set(key, value);
			expiry.delete(key);
			expiry.set(key, value.until);
		},
		delete: remove,
		get size() {
			return entries.size;
		},
	};
}

/**
 * A limit on how often something may be done, per key, in memory. `hit` counts one go and says how many
 * seconds to wait when the key has used up its `max` in the window, or 0 when it may go ahead. For limiting
 * failures only, `blocked` asks without counting, `hit` is then called for each failure, and `clear` after a success.
 */
export function createLimiter({
	max,
	windowMs,
	capacity = defaultCapacity,
}: {
	max: number;
	windowMs: number;
	capacity?: number;
}) {
	// a key that has used up its tries is a lock, which churn from other keys must not push out
	const seen = createBoundedLru<{ count: number; until: number }>(capacity, (entry) => entry.count < max);
	return {
		/** How many seconds until the key may try again, when it has used up its `max`; 0 otherwise. Counts nothing. */
		blocked(key: string): number {
			const now = Date.now();
			const entry = seen.get(key, now);
			if (!entry || entry.count < max) return 0;
			// Keep actively locked keys from being evicted by churn from other keys
			seen.touch(key);
			return Math.ceil((entry.until - now) / 1000);
		},
		clear(key: string) {
			seen.delete(key);
		},
		hit(key: string): number {
			const now = Date.now();
			const entry = seen.get(key, now);
			if (!entry) {
				seen.set(key, { count: 1, until: now + windowMs }, now);
				return 0;
			}
			entry.count++;
			seen.touch(key);
			return entry.count > max ? Math.ceil((entry.until - now) / 1000) : 0;
		},
	};
}

/**
 * Sliding-window rate limiter backed by the bounded LRU, returning seconds to wait when `max` hits
 * have occurred inside `windowMs`, or 0 when allowed. `hit` and `wait` take a `max` of their own for
 * limits that differ per key, such as each user's AI limit; a refused hit isn't counted.
 */
export function createSlidingLimiter({
	max,
	windowMs,
	capacity = defaultCapacity,
	now = Date.now,
}: {
	max: number;
	windowMs: number;
	capacity?: number;
	/** The clock; for tests. */
	now?: () => number;
}) {
	const seen = createBoundedLru<{ times: number[]; until: number }>(capacity);
	/** The seconds until fewer than `limit` of `times` are inside the window. */
	const until = (times: number[], limit: number, since: number) =>
		limit < 1 ? Math.ceil(windowMs / 1000) : Math.ceil((times[times.length - limit] - since) / 1000);
	return {
		/** How many seconds until the key may go, with at most `limit` in the window; 0 when it may now. Counts nothing. */
		wait(key: string, limit = max): number {
			const at = now();
			const since = at - windowMs;
			const times = seen.get(key, at)?.times.filter((time) => time > since) ?? [];
			return times.length >= limit ? until(times, limit, since) : 0;
		},
		hit(key: string, limit = max): number {
			const at = now();
			const since = at - windowMs;
			const entry = seen.get(key, at);
			const times = entry ? entry.times.filter((time) => time > since) : [];
			if (times.length >= limit) {
				if (!entry) return Math.ceil(windowMs / 1000);
				entry.times = times;
				seen.touch(key);
				return until(times, limit, since);
			}
			seen.set(key, { times: [...times, at], until: at + windowMs }, at);
			return 0;
		},
	};
}

/** A list's `page` from the query: a whole number from 1, capped so that its OFFSET stays one SQLite takes. */
export const pageOf = (asked: string | undefined) =>
	Math.min(Math.max(Math.trunc(Number(asked)) || 1, 1), 1_000_000_000);
