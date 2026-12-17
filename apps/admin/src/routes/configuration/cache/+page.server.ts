import { apiOrError } from '#lib/server/api.js';
import { purgeCache } from '#lib/server/purge.js';
import type { Actions, PageServerLoad } from './$types';

type Attempt = { at: string; statusCode: number | null; error: string | null; durationMs: number };
export type PurgeDelivery = {
	id: number;
	event: string;
	status: 'pending' | 'success' | 'failed';
	attempts: Attempt[];
	nextAttemptAt: string | null;
	createdAt: string;
	payload: { tags?: string[] };
};
export type CacheState = {
	configured: boolean;
	provider: 'cloudflare' | 'fastly' | 'url' | null;
	recent: PurgeDelivery[];
};

export const load: PageServerLoad = async () => ({ cache: await apiOrError<CacheState>('/api/configuration/cache') });

export const actions: Actions = {
	purge: () => purgeCache(),
};
