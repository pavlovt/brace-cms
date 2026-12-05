import { error, json } from '@sveltejs/kit';
import { apiUrl, clientHeaders, withSite } from '#lib/server/api.js';
import type { RequestHandler } from './$types';

/** Passes an upload on to the API with the session token, without reading it into memory. */
export const POST: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) error(401);
	// SvelteKit cuts off a body over BODY_SIZE_LIMIT mid-stream, which would fail the fetch
	// below; answer with the API's "too large" before that happens
	const limit = Number(process.env.BODY_SIZE_LIMIT);
	if (limit && Number(request.headers.get('content-length')) > limit) {
		return json({ error: 'too_large' }, { status: 413 });
	}
	let res: Response;
	try {
		res = await fetch(withSite(`${apiUrl()}/api/media`, locals.site), {
			method: 'POST',
			headers: {
				...clientHeaders(),
				'content-type': request.headers.get('content-type') ?? '',
				authorization: `Bearer ${locals.token}`,
			},
			body: request.body,
			// required by fetch to send a stream
			duplex: 'half',
		} as RequestInit);
	} catch (e) {
		// a body without a length that grows past the limit ends up here
		const tooLarge = /exceeds limit/.test(String((e as Error).cause ?? e));
		return json({ error: tooLarge ? 'too_large' : 'upload_failed' }, { status: tooLarge ? 413 : 502 });
	}
	return json(await res.json(), { status: res.status });
};
