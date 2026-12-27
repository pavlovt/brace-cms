// The requests of the benchmark. `same` says whether `main`, on plain Hono, answers the request with the same code:
// the handlers and the middleware in front of them were compared in `git diff main hino -- apps/api/src`. Look again
// when one of the two branches changes them. Only what is the same is measured on `main`.
import { type LoadRequest, random } from '../load/index.js';
import { countsOf, isLive } from './seed.ts';

export interface BenchRequest extends LoadRequest {
	/** Why `main` can't be compared, or true. */
	same: true | string;
	/** It writes rows. After each round the server undoes it (`reset` in `server.ts`). */
	writes?: boolean;
	/** Why two servers with the same code answer it differently. The bodies of all other reads are compared. */
	own?: string;
	/** It reads every row on purpose, so its query plan is not a fault. */
	scans?: string;
}

const brace = 'the session is read by another version of brace-auth (0.2 on main, 0.6 here)';
const made = 'each server makes the admin and the key of the benchmark itself';

/** The posts that the writes change: the server keeps a copy of them, to put them back. */
export const changedBy = (requests: BenchRequest[]) => [
	...new Set(
		requests
			.filter((one) => one.writes)
			.flatMap((one) => one.variants.flatMap(({ path }) => /^\/api\/posts\/([^/]+)/.exec(path)?.[1] ?? [])),
	),
];

export function requestsOf(posts: number, { session, key }: { session: string; key: string }): BenchRequest[] {
	const counts = countsOf(posts);
	const next = random(7);
	const below = (n: number) => Math.floor(next() * n);
	const livePost = () => {
		let post = below(posts);
		while (!isLive(post)) post = below(posts);
		return post;
	};
	/** 200 of them, so that not every request reads the same row. */
	const many = <T>(make: (i: number) => T) => Array.from({ length: 200 }, (_, i) => make(i));
	const get = (path: string, token?: string) => ({
		path,
		...(token && { headers: { authorization: `Bearer ${token}` } }),
	});
	const write = (method: string, path: string, body: unknown) => ({
		method,
		path,
		headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
		body: JSON.stringify(body),
	});
	const cursor = (rank: number) => Buffer.from(JSON.stringify([rank, `p${rank}`])).toString('base64url');
	/**
	 * Entries of the older half. Until the reset a patch or a publish moves them to the front of the lists that are
	 * sorted by when that happened.
	 */
	const older = many(() => Math.floor(posts / 2) + below(Math.floor(posts / 2)));
	const terms = ['database backup', 'mountain forest', 'invoice payment', 'winter evening', 'museum library'];

	return [
		// no query at all: what is left is the framework and the middleware
		{ name: 'locales', same: true, variants: [get('/api/locales')] },
		{ name: 'read one', same: true, weight: 10, variants: many(() => get(`/api/posts/p${livePost()}`)) },
		{
			name: 'read one, depth 2',
			same: true,
			weight: 3,
			variants: many(() => get(`/api/posts/p${livePost()}?depth=2`)),
		},
		{ name: 'list', same: true, weight: 5, variants: [get('/api/posts?limit=20')] },
		{ name: 'list, no total', same: true, weight: 5, variants: [get('/api/posts?limit=20&total=0')] },
		{ name: 'list, in Bulgarian', same: true, weight: 2, variants: [get('/api/posts?limit=20&total=0&locale=bg')] },
		{ name: 'list, depth 2', same: true, weight: 2, variants: [get('/api/posts?limit=20&total=0&depth=2')] },
		{
			name: 'list, sorted by an index',
			same: true,
			weight: 2,
			variants: [get('/api/posts?sort=-rank&limit=20&total=0')],
		},
		{
			name: 'list, filter by an index',
			same: true,
			weight: 2,
			variants: ['news', 'guide', 'story'].map((one) =>
				get(`/api/posts?where[category][eq]=${one}&sort=-rank&limit=20&total=0`),
			),
		},
		{
			name: 'list, posts of an author',
			same: true,
			weight: 2,
			variants: many(() => get(`/api/posts?where[author][eq]=a${below(counts.authors)}&limit=20&total=0`)),
		},
		{ name: 'list, page 50', same: true, variants: [get('/api/posts?sort=rank&limit=20&page=50&total=0')] },
		{
			name: 'list, after a cursor',
			same: 'the page starts at the cursor here, and main reads the list from its front',
			weight: 2,
			variants: many(() => get(`/api/posts?sort=rank&limit=20&total=0&after=${cursor(below(posts))}`)),
		},
		{
			name: 'search',
			same: true,
			variants: terms.map((term) => get(`/api/posts?search=${encodeURIComponent(term)}&limit=20&total=0`)),
		},
		{
			name: 'list, filter without an index',
			same: true,
			scans: 'the field has no index: the page on performance says so',
			variants: many(() => get(`/api/posts?where[code][eq]=code-${livePost()}&limit=20&total=0`)),
		},
		{ name: 'media library', same: true, variants: [get('/api/media?limit=40')] },
		{ name: 'versions', same: true, variants: many((i) => get(`/api/posts/p${(i * 5) % posts}/versions`, key)) },
		{
			name: 'where an author is used',
			same: true,
			variants: many((i) => get(`/api/authors/a${i % counts.authors}/references`, key)),
		},
		{
			name: 'create',
			same: true,
			status: 201,
			writes: true,
			variants: many((i) =>
				write('POST', '/api/posts', {
					title: `A new post ${i}`,
					body: 'word '.repeat(80),
					author: 'a1',
					topics: ['t1', 't2'],
				}),
			),
		},
		{
			name: 'patch',
			same: true,
			writes: true,
			variants: ['first', 'second'].flatMap((word) =>
				older.map((i) => write('PATCH', `/api/posts/p${i}`, { summary: `The ${word} change of post ${i}` })),
			),
		},
		{
			name: 'publish',
			same: 'a publish checks its required relations here, and not on main',
			writes: true,
			variants: older.map((i) => write('POST', `/api/posts/p${i}/publish`, {})),
		},
		{ name: 'who am I', same: brace, own: made, variants: [get('/api/auth/me', session)] },
		{ name: 'dashboard', same: brace, variants: [get('/api/dashboard', session)] },
		{ name: 'drafts in the admin', same: brace, variants: [get('/api/posts?draft=1&limit=20', session)] },
		{
			name: 'media folders',
			same: true,
			scans: 'counts the files of every folder',
			variants: [get('/api/media/folders')],
		},
		{ name: 'media tags', same: true, scans: 'counts the files of every tag', variants: [get('/api/media/tags')] },
		{ name: 'audit log', same: brace, own: made, variants: [get('/api/audit?limit=50', session)] },
		{ name: 'trash', same: brace, variants: [get('/api/trash', session)] },
		{ name: 'webhook deliveries', same: brace, variants: [get('/api/webhooks/w1/deliveries', session)] },
		{ name: 'automations', same: brace, variants: [get('/api/automations', session)] },
		{
			name: 'tags in use',
			same: true,
			scans: 'collects the tags of every entry',
			variants: [get('/api/posts/tags/tags', key)],
		},
		{
			name: 'drafts, by a missing translation',
			same: 'only here, and not on main',
			scans: 'the state of a translation is worked out for each entry',
			variants: [get('/api/posts?draft=1&translation=bg:missing&limit=20', key)],
		},
		{
			name: 'translations of a collection',
			same: 'only here, and not on main',
			scans: 'counts the state of every entry',
			variants: [get('/api/posts/translations', key)],
		},
	];
}
