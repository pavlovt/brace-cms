// Machine translation of localized content, through the package `brace-i18n`: finds the text in a value, asks the
// provider of `config.translation`, and says where each language of an entry stands.
import { rowFields, type Collection, type Field, isEmpty, type TranslationConfig } from '@brace-cms/schema';
import {
	custom,
	deepl,
	needsReview,
	openaiCompatible,
	type ReviewLedger,
	type RichNode,
	richTextSegments,
	type Segment,
	type Status,
	statusOf,
	stringSegment,
	TranslationFailed,
	type Translator,
	translateSegments,
	worst,
} from 'brace-i18n';
import { safeFetch, type SafeInit } from './safe-fetch.ts';

export { type Segment, type Status, TranslationFailed };

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** The words of a field's value, to translate. Setting one changes `holder[key]` in place. */
export function segmentsOf(field: Field, holder: Record<string, unknown>, key: string, out: Segment[] = []): Segment[] {
	const value = holder[key];
	if (field.type === 'text' || field.type === 'textarea') {
		const segment = stringSegment(holder, key);
		if (segment) out.push(segment);
	} else if (field.type === 'richText') {
		if (isObject(value)) richTextSegments(value as RichNode, {}, out);
	} else if (field.type === 'group') {
		if (isObject(value)) for (const inner of field.fields) segmentsOf(inner, value, inner.name, out);
	} else if (field.type === 'array' || field.type === 'blocks') {
		for (const row of Array.isArray(value) ? value : []) {
			if (isObject(row)) for (const inner of rowFields(field, row) ?? []) segmentsOf(inner, row, inner.name, out);
		}
	}
	return out;
}

/** The largest answer read from a provider. */
const maxAnswerBytes = 5_000_000;

/**
 * Calls a provider: no redirects, a limit on the answer, and only public addresses, except for a `baseUrl`, which is
 * the operator's own and may be private, such as a local Ollama.
 */
const guarded = (allowPrivate: boolean) =>
	((input: string | URL | Request, init?: RequestInit) =>
		safeFetch(input instanceof Request ? input.url : input, {
			...(init as SafeInit),
			redirect: 'error',
			maxBytes: maxAnswerBytes,
			allowPrivate,
		})) as typeof fetch;

/** The provider the config names. `fetchFn` takes the place of the network in tests. */
async function translatorOf(config: TranslationConfig, fetchFn?: typeof fetch): Promise<Translator> {
	if (config.deepl) return deepl({ ...config.deepl, fetch: fetchFn ?? guarded(false) });
	if (config.openai) return openaiCompatible({ ...config.openai, fetch: fetchFn ?? guarded(!!config.openai.baseUrl) });
	if (config.claude) {
		const { claude } = await import('brace-i18n/claude').catch(() => {
			throw new TranslationFailed('unreachable', 'Translating with Claude needs the @anthropic-ai/sdk package');
		});
		return claude({ ...config.claude, fetch: fetchFn ?? guarded(false) });
	}
	const translate = config.translate!;
	return custom(async (request) => {
		try {
			return await translate(request);
		} catch (e) {
			if (e instanceof TranslationFailed) throw e;
			throw new TranslationFailed('unreachable', `The translator failed: ${(e as Error)?.message ?? e}`);
		}
	});
}

/** Translates the segments in place. Throws `TranslationFailed`, before anything is changed. */
export async function translate(
	config: TranslationConfig,
	segments: Segment[],
	from: string,
	to: string,
	fetchFn?: typeof fetch,
) {
	const { glossary, context } = config;
	return translateSegments(await translatorOf(config, fetchFn), segments, { from, to, glossary, context });
}

/** What the database keeps of an entry's languages. */
export type LocaleRecord = { data: string; locale_changes: string | null; locale_review: string | null };
export type LocaleState = { status: Status; fields: Record<string, Status> };

const at = (value: unknown, code: string) => (isObject(value) && Object.hasOwn(value, code) ? value[code] : undefined);

/** Where an entry stands in each of `codes`, for the localized fields given. */
export function localeStates(
	record: LocaleRecord,
	fields: string[],
	defaultLocale: string,
	codes: string[],
): Record<string, LocaleState> {
	const data = JSON.parse(record.data) as Record<string, unknown>;
	const changes: Record<string, Record<string, string>> = record.locale_changes
		? JSON.parse(record.locale_changes)
		: {};
	const review: ReviewLedger = record.locale_review ? JSON.parse(record.locale_review) : {};
	// a rich text document without words is empty here, which only the schema package can tell
	const value = (name: string, code: string) => {
		const own = at(data[name], code);
		return isEmpty(own) ? null : own;
	};
	const out: Record<string, LocaleState> = {};
	for (const code of codes) {
		if (code === defaultLocale) continue;
		const states: Record<string, Status> = {};
		for (const name of fields) {
			states[name] = statusOf({
				source: value(name, defaultLocale),
				target: value(name, code),
				sourceChangedAt: at(changes[name], defaultLocale) as string | undefined,
				targetChangedAt: at(changes[name], code) as string | undefined,
				machine: needsReview(review, name, code),
			});
		}
		out[code] = { status: worst(Object.values(states)), fields: states };
	}
	return out;
}

/**
 * The localized fields whose status may be counted and filtered on for a whole collection. One with a read rule is
 * left out, as in `sort`: the rule may differ per entry, and a count or a filter would tell what it hides.
 */
export const countedFields = (collection: Collection) =>
	collection.fields.filter((f) => f.localized && !f.access?.read).map((f) => f.name);

export const statuses: Status[] = ['missing', 'outdated', 'review', 'ok'];
