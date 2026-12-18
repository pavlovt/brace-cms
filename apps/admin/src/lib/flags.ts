import { type FlagType, flagValueFits, looksSecret } from '@brace-cms/schema';

/** One flag of the list `GET /api/configuration/flags` returns: the config's default merged with the stored entry. */
export type AdminFlag = {
	key: string;
	type: FlagType;
	description: string;
	public: boolean;
	production: boolean;
	setting: boolean;
	source: 'config' | 'entry' | 'both';
	default: unknown;
	entry: null | {
		id: string;
		enabled: boolean | null;
		value: unknown;
		published: boolean;
		hasDraftChanges: boolean;
		overrides: { site: string | null; locale: string | null; enabled: boolean | null; value: unknown }[];
	};
	effective: unknown;
	lastChange: null | { at: string; by: string | null; action: string };
	lastReadAt: string | null;
	stale: boolean;
	looksSecret: boolean;
};

export type FlagList = { truncated: boolean; flags: AdminFlag[] };

/** What a text typed for a flag of this type means: the value, or nothing when it doesn't fit. */
export function parseFlagValue(type: string, text: string): { ok: true; value: unknown } | { ok: false } {
	let value: unknown;
	if (type === 'string') value = text;
	else if (type === 'number') value = text.trim() === '' ? Number.NaN : Number(text);
	else if (type === 'json') {
		try {
			value = JSON.parse(text);
		} catch {
			return { ok: false };
		}
	} else return { ok: false };
	return flagValueFits(type, value) ? { ok: true, value } : { ok: false };
}

/** A value as the text of its input. */
export function flagValueText(type: string, value: unknown): string {
	if (value === undefined) return '';
	if (type === 'json') return JSON.stringify(value, null, 2);
	return value === null ? '' : String(value);
}

/** A value as one short line, for the list. */
export function flagValueLine(value: unknown): string {
	const text = typeof value === 'string' ? value : JSON.stringify(value);
	return text.length > 80 ? `${text.slice(0, 77)}…` : text;
}

/** Whether a flag with this key and what is typed for its value looks like it holds a secret. */
export function typedSecret(key: string, type: string, text: string): boolean {
	if (type === 'boolean' || text === '') return looksSecret(key);
	const parsed = parseFlagValue(type, text);
	return looksSecret(key, parsed.ok ? parsed.value : text);
}
