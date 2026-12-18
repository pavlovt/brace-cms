// What the admin shows about feature flags (`GET /api/configuration/flags`), their export, and the record of when each
// flag was last read from `GET /api/flags`, which tells the flags nobody reads any more.
import type { DatabaseSync } from 'node:sqlite';
import {
	flagsSlug,
	flagTypes,
	isSettingKey,
	looksSecret,
	type Config,
	type Flag,
	type FlagType,
} from '@brace-cms/schema';
import { maxFlagEntries, usableKey } from './flags.ts';

const day = 86_400_000;
/** A flag is stale when it has gone this long without being read, and reads have been recorded for as long. */
export const staleAfterDays = 30;
/** The most flags the admin's list carries. */
export const maxAdminFlags = 500;
/** The most keys whose last read is kept. */
export const maxTrackedKeys = 1000;
/** The settings key the reads are kept under. */
export const readsSetting = 'flag_reads';

type Layer = Record<string, unknown>;
const isObject = (value: unknown): value is Layer =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

type Store = { get: (key: string) => string | undefined; set: (key: string, value: string) => void };

/**
 * When each flag was last returned by `GET /api/flags`, in memory and saved to the settings at most once per
 * `flushMs`, and on `close()`. Nothing here throws, and nothing waits: a failure to save never reaches a reader.
 */
export function createFlagReads({
	settings,
	now = Date.now,
	flushMs = 60_000,
}: {
	settings: Store;
	now?: () => number;
	flushMs?: number;
}) {
	const reads = new Map<string, number>();
	/** When recording began; a flag can't be called unread for longer than this. */
	let since = now();
	let dirty = false;
	let timer: ReturnType<typeof setTimeout> | undefined;

	const save = () => {
		try {
			settings.set(readsSetting, JSON.stringify({ since, reads: Object.fromEntries(reads) }));
			return true;
		} catch (error) {
			console.error('brace-cms: the times flags were read could not be saved:', error);
			return false;
		}
	};

	try {
		const stored: unknown = JSON.parse(settings.get(readsSetting) ?? 'null');
		if (isObject(stored) && typeof stored.since === 'number' && Number.isFinite(stored.since)) {
			since = stored.since;
			if (isObject(stored.reads))
				for (const [key, at] of Object.entries(stored.reads))
					if (usableKey(key) && typeof at === 'number' && Number.isFinite(at) && reads.size < maxTrackedKeys)
						reads.set(key, at);
		} else save();
	} catch {
		// unreadable or no table: start again from now
		save();
	}

	function flush() {
		if (timer !== undefined) clearTimeout(timer);
		timer = undefined;
		if (!dirty) return;
		dirty = false;
		save();
	}

	return {
		/** Notes that these keys were just returned to a reader. */
		record(keys: Iterable<string>) {
			try {
				const at = now();
				for (const key of keys) {
					if (!usableKey(key)) continue;
					if (!reads.has(key) && reads.size >= maxTrackedKeys) {
						// the key read longest ago makes room
						let oldest: string | undefined;
						for (const [known, when] of reads) if (oldest === undefined || when < reads.get(oldest)!) oldest = known;
						if (oldest !== undefined) reads.delete(oldest);
					}
					reads.set(key, at);
					dirty = true;
				}
				if (dirty && timer === undefined) {
					timer = setTimeout(flush, flushMs);
					timer.unref?.();
				}
			} catch (error) {
				console.error('brace-cms: a flag read could not be recorded:', error);
			}
		},
		lastRead: (key: string) => reads.get(key),
		since: () => since,
		flush,
		close: flush,
	};
}

export type FlagReads = ReturnType<typeof createFlagReads>;

const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : null);

type Row = { id: string; data: string; published: string | null; created_at: string };
type Audited = { at: string; actor: string | null; action: string };
/** One of the rows of `overrides`, as the export has it. */
type Override = { site: string | null; locale: string | null; enabled: boolean | null; value: unknown };

const overridesOf = (doc: Layer | null): Override[] =>
	Array.isArray(doc?.overrides)
		? doc.overrides.filter(isObject).map((row) => ({
				site: text(row.site),
				locale: text(row.locale),
				enabled: typeof row.enabled === 'boolean' ? row.enabled : null,
				value: row.value ?? null,
			}))
		: [];

/** A flag as the admin lists it. */
export type AdminFlag = {
	key: string;
	type: FlagType;
	description: string | null;
	public: boolean;
	production: boolean;
	/** brace-cms applies its value itself (see `settingKeys`): the sender of its mail, the address in its mails' links. */
	setting: boolean;
	/** Where it is defined: `config.flags`, an entry of the flags collection, or both (the entry wins). */
	source: 'config' | 'entry' | 'both';
	/** The default from `config.flags`; null when the config doesn't list the flag. */
	default: unknown;
	/** The entry of the flags collection; its `enabled` and `value` are those of the published copy when there is one. */
	entry: {
		id: string;
		enabled: boolean;
		value: unknown;
		published: boolean;
		hasDraftChanges: boolean;
		overrides: Override[];
	} | null;
	/** What `GET /api/flags` gives this caller for the default locale; null when the flag has no value. */
	effective: unknown;
	lastChange: { at: string; by: string | null; action: string } | null;
	lastReadAt: string | null;
	stale: boolean;
	looksSecret: boolean;
};

/**
 * The admin's view of the flags: the config's defaults and the entries of the flags collection merged, each with
 * the last change from the audit log and the last read. The caller has checked that the user may read the flags
 * collection. That collection has no field rules (brace-cms builds it), so there is nothing to hide field by field.
 */
export function createFlagsAdmin({
	config,
	db,
	reads,
	now = Date.now,
}: {
	config: Config;
	db: DatabaseSync;
	reads: FlagReads;
	now?: () => number;
}) {
	const defaults = new Map<string, Flag>((config.flags ?? []).map((flag) => [flag.key, flag]));
	const rows = db.prepare(
		`SELECT id, data, published, created_at FROM entries WHERE collection = ? ORDER BY created_at, id LIMIT ${maxFlagEntries}`,
	);
	// what changed the entry; a preview link, or a publish that was skipped, changed nothing
	const lastAudit = db.prepare(
		`SELECT at, actor, action FROM audit_log WHERE collection = ? AND entry_id = ?
			AND action IN ('entry.create', 'entry.update', 'entry.autosave', 'entry.publish', 'entry.unpublish', 'entry.stage', 'entry.restore', 'entry.restore_from_trash')
			ORDER BY id DESC LIMIT 1`,
	);

	const parse = (json: string | null): Layer | null => {
		if (json === null) return null;
		try {
			const doc: unknown = JSON.parse(json);
			return isObject(doc) ? doc : null;
		} catch {
			return null;
		}
	};

	const isStale = (key: string, createdAt: string | null) => {
		const at = now();
		const read = reads.lastRead(key);
		if (read !== undefined) return at - read >= staleAfterDays * day;
		// never read: unread since recording began, or since the entry was made if that was later
		const made = createdAt === null ? 0 : Date.parse(createdAt) || 0;
		return at - Math.max(reads.since(), made) >= staleAfterDays * day;
	};

	/** Every flag, by key: the config's, then the entries' (the oldest entry of a key). */
	function merged() {
		const found = new Map<string, { flag?: Flag; row?: Row; draft: Layer | null; live: Layer | null }>();
		for (const [key, flag] of defaults) found.set(key, { flag, draft: null, live: null });
		for (const row of rows.all(flagsSlug) as Row[]) {
			const draft = parse(row.data);
			const live = parse(row.published);
			// the key of what is live decides, as it does for GET /api/flags
			const key = (live ?? draft)?.key;
			if (!usableKey(key)) continue;
			const one = found.get(key) ?? { draft: null, live: null };
			if (one.row) continue;
			found.set(key, { ...one, row, draft, live });
		}
		return found;
	}

	/**
	 * `effective` is the document GET /api/flags gives the caller, which holds every flag since the caller may
	 * read the collection.
	 */
	function list(effective: Record<string, unknown>) {
		const values = new Map(Object.entries(effective));
		const out: AdminFlag[] = [];
		const all = [...merged()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		for (const [key, { flag, row, draft, live }] of all) {
			const doc = live ?? draft;
			const type =
				flag?.type ?? ((flagTypes as readonly unknown[]).includes(doc?.type) ? (doc!.type as FlagType) : undefined);
			if (!type) continue;
			let entry: AdminFlag['entry'] = null;
			let lastChange: AdminFlag['lastChange'] = null;
			if (row && doc) {
				entry = {
					id: row.id,
					enabled: doc.enabled === true,
					value: doc.value ?? null,
					published: live !== null,
					hasDraftChanges: live !== null && row.data !== row.published,
					overrides: overridesOf(doc),
				};
				const audited = lastAudit.get(flagsSlug, row.id) as Audited | undefined;
				if (audited) lastChange = { at: audited.at, by: audited.actor, action: audited.action };
			}
			const value = values.get(key) ?? null;
			const read = reads.lastRead(key);
			out.push({
				key,
				type,
				description: text(doc?.description) ?? text(flag?.description),
				public: typeof doc?.public === 'boolean' ? doc.public : flag?.public === true,
				production: typeof doc?.production === 'boolean' ? doc.production : flag?.production === true,
				setting: isSettingKey(key),
				source: flag && row ? 'both' : flag ? 'config' : 'entry',
				default: flag ? (flag.value ?? null) : null,
				entry,
				effective: value,
				lastChange,
				lastReadAt: read === undefined ? null : new Date(read).toISOString(),
				stale: isStale(key, row?.created_at ?? null),
				looksSecret: looksSecret(key, value ?? undefined),
			});
			if (out.length >= maxAdminFlags) break;
		}
		return { flags: out, truncated: all.length > maxAdminFlags };
	}

	/** The export: what is published, with the value each flag has for the caller and the overrides behind it. */
	function exported(effective: Record<string, unknown>) {
		const { flags } = list(effective);
		const live = merged();
		return {
			exportedAt: new Date(now()).toISOString(),
			flags: flags
				// an entry that is only a draft isn't in force yet
				.filter((flag) => flag.source !== 'entry' || flag.entry?.published)
				.map((flag) => {
					const published = live.get(flag.key)?.live ?? null;
					return {
						key: flag.key,
						type: flag.type,
						value: flag.effective,
						enabled:
							typeof published?.enabled === 'boolean'
								? published.enabled
								: flag.type === 'boolean'
									? flag.default === true
									: true,
						public: flag.public,
						production: flag.production,
						description: flag.description,
						overrides: overridesOf(published),
					};
				}),
		};
	}

	return { list, exported };
}
