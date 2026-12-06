// Times the API's common requests on a database of 1,000 to 100,000 posts, and prints a markdown table.
// Run: pnpm bench [-- --sizes=1000,10000]. Not part of the tests: the numbers depend on the machine.
import { defineConfig } from '@brace-cms/schema';
import { createApp } from '../src/app.ts';
import { openDb } from '../src/db.ts';

const sizes = (process.argv.find((a) => a.startsWith('--sizes='))?.slice(8) ?? '1000,10000,100000').split(',').map(Number);
const runs = 20;
const categories = ['news', 'guide', 'release', 'story', 'note'];
const words = ['database', 'backup', 'release', 'editor', 'schema', 'cache', 'index', 'search', 'media', 'access', 'draft', 'publish'];

const config = defineConfig({
	collections: [
		{ slug: 'authors', access: { read: 'public' }, fields: [{ name: 'name', type: 'text', required: true }] },
		{
			slug: 'posts',
			access: { read: 'public' },
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'body', type: 'textarea' },
				{ name: 'rank', type: 'number', index: true },
				{ name: 'category', type: 'select', options: categories.map((value) => ({ value })), index: true },
				{ name: 'author', type: 'relation', to: 'authors', index: true },
			],
		},
	],
});

/**
 * Statements that may scan a table or sort without an index, matched by a piece of their SQL, with the reason.
 * Everything else must be served by an index, so a new full scan fails the benchmark.
 */
const allowed: Record<string, string> = {
	'FROM automations': 'a handful of rows, read on every write to find the automations that match',
	'entries_search MATCH': 'the matches of a search are sorted, and only the matches',
	'instr(data, ?)': 'reverse relations read every entry of the collection, until the references table',
};

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const p95 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * 0.95))];

async function bench(size: number) {
	const db = openDb(':memory:');
	// remember every statement a request runs, to check its query plan below
	const ran = new Set<string>();
	const explain = db.prepare.bind(db);
	db.prepare = (sql: string) => {
		const statement = explain(sql);
		for (const method of ['run', 'get', 'all'] as const) {
			const original = statement[method].bind(statement) as (...args: never[]) => unknown;
			statement[method] = ((...args: never[]) => (ran.add(sql), original(...args))) as never;
		}
		return statement;
	};
	const app = createApp({ config, db });
	const setup = await app.request('/api/auth/setup', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ email: 'bench@example.test', password: 'bench-password-1' }),
	});
	const { token } = (await setup.json()) as { token: string };
	const as = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

	// straight into the table, in one transaction: seeding through the API would take minutes
	const insert = db.prepare(
		'INSERT INTO entries (id, collection, data, created_at, updated_at, published, published_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
	);
	const at = new Date().toISOString();
	db.exec('BEGIN');
	for (let i = 0; i < 100; i++) {
		const data = JSON.stringify({ name: `Author ${i}` });
		insert.run(`a${i}`, 'authors', data, at, at, data, at);
	}
	for (let i = 0; i < size; i++) {
		const data = JSON.stringify({
			title: `Post ${i} about ${words[i % words.length]}`,
			body: `${words[(i * 7) % words.length]} ${words[(i * 5) % words.length]} text of the post number ${i}`,
			rank: i,
			category: categories[i % categories.length],
			author: `a${i % 100}`,
		});
		insert.run(`p${i}`, 'posts', data, at, at, data, new Date(Date.parse(at) - i * 60_000).toISOString());
	}
	db.exec('COMMIT');

	const cursor = (key: number, id: string) => Buffer.from(JSON.stringify([key, id])).toString('base64url');
	const mid = Math.floor(size / 2);
	let created = 0;
	const cases: [string, () => Promise<Response>][] = [
		['list, first page', () => app.request('/api/posts?limit=20')],
		['list, sorted by an indexed field', () => app.request('/api/posts?sort=-rank&limit=20')],
		['where on an indexed field', () => app.request(`/api/posts?where[category][eq]=guide&sort=-rank&limit=20`)],
		['page 50', () => app.request('/api/posts?sort=rank&limit=20&page=50')],
		['cursor from the middle', () => app.request(`/api/posts?sort=rank&limit=20&after=${cursor(mid, `p${mid}`)}`)],
		['list, no total', () => app.request('/api/posts?limit=20&total=0')],
		['search', () => app.request('/api/posts?search=database backup&limit=20')],
		['list with depth=2', () => app.request('/api/posts?limit=20&depth=2')],
		['where an author is used', () => app.request('/api/authors/a5/references', { headers: as })],
		['read one', () => app.request(`/api/posts/p${mid}`)],
		['create', () => app.request('/api/posts', { method: 'POST', headers: as, body: JSON.stringify({ title: `New ${created++}` }) })],
		['patch', () => app.request(`/api/posts/p${mid}`, { method: 'PATCH', headers: as, body: JSON.stringify({ rank: mid }) })],
	];
	const rows = [];
	const scans: string[] = [];
	const tables = new Set((explain("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name));
	for (const [name, send] of cases) {
		ran.clear();
		await send();
		for (const sql of ran) {
			if (/^\s*(PRAGMA|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)/i.test(sql)) continue;
			let plan: { detail: string }[];
			try {
				plan = explain(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[];
			} catch {
				continue; // not a statement that can be explained, such as an insert into a virtual table
			}
			for (const { detail } of plan) {
				// a full scan of a real table, or a sort that no index gives in order
				const table = /^SCAN (\w+)$/.exec(detail)?.[1] ?? (detail.includes('TEMP B-TREE FOR ORDER BY') ? 'sort' : undefined);
				if (table && (table === 'sort' || tables.has(table)) && !Object.keys(allowed).some((part) => sql.includes(part))) {
					scans.push(`${size} posts, ${name}: ${detail}
    ${sql.replace(/\s+/g, ' ').trim().slice(0, 200)}`);
				}
			}
		}
		const times = [];
		for (let i = 0; i < runs; i++) {
			const started = performance.now();
			const res = await send();
			times.push(performance.now() - started);
			if (res.status >= 400) throw new Error(`${name}: ${res.status} ${await res.text()}`);
			await res.arrayBuffer();
		}
		rows.push({ name, median: median(times), p95: p95(times) });
	}
	db.close();
	return { rows, scans };
}

const results = new Map<number, Awaited<ReturnType<typeof bench>>>();
for (const size of sizes) results.set(size, await bench(size));

const names = results.get(sizes[0])!.rows.map((r) => r.name);
const fmt = (ms: number) => (ms < 10 ? ms.toFixed(1) : Math.round(ms).toString());
console.log(`| Request (median / p95, ms) | ${sizes.map((s) => `${s.toLocaleString('en')} posts`).join(' | ')} |`);
console.log(`|---|${sizes.map(() => '---').join('|')}|`);
for (const [i, name] of names.entries()) {
	console.log(`| ${name} | ${sizes.map((s) => `${fmt(results.get(s)!.rows[i].median)} / ${fmt(results.get(s)!.rows[i].p95)}`).join(' | ')} |`);
}

const scans = [...results.values()].flatMap((r) => r.scans);
if (scans.length) {
	console.error(`\nA query reads a whole table, so it gets slower as the table grows:\n  ${scans.join('\n  ')}`);
	process.exitCode = 1;
}
