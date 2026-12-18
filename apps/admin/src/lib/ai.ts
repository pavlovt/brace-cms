import { m } from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';

/** What `GET /api/auth/me` says about the AI help for the signed-in user; there is none without `ai` in the config. */
export type AiMe = { allowed: boolean; off: boolean; limits: { perMinute: number; perDay: number } };

/** The kinds of help: each has its own words for a request the API refused as invalid. */
export type AiFeature = 'seo' | 'draft' | 'alt';

/** The longest prompt of a draft, as the API takes it. */
export const maxDraftPrompt = 2000;

/** The context key of what an entry's form offers: the SEO button reads it. See EntryFields. */
export const entryAi = Symbol('entry ai');
export type SeoAnswer = { values: Record<string, unknown>; dropped: string[] };
export type EntryAi = {
	/** Asks for a title and description from the form as it is now; null when this entry can't be helped. */
	seo: (() => Promise<AiResult<SeoAnswer>>) | null;
};

export type AiResult<T> = { ok: true; data: T } | { ok: false; message: string };

/** A time in seconds as "42 seconds", "3 minutes" or "5 hours". */
function wait(seconds: number) {
	const [value, unit] =
		seconds < 90
			? [seconds, 'second']
			: seconds < 5400
				? [Math.round(seconds / 60), 'minute']
				: [Math.round(seconds / 3600), 'hour'];
	return new Intl.NumberFormat(getLocale(), { style: 'unit', unit, unitDisplay: 'long' }).format(Math.max(1, value));
}

/** What to tell the editor when the API refused or failed a request for help; never what the provider said. */
export function aiProblem(status: number, body: Record<string, unknown>, feature: AiFeature): string {
	const code = typeof body.error === 'string' ? body.error : '';
	switch (code) {
		case 'ai_off':
			return m.ai_error_off();
		case 'ai_limit': {
			const time = wait(Number(body.retryAfter) || 60);
			return body.limit === 'day' ? m.ai_error_limit_day({ time }) : m.ai_error_limit_minute({ time });
		}
		case 'no_seo_fields':
			return m.ai_error_no_seo_fields();
		case 'no_ai_fields':
			return m.ai_error_no_ai_fields();
		case 'ai_key':
			return m.ai_error_key();
		case 'ai_busy':
			return m.ai_error_busy();
		case 'ai_bad_answer':
			return m.ai_error_bad_answer();
		case 'ai_timeout':
			return m.ai_error_timeout();
		case 'ai_image_unsupported':
			return m.ai_error_image();
		case 'too_large':
			return m.ai_error_too_large();
	}
	if (status === 401) return m.session_ended();
	if (status === 403) return m.ai_error_refused();
	if (status === 404) return m.ai_error_unavailable();
	if (status === 400 && feature === 'seo') return m.ai_error_no_text();
	if (status === 400 && feature === 'draft') return m.ai_error_prompt({ max: maxDraftPrompt });
	return m.ai_error_failed();
}

/**
 * Posts to one of the admin's AI routes, which pass the request on to the API with the session token. The
 * result is the answer, or the words for what went wrong; an empty message means the request was cancelled.
 */
export async function askAi<T>(
	url: string,
	body: unknown,
	feature: AiFeature,
	signal?: AbortSignal,
): Promise<AiResult<T>> {
	try {
		const res = await fetch(url, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body),
			signal,
		});
		// the login page answered: the session has ended
		if (res.redirected) return { ok: false, message: m.session_ended() };
		const answer = await res.json().catch(() => ({}));
		if (!res.ok) return { ok: false, message: aiProblem(res.status, answer ?? {}, feature) };
		return { ok: true, data: answer as T };
	} catch (e) {
		if (e instanceof DOMException && e.name === 'AbortError') return { ok: false, message: '' };
		return { ok: false, message: m.request_failed() };
	}
}

/** The kinds of field a draft may fill, as the API takes them: top level only, and not marked `ai: false`. */
const draftTypes = new Set(['text', 'textarea', 'richText', 'number', 'boolean', 'select', 'date', 'tags']);
export const canDraft = (field: { type: string; ai?: boolean }) => field.ai !== false && draftTypes.has(field.type);

/** Whether a field has nothing written: not set, no text, no tags. `false` and 0 are written. */
export const isEmptyValue = (value: unknown) =>
	value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);
