import { formatMoney, type IssueDetail, type Issues } from '@brace-cms/schema';
import { m } from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';

type Params = Record<string, string | number>;

/** The message of each code the API sends, in the admin's language. A code that isn't here keeps the API's English text. */
const texts: Record<string, (p: Params) => string> = {
	required: () => m.issue_required(),
	unknown_field: () => m.issue_unknown_field(),
	not_object: () => m.issue_not_object(),
	min_rows: (p) => m.issue_min_rows({ min: p.min }),
	max_rows: (p) => m.issue_max_rows({ max: p.max }),
	min_blocks: (p) => m.issue_min_blocks({ min: p.min }),
	max_blocks: (p) => m.issue_max_blocks({ max: p.max }),
	not_list: () => m.issue_not_list(),
	invalid_block: (p) => m.issue_invalid_block({ blocks: p.blocks }),
	max_length: (p) => m.issue_max_length({ max: p.max }),
	not_text: () => m.issue_not_text(),
	min_value: (p) => m.issue_min_value({ min: p.min }),
	max_value: (p) => m.issue_max_value({ max: p.max }),
	not_number: () => m.issue_not_number(),
	not_boolean: () => m.issue_not_boolean(),
	not_money_amount: () => m.issue_not_money_amount(),
	invalid_currency: () => m.issue_invalid_currency(),
	wrong_currency: (p) => m.issue_wrong_currency({ currency: p.currency }),
	money_min: (p) =>
		m.issue_money_min({ amount: formatMoney({ amount: Number(p.min), currency: String(p.currency) }, getLocale()) }),
	money_max: (p) =>
		m.issue_money_max({ amount: formatMoney({ amount: Number(p.max), currency: String(p.currency) }, getLocale()) }),
	not_date: () => m.issue_not_date(),
	invalid_date: () => m.issue_invalid_date(),
	not_datetime: () => m.issue_not_datetime(),
	invalid_datetime: () => m.issue_invalid_datetime(),
	invalid_option: (p) => m.issue_invalid_option({ options: p.options }),
	not_entry_id: () => m.issue_not_entry_id(),
	not_entry_ids: () => m.issue_not_entry_ids(),
	not_media_id: () => m.issue_not_media_id(),
	not_media_ids: () => m.issue_not_media_ids(),
	invalid_rich_text: (p) => m.issue_invalid_rich_text({ reason: p.reason }),
	not_tag_list: () => m.issue_not_tag_list(),
	max_tags: (p) => m.issue_max_tags({ max: p.max }),
	not_embed: () => m.issue_not_embed(),
	invalid_slug: () => m.issue_invalid_slug(),
	invalid_email: () => m.issue_invalid_email(),
	invalid_url: () => m.issue_invalid_url(),
	invalid_color: () => m.issue_invalid_color(),
	not_unique: () => m.issue_not_unique(),
	no_file: (p) => m.issue_no_file({ id: p.id }),
	file_type: (p) => m.issue_file_type({ filename: p.filename, types: p.types }),
	needs_alt: (p) => m.issue_needs_alt({ filename: p.filename }),
	not_private: (p) => m.issue_not_private({ filename: p.filename }),
	private_file: (p) => m.issue_private_file({ filename: p.filename }),
	no_entry: (p) => m.issue_no_entry({ collection: p.collection, id: p.id }),
};

/** An issue's text in the current language; the English `fallback` for a custom message or a code this admin doesn't know. */
export function issueText(detail: IssueDetail | null | undefined, fallback: string): string {
	const text = detail && Object.hasOwn(texts, detail.code) ? texts[detail.code] : undefined;
	return text ? text(detail as Params) : fallback;
}

/** The API's issues with each message that has a code said in the current language. */
export function localizeIssues(
	issues: Issues | undefined,
	details: Record<string, (IssueDetail | null)[]> | undefined,
): Issues | undefined {
	if (!issues || !details) return issues;
	return Object.fromEntries(
		Object.entries(issues).map(([path, messages]) => [
			path,
			messages.map((message, i) => issueText(details[path]?.[i], message)),
		]),
	);
}
