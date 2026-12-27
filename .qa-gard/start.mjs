// Starts a test copy of the built brace-cms for qa-gard: every start makes a fresh database in
// .qa-gard/.run with the test account of test-account.env, a few entries and 501 visitor accounts.
// Needs `pnpm build`. It listens on this computer only.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const cli = here('../packages/brace-cms/dist/cli.js');
const run = here('./.run/');
const db = `${run}cms.db`;
const port = '4610';
const setupPort = '4611';

if (!existsSync(cli)) {
	console.error(`No ${cli}: run pnpm build first.`);
	process.exit(1);
}

const account = Object.fromEntries(
	readFileSync(here('./test-account.env'), 'utf8')
		.split(/\r?\n/)
		.filter((line) => line.includes('=') && !line.startsWith('#'))
		.map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
);

const serve = (on, env) =>
	spawn(
		process.execPath,
		[cli, 'start', '--config', here('./cms.config.ts'), '--db', db, '--port', on, '--host', '127.0.0.1'],
		{ stdio: 'inherit', env },
	);

async function api(path, token, body) {
	const res = await fetch(`http://127.0.0.1:${setupPort}${path}`, {
		method: body ? 'POST' : 'GET',
		headers: {
			...(body ? { 'content-type': 'application/json' } : {}),
			...(token ? { authorization: `Bearer ${token}` } : {}),
		},
		...(body ? { body: JSON.stringify(body) } : {}),
	});
	if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
	return res.json();
}

async function seed() {
	// the seeding server has no seeded bug, so every run starts from the same data
	const { BRACE_SEEDED_BUG: _, ...env } = process.env;
	const server = serve(setupPort, env);
	try {
		for (let attempt = 0; ; attempt++) {
			try {
				await api('/api/auth/status');
				break;
			} catch (error) {
				if (attempt === 100 || server.exitCode !== null) throw error;
				await new Promise((wait) => setTimeout(wait, 100));
			}
		}
		const { token } = await api('/api/auth/setup', null, {
			email: account.QA_GARD_ACCOUNT_ADMIN_USERNAME,
			password: account.QA_GARD_ACCOUNT_ADMIN_PASSWORD,
		});
		const author = await api('/api/authors', token, { name: 'Ann Author', email: 'ann@example.com' });
		for (const title of ['Welcome to the site', 'Spring opening hours', 'A short guide to our shop']) {
			await api('/api/posts', token, { title, author: author.id });
		}
	} finally {
		const closed = new Promise((done) => server.once('exit', done));
		if (server.exitCode === null) {
			server.kill();
			await closed;
		}
	}

	const database = new DatabaseSync(db);
	const add = database.prepare('INSERT INTO visitors (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)');
	database.exec('BEGIN');
	// the oldest account, and 500 newer ones
	add.run('visitor-first', 'first.customer@example.com', 'none', '2025-01-02T09:00:00.000Z');
	for (let n = 1; n <= 500; n++) {
		const number = String(n).padStart(3, '0');
		const at = new Date(Date.UTC(2025, 1, 1) + n * 3_600_000).toISOString();
		add.run(`visitor-${number}`, `customer-${number}@example.com`, 'none', at);
	}
	database.exec('COMMIT');
	database.close();
}

rmSync(run, { recursive: true, force: true, maxRetries: 5 });
mkdirSync(run, { recursive: true });
await seed();

const server = serve(port, process.env);
server.on('exit', (code) => process.exit(code ?? 0));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.kill(signal));
