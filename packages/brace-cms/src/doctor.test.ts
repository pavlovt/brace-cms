import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttp, type IncomingMessage } from 'node:http';
import { createServer as createTcp, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { openDb } from '@brace-cms/api';
import { defineConfig, type Config } from '@brace-cms/schema';
import { formatDoctor, runDoctor, type DoctorResult } from './doctor.ts';

const dirs: string[] = [];
const folder = () => {
	const dir = mkdtempSync(join(tmpdir(), 'brace-doctor-'));
	dirs.push(dir);
	return dir;
};
const closers: (() => void)[] = [];
afterEach(() => closers.splice(0).forEach((close) => close()));
afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const base = { collections: [{ slug: 'pages', fields: [{ name: 'title', type: 'text' as const }] }] };
const configOf = (extra: Record<string, unknown> = {}): Config => defineConfig({ ...base, ...extra } as Config);
const find = (results: DoctorResult[], check: string) => results.find((r) => r.check === check)!;

type Seen = { method: string; url: string; headers: IncomingMessage['headers'] };
/** A web server that answers every request with `status` and keeps what it was asked. */
async function web(status: number | ((req: IncomingMessage) => number) = 200) {
	const seen: Seen[] = [];
	const server = createHttp((req, res) => {
		seen.push({ method: req.method!, url: req.url!, headers: req.headers });
		res.writeHead(typeof status === 'function' ? status(req) : status).end();
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	closers.push(() => server.close());
	return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

/** A port that nothing listens on. */
async function closedPort() {
	const server = createTcp();
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const port = (server.address() as AddressInfo).port;
	await new Promise((resolve) => server.close(resolve));
	return port;
}

describe('environment', () => {
	it('lists what is wrong without printing a value', async () => {
		const config = configOf({
			env: { NEEDED_THING: { required: true }, SECRET_COUNT: { type: 'number', secret: true } },
		});
		const results = await runDoctor({
			config,
			dbPath: join(folder(), 'cms.db'),
			env: { SECRET_COUNT: 'hunter2-very-secret' },
		});
		const env = find(results, 'environment');
		expect(env.ok).toBe(false);
		expect(env.detail).toContain('NEEDED_THING');
		expect(env.detail).toContain('SECRET_COUNT');
		expect(env.detail).not.toContain('hunter2');
	});

	it('passes when every variable is right', async () => {
		const config = configOf({ env: { NEEDED_THING: { required: true } } });
		const results = await runDoctor({ config, dbPath: join(folder(), 'cms.db'), env: { NEEDED_THING: 'x' } });
		expect(find(results, 'environment').ok).toBe(true);
	});
});

describe('database', () => {
	it('says that there is none yet, and does not create it', async () => {
		const dir = folder();
		const dbPath = join(dir, 'data', 'cms.db');
		const results = await runDoctor({ config: configOf(), dbPath, env: {} });
		expect(find(results, 'database')).toMatchObject({ ok: true });
		expect(find(results, 'database').detail).toContain('no database');
		expect(find(results, 'webhooks')).toMatchObject({ ok: true, skipped: true });
		expect(() => new DatabaseSync(join(dir, 'data', 'cms.db'), { readOnly: true })).toThrow();
	});

	it('takes the write lock of a database and gives it back', async () => {
		const dbPath = join(folder(), 'cms.db');
		openDb(dbPath).close();
		const results = await runDoctor({ config: configOf(), dbPath, env: {} });
		expect(find(results, 'database')).toMatchObject({ ok: true });
		// the lock is free again
		const db = new DatabaseSync(dbPath);
		db.exec('BEGIN IMMEDIATE');
		db.exec('ROLLBACK');
		db.close();
	});

	it('fails when another connection holds the write lock', async () => {
		const dbPath = join(folder(), 'cms.db');
		const holder = openDb(dbPath);
		holder.exec('BEGIN IMMEDIATE');
		try {
			const results = await runDoctor({ config: configOf(), dbPath, env: {} });
			expect(find(results, 'database').ok).toBe(false);
			expect(find(results, 'database').detail).toMatch(/locked|busy/i);
		} finally {
			holder.exec('ROLLBACK');
			holder.close();
		}
	}, 15_000);

	it('fails for a file that is not a database', async () => {
		const dbPath = join(folder(), 'cms.db');
		writeFileSync(dbPath, 'this is not a database, but long enough to be read as a header'.repeat(10));
		const results = await runDoctor({ config: configOf(), dbPath, env: {} });
		expect(find(results, 'database').ok).toBe(false);
	});
});

describe('storage', () => {
	it('skips local storage after checking the uploads folder', async () => {
		const results = await runDoctor({ config: configOf(), dbPath: join(folder(), 'cms.db'), env: {} });
		expect(find(results, 'storage')).toMatchObject({ ok: true, skipped: true });
		expect(find(results, 'storage').detail).toMatch(/^local/);
	});

	const s3 = (endpoint: string) =>
		configOf({
			media: {
				storage: {
					type: 's3',
					endpoint,
					bucket: 'my-bucket',
					accessKeyId: 'AKIDKEY',
					secretAccessKey: 'shh-secret-key',
					region: 'auto',
				},
			},
		});

	it('takes a missing file as the bucket working', async () => {
		const { origin, seen } = await web(404);
		const results = await runDoctor({ config: s3(origin), dbPath: join(folder(), 'cms.db'), env: {} });
		expect(find(results, 'storage')).toMatchObject({ ok: true });
		expect(seen).toHaveLength(1);
		expect(seen[0].method).toBe('GET');
		expect(seen[0].url).toContain('/my-bucket/');
		expect(find(results, 'storage').detail).not.toContain('shh-secret-key');
	});

	it('fails when the credentials are refused', async () => {
		const { origin } = await web(403);
		const results = await runDoctor({ config: s3(origin), dbPath: join(folder(), 'cms.db'), env: {} });
		const storage = find(results, 'storage');
		expect(storage.ok).toBe(false);
		expect(storage.detail).toContain('403');
		expect(storage.detail).not.toContain('shh-secret-key');
		expect(storage.detail).not.toContain('AKIDKEY');
	});

	it('fails when the bucket is not reached', async () => {
		const port = await closedPort();
		const results = await runDoctor({
			config: s3(`http://127.0.0.1:${port}`),
			dbPath: join(folder(), 'cms.db'),
			env: {},
		});
		expect(find(results, 'storage').ok).toBe(false);
	});
});

/** A mail server that greets, accepts a login and counts the mail it is given. */
async function mailServer(refuseLogin = false) {
	const lines: string[] = [];
	const server = createTcp((socket) => {
		let buffer = '';
		socket.on('error', () => {});
		socket.write('220 fake\r\n');
		socket.on('data', (chunk) => {
			buffer += chunk.toString();
			let end: number;
			while ((end = buffer.indexOf('\r\n')) >= 0) {
				const line = buffer.slice(0, end);
				buffer = buffer.slice(end + 2);
				lines.push(line);
				if (line.startsWith('EHLO')) socket.write('250-fake\r\n250 AUTH PLAIN\r\n');
				else if (line.startsWith('AUTH')) socket.write(refuseLogin ? '535 bad login\r\n' : '235 ok\r\n');
				else if (line === 'QUIT') socket.end('221 bye\r\n');
				else socket.write('250 ok\r\n');
			}
		});
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	closers.push(() => server.close());
	return { port: (server.address() as AddressInfo).port, lines };
}

describe('email', () => {
	it('skips without email settings', async () => {
		const results = await runDoctor({ config: configOf(), dbPath: join(folder(), 'cms.db'), env: {} });
		expect(find(results, 'email')).toMatchObject({ ok: true, skipped: true });
	});

	it('shakes hands with the mail server and sends no mail', async () => {
		const { port, lines } = await mailServer();
		const config = configOf({
			email: { from: 'site@example.com', smtp: { host: '127.0.0.1', port, user: 'me', pass: 'smtp-pass-1' } },
		});
		const results = await runDoctor({ config, dbPath: join(folder(), 'cms.db'), env: {} });
		expect(find(results, 'email')).toMatchObject({ ok: true });
		expect(find(results, 'email').detail).not.toContain('smtp-pass-1');
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(lines.some((line) => line.startsWith('MAIL') || line === 'DATA')).toBe(false);
		expect(lines).toContain('QUIT');
	});

	it('fails when the login is refused', async () => {
		const { port } = await mailServer(true);
		const config = configOf({
			email: { from: 'site@example.com', smtp: { host: '127.0.0.1', port, user: 'me', pass: 'smtp-pass-1' } },
		});
		const results = await runDoctor({ config, dbPath: join(folder(), 'cms.db'), env: {} });
		const email = find(results, 'email');
		expect(email.ok).toBe(false);
		expect(email.detail).toContain('535');
		expect(email.detail).not.toContain('smtp-pass-1');
	});
});

describe('webhooks', () => {
	function withWebhooks(rows: { name: string; url: string; enabled?: number }[]) {
		const dbPath = join(folder(), 'cms.db');
		const db = openDb(dbPath);
		rows.forEach((row, i) =>
			db
				.prepare(
					'INSERT INTO webhooks (id, name, url, events, secret, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
				)
				.run(`w${i}`, row.name, row.url, '[]', 'whsec', row.enabled ?? 1, `2026-01-0${i + 1}`),
		);
		db.close();
		return dbPath;
	}

	it('skips when none is enabled', async () => {
		const dbPath = withWebhooks([{ name: 'off', url: 'http://127.0.0.1:1/x', enabled: 0 }]);
		const results = await runDoctor({ config: configOf({ webhooks: { allowPrivate: true } }), dbPath, env: {} });
		expect(find(results, 'webhooks')).toMatchObject({ ok: true, skipped: true });
	});

	it('sends a HEAD to each enabled webhook and counts any answer as reachable', async () => {
		const { origin, seen } = await web(405);
		const dead = await closedPort();
		const dbPath = withWebhooks([
			{ name: 'build', url: `${origin}/hooks/secret-path-123` },
			{ name: 'off', url: `${origin}/disabled`, enabled: 0 },
			{ name: 'gone', url: `http://127.0.0.1:${dead}/hooks/another-secret` },
		]);
		const results = await runDoctor({ config: configOf({ webhooks: { allowPrivate: true } }), dbPath, env: {} });
		expect(find(results, 'webhook build')).toMatchObject({ ok: true });
		expect(find(results, 'webhook build').detail).toBe(`${origin} answered 405`);
		expect(find(results, 'webhook gone').ok).toBe(false);
		expect(results.some((r) => r.check === 'webhook off')).toBe(false);
		expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(['HEAD /hooks/secret-path-123']);
		expect(JSON.stringify(results)).not.toContain('secret-path-123');
		expect(JSON.stringify(results)).not.toContain('another-secret');
	});

	it('refuses a private address unless the config allows it', async () => {
		const { origin, seen } = await web(200);
		const dbPath = withWebhooks([{ name: 'local', url: `${origin}/x` }]);
		const refused = await runDoctor({ config: configOf(), dbPath, env: {} });
		expect(find(refused, 'webhook local').ok).toBe(false);
		expect(seen).toHaveLength(0);
		const allowed = await runDoctor({ config: configOf({ webhooks: { allowPrivate: true } }), dbPath, env: {} });
		expect(find(allowed, 'webhook local').ok).toBe(true);
	});

	it('does not follow a redirect', async () => {
		const { origin, seen } = await web((req) => (req.url === '/start' ? 302 : 200));
		const dbPath = withWebhooks([{ name: 'moved', url: `${origin}/start` }]);
		const results = await runDoctor({ config: configOf({ webhooks: { allowPrivate: true } }), dbPath, env: {} });
		expect(find(results, 'webhook moved')).toMatchObject({ ok: true });
		expect(seen).toHaveLength(1);
	});

	it('gives up on a server that does not answer within the time', async () => {
		const server = createTcp((socket) => socket.on('error', () => {}));
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		closers.push(() => server.close());
		const dbPath = withWebhooks([
			{ name: 'slow', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/x` },
		]);
		const started = Date.now();
		const results = await runDoctor({ config: configOf({ webhooks: { allowPrivate: true } }), dbPath, env: {} });
		expect(find(results, 'webhook slow').ok).toBe(false);
		expect(Date.now() - started).toBeLessThan(9_000);
	}, 15_000);
});

describe('cache purge', () => {
	type Call = { url: string; init: Record<string, unknown> };
	const answering = (status: number) => {
		const calls: Call[] = [];
		const fetch = (async (url: string | URL, init: Record<string, unknown> = {}) => {
			calls.push({ url: String(url), init });
			return new Response(null, { status });
		}) as never;
		return { calls, fetch };
	};
	const cloudflare = configOf({ cache: { purge: { provider: 'cloudflare', zoneId: 'zone123' } } });

	it('skips without a purge config', async () => {
		const results = await runDoctor({ config: configOf(), dbPath: join(folder(), 'cms.db'), env: {} });
		expect(find(results, 'cache purge')).toMatchObject({ ok: true, skipped: true });
	});

	it('reads the Cloudflare zone with the token, once, and never prints the token', async () => {
		const { calls, fetch } = answering(200);
		const results = await runDoctor({
			config: cloudflare,
			dbPath: join(folder(), 'cms.db'),
			env: { CLOUDFLARE_API_TOKEN: 'cf-token-abc' },
			fetch,
		});
		const purge = find(results, 'cache purge');
		expect(purge.ok).toBe(true);
		expect(purge.detail).toContain('nothing was purged');
		expect(JSON.stringify(results)).not.toContain('cf-token-abc');
		expect(calls).toHaveLength(1);
		expect(calls[0].url).toBe('https://api.cloudflare.com/client/v4/zones/zone123');
		expect(calls[0].init).toMatchObject({
			method: 'GET',
			headers: { authorization: 'Bearer cf-token-abc' },
			allowPrivate: true,
		});
	});

	it('fails when the token is refused', async () => {
		const { fetch } = answering(403);
		const results = await runDoctor({
			config: cloudflare,
			dbPath: join(folder(), 'cms.db'),
			env: { CLOUDFLARE_API_TOKEN: 'cf-token-abc' },
			fetch,
		});
		expect(find(results, 'cache purge').ok).toBe(false);
		expect(find(results, 'cache purge').detail).toContain('403');
		expect(JSON.stringify(results)).not.toContain('cf-token-abc');
	});

	it('names a variable that is not set', async () => {
		const { calls, fetch } = answering(200);
		const results = await runDoctor({ config: cloudflare, dbPath: join(folder(), 'cms.db'), env: {}, fetch });
		expect(find(results, 'cache purge').ok).toBe(false);
		expect(find(results, 'cache purge').detail).toContain('CLOUDFLARE_API_TOKEN');
		expect(calls).toHaveLength(0);
	});

	it('reads the Fastly service with the key', async () => {
		const { calls, fetch } = answering(200);
		const config = configOf({ cache: { purge: { provider: 'fastly', serviceId: 'svc1', tokenEnv: 'FK' } } });
		const results = await runDoctor({ config, dbPath: join(folder(), 'cms.db'), env: { FK: 'fastly-key-1' }, fetch });
		expect(find(results, 'cache purge').ok).toBe(true);
		expect(calls[0].url).toBe('https://api.fastly.com/service/svc1');
		expect(calls[0].init).toMatchObject({ headers: { 'fastly-key': 'fastly-key-1' } });
		expect(JSON.stringify(results)).not.toContain('fastly-key-1');
	});

	it('sends a HEAD to an address of your own, which may refuse it', async () => {
		const { origin, seen } = await web(405);
		const config = configOf({
			webhooks: { allowPrivate: true },
			cache: { purge: { provider: 'url', url: `${origin}/purge?key=url-secret`, headers: { 'x-key': '{env:PK}' } } },
		});
		const results = await runDoctor({ config, dbPath: join(folder(), 'cms.db'), env: { PK: 'header-secret' } });
		expect(find(results, 'cache purge')).toMatchObject({ ok: true });
		expect(seen).toHaveLength(1);
		expect(seen[0]).toMatchObject({ method: 'HEAD', url: '/purge?key=url-secret' });
		expect(seen[0].headers['x-key']).toBe('header-secret');
		expect(JSON.stringify(results)).not.toContain('url-secret');
		expect(JSON.stringify(results)).not.toContain('header-secret');
	});

	it('fails when an address of your own is down or answers with a server error', async () => {
		const port = await closedPort();
		const down = configOf({
			webhooks: { allowPrivate: true },
			cache: { purge: { provider: 'url', url: `http://127.0.0.1:${port}/purge?key=url-secret` } },
		});
		const results = await runDoctor({ config: down, dbPath: join(folder(), 'cms.db'), env: {} });
		expect(find(results, 'cache purge').ok).toBe(false);
		expect(JSON.stringify(results)).not.toContain('url-secret');
		const { origin } = await web(502);
		const broken = configOf({
			webhooks: { allowPrivate: true },
			cache: { purge: { provider: 'url', url: `${origin}/purge` } },
		});
		expect(find(await runDoctor({ config: broken, dbPath: join(folder(), 'cms.db'), env: {} }), 'cache purge').ok).toBe(
			false,
		);
	});
});

describe('runDoctor', () => {
	it('keeps the order of the checks, and one failing check stops no other', async () => {
		const results = await runDoctor({
			config: configOf({ env: { NEEDED_THING: { required: true } } }),
			dbPath: join(folder(), 'cms.db'),
			env: {},
		});
		expect(results.map((r) => r.check)).toEqual([
			'environment',
			'database',
			'storage',
			'email',
			'ai',
			'webhooks',
			'cache purge',
		]);
		expect(results.filter((r) => !r.ok).map((r) => r.check)).toEqual(['environment']);
	});

	it('warns about an AI key that is not set, and still passes', async () => {
		const config = configOf({ ai: { provider: 'anthropic', model: 'claude-haiku-5-5' } });
		const missing = find(await runDoctor({ config, dbPath: ':memory:', env: {} }), 'ai');
		expect(missing).toMatchObject({ ok: true, warn: true });
		expect(missing.detail).toContain('ANTHROPIC_API_KEY');
		const set = find(await runDoctor({ config, dbPath: ':memory:', env: { ANTHROPIC_API_KEY: 'x' } }), 'ai');
		expect(set).toMatchObject({ ok: true });
		expect(set.warn).toBeUndefined();
		expect(find(await runDoctor({ config: configOf(), dbPath: ':memory:', env: {} }), 'ai')).toMatchObject({
			ok: true,
			skipped: true,
		});
		expect(formatDoctor([{ check: 'ai', ok: true, warn: true, detail: 'x' }])).toBe('warn  ai  x');
	});

	it('prints one line for each result', () => {
		const lines = formatDoctor([
			{ check: 'environment', ok: true, detail: '3 variables checked' },
			{ check: 'storage', ok: true, skipped: true, detail: 'local' },
			{ check: 'webhook x', ok: false, detail: 'down' },
		]).split('\n');
		expect(lines).toEqual([
			'ok    environment  3 variables checked',
			'skip  storage      local',
			'FAIL  webhook x    down',
		]);
	});
});

describe('the command', () => {
	// bundled from source into a folder of its own, as cli.test.ts does
	const work = mkdtempSync(join(tmpdir(), 'brace-doctor-cli-'));
	const cli = join(work, 'cli.mjs');
	beforeAll(async () => {
		mkdirSync(join(work, 'admin'));
		await build({
			entryPoints: [fileURLToPath(new URL('./cli.ts', import.meta.url))],
			outfile: cli,
			bundle: true,
			platform: 'node',
			format: 'esm',
			target: 'node24',
			logLevel: 'error',
			external: ['node:*'],
			banner: { js: "import { createRequire as __bcr } from 'node:module';\nconst require = __bcr(import.meta.url);" },
		});
	}, 60_000);
	afterAll(() => rmSync(work, { recursive: true, force: true }));

	const { CMS_DB: _db, PORT: _port, HOST: _host, CMS_API_URL: _url, ...clean } = process.env;
	const run = (cwd: string, args: string[], env: Record<string, string> = {}) =>
		spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', env: { ...clean, ...env }, timeout: 30_000 });
	const project = (config: string) => {
		const dir = folder();
		writeFileSync(join(dir, 'cms.config.mjs'), config);
		return dir;
	};
	const model = (extra = '') =>
		`export default { collections: [{ slug: "pages", fields: [{ name: "title", type: "text" }] }]${extra} };\n`;

	it('exits 0 when every check passes, with a line for each', () => {
		const dir = project(model());
		const res = run(dir, ['doctor']);
		expect(res.status, res.stderr).toBe(0);
		const lines = res.stdout.trim().split('\n');
		expect(lines.map((l) => l.split(/\s+/)[0])).toEqual(['ok', 'ok', 'skip', 'skip', 'skip', 'skip', 'skip']);
		expect(res.stdout).toContain('environment');
		// a check changes nothing: the database is still not there
		expect(() => new DatabaseSync(join(dir, 'data', 'cms.db'), { readOnly: true })).toThrow();
	});

	it('exits 1 when a check fails, and never prints the value of a variable', () => {
		const dir = project(
			model(', env: { NEEDED_THING: { required: true }, SECRET_PORT: { type: "port", secret: true } }'),
		);
		const res = run(dir, ['doctor'], { SECRET_PORT: 'my-secret-value' });
		expect(res.status).toBe(1);
		expect(res.stdout).toMatch(/^FAIL {2}environment/m);
		expect(res.stdout).toContain('NEEDED_THING');
		expect(res.stdout).not.toContain('my-secret-value');
	});

	it('prints JSON with --json, and reads the database of --db', () => {
		const dir = project(model());
		openDb(join(dir, 'other.db')).close();
		const res = run(dir, ['doctor', '--json', '--db', 'other.db']);
		expect(res.status, res.stderr).toBe(0);
		const results = JSON.parse(res.stdout) as DoctorResult[];
		expect(results.map((r) => r.check)).toContain('database');
		expect(results.find((r) => r.check === 'database')!.detail).toContain('other.db');
	});

	it('exits 2 when it cannot run', () => {
		const empty = folder();
		expect(run(empty, ['doctor']).status).toBe(2);
		expect(run(project(model()), ['doctor', 'extra']).status).toBe(2);
		expect(run(project(model()), ['doctor', '--nope']).status).toBe(2);
		const broken = run(
			project('export default { collections: [{ slug: "a", fields: [] }, { slug: "a", fields: [] }] };\n'),
			['doctor'],
		);
		expect(broken.status).toBe(2);
		expect(broken.stderr).toMatch(/^brace-cms: could not load/);
	});

	it('keeps the other commands at exit code 1', () => {
		expect(run(folder(), ['types']).status).toBe(1);
		expect(run(project(model()), ['types', '--json']).status).toBe(1);
	});
});
