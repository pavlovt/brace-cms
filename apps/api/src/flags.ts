// The document of GET /api/flags: each flag's value for a site and a locale, from the published entries of the
// feature-flags collection over the defaults in `config.flags`.
import type { DatabaseSync } from 'node:sqlite';
import {
	flagKeyPattern,
	flagsSlug,
	flagTypes,
	flagValueFits,
	isSettingKey,
	settingProblem,
	type SettingKey,
	maxFlagKeyLength,
	type Config,
	type Flag,
	type FlagType,
} from '@brace-cms/schema';

/** The most entries of the flags collection a document reads, so a caller without a token can't make it read more. */
export const maxFlagEntries = 1000;

type Layer = Record<string, unknown>;

const isObject = (value: unknown): value is Layer =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * A key the document can carry. The config's keys are checked by `defineConfig`; the stored ones are data, which a
 * write that skipped the API could have put there, so `constructor`, `__proto__` and the like are left out here.
 */
export const usableKey = (key: unknown): key is string =>
	typeof key === 'string' && key.length <= maxFlagKeyLength && flagKeyPattern.test(key) && !(key in Object.prototype);

const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : null);

/**
 * The value a layer (an override, then the entry) sets, or undefined when it sets none and the next one decides.
 * A boolean flag is its `enabled`; any other is its `value`, while `enabled` is on and the value fits the type.
 */
function setBy(type: FlagType, layer: Layer): unknown {
	if (type === 'boolean') return typeof layer.enabled === 'boolean' ? layer.enabled : undefined;
	if (layer.enabled !== true || layer.value === undefined || layer.value === null) return undefined;
	return flagValueFits(type, layer.value) ? layer.value : undefined;
}

/**
 * The overrides of an entry that apply to a site and a locale, most specific first: those for the site and the
 * locale, then those for the site, then those for the locale. An override for neither applies nowhere.
 */
function overridesFor(entry: Layer, site: string | null, locale: string | null): Layer[] {
	const rows = Array.isArray(entry.overrides) ? entry.overrides.filter(isObject) : [];
	const match = (wantSite: boolean, wantLocale: boolean) =>
		rows.filter((row) => {
			const rowSite = text(row.site);
			const rowLocale = text(row.locale);
			return (
				(wantSite ? rowSite !== null && rowSite === site : rowSite === null) &&
				(wantLocale ? rowLocale !== null && rowLocale === locale : rowLocale === null)
			);
		});
	return [...match(true, true), ...match(true, false), ...match(false, true)];
}

/**
 * Feature flags as callers read them. `document(principal, locale)` gives each flag's value for the principal's
 * site and the locale: the first override that sets one, then the entry, then the config's default. Only an
 * entry's published copy counts, so a draft never changes how the site behaves. A flag that isn't `public` is in
 * it only when `canRead(principal)`, which is reading the flags collection, by role or by key.
 */
export function createFlags<P extends { site: string | null }>({
	config,
	db,
	canRead,
}: {
	config: Config;
	db: DatabaseSync;
	canRead: (principal: P) => boolean | Promise<boolean>;
}) {
	const defaults = new Map<string, Flag>((config.flags ?? []).map((flag) => [flag.key, flag]));
	const published = db.prepare(
		`SELECT published FROM entries WHERE collection = ? AND published IS NOT NULL ORDER BY created_at, id LIMIT ${maxFlagEntries}`,
	);

	/** The published entry of each usable key; with two for a key, the older one. */
	const entries = () => {
		const found = new Map<string, Layer>();
		for (const row of published.all(flagsSlug) as { published: string }[]) {
			let doc: unknown;
			try {
				doc = JSON.parse(row.published);
			} catch {
				continue;
			}
			if (isObject(doc) && usableKey(doc.key) && !found.has(doc.key)) found.set(doc.key, doc);
		}
		return found;
	};

	async function document(principal: P, locale: string | null = null): Promise<Record<string, unknown>> {
		const stored = entries();
		const all = await canRead(principal);
		const out = new Map<string, unknown>();
		for (const key of new Set([...defaults.keys(), ...stored.keys()])) {
			const flag = defaults.get(key);
			const entry = stored.get(key);
			// the config's type is what the code reading the flag was written for
			const type =
				flag?.type ?? ((flagTypes as readonly unknown[]).includes(entry?.type) ? (entry!.type as FlagType) : undefined);
			if (!type) continue;
			// a setting brace-cms applies is for those who manage flags, whatever `public` says
			const isPublic = isSettingKey(key)
				? false
				: typeof entry?.public === 'boolean'
					? entry.public
					: flag?.public === true;
			if (!isPublic && !all) continue;
			let value: unknown;
			for (const layer of entry ? [...overridesFor(entry, principal.site, locale), entry] : []) {
				value = setBy(type, layer);
				if (value !== undefined) break;
			}
			value ??= flag?.value;
			if (value !== undefined) out.set(key, value);
		}
		return Object.fromEntries(out);
	}

	/**
	 * The value of a setting brace-cms applies: the published entry's when it is switched on and the value is valid
	 * (it could have been written around the API), else the config's flag, else undefined and the config decides.
	 */
	function setting(key: SettingKey): string | undefined {
		const valid = (value: unknown): value is string =>
			typeof value === 'string' && value !== '' && settingProblem(key, value) === undefined;
		const entry = entries().get(key);
		if (entry && entry.type === 'string' && entry.enabled === true && valid(entry.value)) return entry.value;
		const flag = defaults.get(key);
		return flag?.type === 'string' && valid(flag.value) ? flag.value : undefined;
	}

	return { document, setting };
}
