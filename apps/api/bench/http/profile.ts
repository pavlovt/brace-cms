// Whose code the time of a CPU profile went to.
import { type CpuProfile, type Groups, sharesOf } from '../load/profile.js';

const groups: Groups = [
	{ name: 'measurement', path: /\/bench\/(http|load)\// },
	{ name: 'CMS', path: /\/(apps\/api\/(src|entry)|packages\/schema\/)/ },
	{ name: 'Hino', packages: /^hinojs$/ },
	{ name: 'Hono', packages: /^(hono|@hono\/.+)$/ },
	{ name: 'node:sqlite', packages: /^node-sqlite$/ },
	{ name: 'brace-auth', packages: /^brace-auth$/ },
	{ name: 'zod', packages: /^zod$/ },
	{ name: 'valibot', packages: /^valibot$/ },
];

/** Called by the wrapper of `server.ts` alone; elsewhere, a `get` without a file is that of a `Map`. */
const wrapped = new Set(['get', 'all', 'run', 'iterate', 'exec']);

/**
 * The shares in percent. The functions of `node:sqlite` are native and have no file, so `sharesOf` would count
 * them as the work of who calls them: they get one here. Statements that call back into the CMS, such as the
 * triggers of the search index, are `node:sqlite` up to that call and the CMS inside of it.
 */
export function shares(profile: CpuProfile) {
	const parents = new Map(
		profile.nodes.flatMap((node) => (node.children ?? []).map((child) => [child, node] as const)),
	);
	const isSqlite = ({ id, callFrame: { url, functionName } }: CpuProfile['nodes'][number]) =>
		!url &&
		(functionName === 'prepare' ||
			(wrapped.has(functionName) && !!parents.get(id)?.callFrame.url.endsWith('/bench/http/server.ts')));
	const nodes = profile.nodes.map((node) =>
		isSqlite(node)
			? { ...node, callFrame: { ...node.callFrame, url: 'file:///node_modules/node-sqlite/native' } }
			: node,
	);
	return sharesOf({ ...profile, nodes }, groups, 12);
}
