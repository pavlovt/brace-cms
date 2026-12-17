import { fail } from '@sveltejs/kit';
import { m } from '#lib/paraglide/messages.js';
import { api } from '#lib/server/api.js';

/** Asks the API to purge the CDN: everything, or one collection's tags. A refusal becomes a failure with a message. */
export async function purgeCache(collection?: string) {
	const result = await api<{ queued: number }>('/api/configuration/cache/purge', {
		method: 'POST',
		body: collection === undefined ? {} : { collection },
	});
	if (result.ok) return { queued: result.data.queued };
	const message =
		result.body.error === 'cache_not_configured'
			? m.cache_error_not_configured()
			: result.status === 403
				? m.cache_error_refused()
				: m.cache_purge_failed();
	return fail(result.status, { message });
}
