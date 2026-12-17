import { apiOrError } from '#lib/server/api.js';
import type { PageServerLoad } from './$types';

export type AuditEntry = {
	id: number;
	at: string;
	actor: { type: 'user' | 'key' | 'system' | 'anonymous'; name: string | null; id: string | null };
	action: string;
	collection: string | null;
	entryId: string | null;
	details: Record<string, unknown> | null;
	ip: string | null;
	userAgent: string | null;
};

/** The filters the page passes on to the API, as they are in the page's URL. */
const filters = ['action', 'actor', 'collection', 'entry'] as const;

export const load: PageServerLoad = async ({ url }) => {
	const query = new URLSearchParams({ limit: '50', page: String(Number(url.searchParams.get('page')) || 1) });
	const values: Record<string, string> = {};
	for (const name of filters) {
		const value = url.searchParams.get(name)?.trim();
		if (value) query.set(name, (values[name] = value));
	}
	const list = await apiOrError<{ docs: AuditEntry[]; total: number; page: number; limit: number }>(
		`/api/audit?${query}`,
	);
	return { list, filters: values };
};
