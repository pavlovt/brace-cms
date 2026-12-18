import { spawnSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { compare, DiffError, formatDiff, runDiff, statusUrl, type EnvironmentStatus } from './diff.ts';

const variable = (name: string, extra: Record<string, unknown> = {}) => ({
	name,
	source: 'env',
	type: 'string',
	required: false,
	secret: false,
	set: true,
	valid: true,
	...extra,
});
const status = (extra: Partial<EnvironmentStatus> = {}): EnvironmentStatus => ({
	version: '0.28.0',
	nodeEnv: 'production',
	variables: [variable('SITE_NAME', { value: 'Shop' }), variable('SMTP_PASS', { secret: true })],
	config: [{ path: 'email.host', secret: false, set: true }],
	settings: { flags: { checkout: true } },
	...extra,
});

const closers: (() => void)[] = [];
afterEach(() => closers.splice(0).forEach((close) => close()));

type Seen = { url: string; authorization?: string };
/** A server that answers the status request with `reply`, and keeps what it was asked. */
async function server(reply: (req: IncomingMessage) => { status?: number; body?: unknown; raw?: string }) {
	const seen: Seen[] = [];
	const http = createServer((req, res) => {
		seen.push({ url: req.url!, authorization: req.headers.authorization });
		const { status: code = 200, body, raw } = reply(req);
		res.writeHead(code, { 'content-type': 'application/json' }).end(raw ?? JSON.stringify(body));
	});
	await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
	closers.push(() => http.close());
	return { url: `http://127.0.0.1:${(http.address() as AddressInfo).port}`, seen };
}
const serving = (body: unknown) => server(() => ({ body }));

const tokens = { tokenA: 'token-a-SECRETISH', tokenB: 'token-b-SECRETISH' };

describe('statusUrl', () => {
	it('takes the server address with or without /api and a trailing slash', () => {
		for (const input of ['https://a.test', 'https://a.test/', 'https://a.test/api', 'https://a.test/api/'])
			expect(statusUrl(input).href).toBe('https://a.test/api/configuration/environment');
		expect(statusUrl('https://a.test/cms/api/?x=1#y').href).toBe('https://a.test/cms/api/configuration/environment');
	});

	it('refuses what is not an http(s) address, or holds a password', () => {
		expect(() => statusUrl('nope')).toThrow(DiffError);
		expect(() => statusUrl('ftp://a.test')).toThrow(/http or https/);
		expect(() => statusUrl('https://user:pw@a.test')).toThrow(/CMS_TOKEN_A/);
	});
});

describe('compare', () => {
	const diff = (a: EnvironmentStatus, b: EnvironmentStatus, ignore: string[] = []) =>
		compare(a, b, 'a.test', 'b.test', ignore);

	it('finds nothing in two equal statuses, and shows version and NODE_ENV only as info', () => {
		const result = diff(status(), status({ version: '0.29.0', nodeEnv: 'staging' }));
		expect(result.differences).toEqual([]);
		expect(formatDiff(result)).toContain('version: a.test = 0.28.0, b.test = 0.29.0');
		expect(formatDiff(result)).toContain('NODE_ENV: a.test = production, b.test = staging');
	});

	it('reports variables that are only on one side', () => {
		const result = diff(status(), status({ variables: [variable('SITE_NAME', { value: 'Shop' }), variable('EXTRA')] }));
		expect(result.differences).toEqual([
			{ kind: 'variable', name: 'SMTP_PASS', problem: 'only-in-a' },
			{ kind: 'variable', name: 'EXTRA', problem: 'only-in-b' },
		]);
	});

	it('reports a variable that is set on one side only, without also comparing its value', () => {
		const result = diff(
			status(),
			status({
				variables: [variable('SITE_NAME', { set: false, valid: false }), variable('SMTP_PASS', { secret: true })],
			}),
		);
		expect(result.differences).toEqual([{ kind: 'variable', name: 'SITE_NAME', problem: 'set', a: true, b: false }]);
		expect(formatDiff(result)).toContain('SITE_NAME: set in a.test, missing in b.test');
	});

	it('reports a variable that is valid on one side only', () => {
		const result = diff(status(), status({ variables: [variable('SITE_NAME', { value: 'Shop', valid: false })] }));
		expect(result.differences).toContainEqual({
			kind: 'variable',
			name: 'SITE_NAME',
			problem: 'valid',
			a: true,
			b: false,
		});
	});

	it('prints both values of a non-secret variable that differs', () => {
		const result = diff(
			status(),
			status({ variables: [variable('SITE_NAME', { value: 'Store' }), variable('SMTP_PASS', { secret: true })] }),
		);
		expect(result.differences).toEqual([
			{ kind: 'variable', name: 'SITE_NAME', problem: 'value', a: 'Shop', b: 'Store' },
		]);
		expect(formatDiff(result)).toContain('SITE_NAME: a.test = Shop, b.test = Store');
	});

	it('never compares or prints a secret value, even one a server sent', () => {
		const a = status({ variables: [variable('SMTP_PASS', { secret: true, value: 'hunter2-a' })] });
		const b = status({ variables: [variable('SMTP_PASS', { secret: true, value: 'hunter2-b' })] });
		const result = diff(a, b);
		expect(result.differences).toEqual([]);
		expect(JSON.stringify(result)).not.toContain('hunter2');
	});

	it('reports config paths that are set on one side only', () => {
		const result = diff(
			status(),
			status({
				config: [
					{ path: 'email.host', set: false },
					{ path: 'media.storage', set: true },
				],
			}),
		);
		expect(result.differences).toEqual([
			{ kind: 'config', path: 'email.host', a: true, b: false },
			{ kind: 'config', path: 'media.storage', a: false, b: true },
		]);
	});

	it('reports flags that differ, with both values, and flags that are on one side only', () => {
		const result = diff(
			status({ settings: { flags: { checkout: true, banner: 'x' } } }),
			status({ settings: { flags: { checkout: false, constructor: 1 } } }),
		);
		expect(result.differences).toEqual([
			{ kind: 'flag', key: 'checkout', a: true, b: false },
			{ kind: 'flag', key: 'banner', a: 'x', b: undefined },
			{ kind: 'flag', key: 'constructor', a: undefined, b: 1 },
		]);
		const text = formatDiff(result);
		expect(text).toContain('checkout: a.test = true, b.test = false');
		expect(text).toContain('banner: a.test = x, b.test = missing');
	});

	it('leaves out the variables named by ignore', () => {
		const b = status({
			variables: [variable('SITE_NAME', { value: 'Store' }), variable('SMTP_PASS', { secret: true })],
		});
		expect(diff(status(), b, ['SITE_NAME']).differences).toEqual([]);
	});

	it('handles variable names such as __proto__ and constructor', () => {
		const result = diff(
			status({ variables: [variable('__proto__'), variable('constructor')] }),
			status({ variables: [] }),
		);
		expect(result.differences.map((d) => d.kind === 'variable' && d.name)).toEqual(['__proto__', 'constructor']);
	});
});

describe('runDiff', () => {
	it('reads both servers with their own token, and builds labels from the hostnames', async () => {
		const a = await serving(status());
		const b = await serving(status({ version: '0.27.0' }));
		const result = await runDiff({ urlA: a.url, urlB: `${b.url}/api/`, ...tokens });
		expect(result.differences).toEqual([]);
		expect(result.a).toBe(new URL(a.url).host);
		expect(result.b).toBe(new URL(b.url).host);
		expect(a.seen).toEqual([{ url: '/api/configuration/environment', authorization: `Bearer ${tokens.tokenA}` }]);
		expect(b.seen).toEqual([{ url: '/api/configuration/environment', authorization: `Bearer ${tokens.tokenB}` }]);
		expect(JSON.stringify(result)).not.toContain('SECRETISH');
	});

	it('names the key setting on 401 and 403, and the variable of the token', async () => {
		const ok = await serving(status());
		for (const code of [401, 403]) {
			const refusing = await server(() => ({ status: code, body: { error: 'no' } }));
			const err = await runDiff({ urlA: ok.url, urlB: refusing.url, ...tokens }).catch((e) => e);
			expect(err).toBeInstanceOf(DiffError);
			expect(err.message).toContain('CMS_TOKEN_B');
			expect(err.message).toContain('"environment"');
			expect(err.message).not.toContain('SECRETISH');
		}
	});

	it('fails on an answer that is not JSON, not a status, or an error status', async () => {
		const ok = await serving(status());
		const html = await server(() => ({ raw: '<html>' }));
		await expect(runDiff({ urlA: ok.url, urlB: html.url, ...tokens })).rejects.toThrow(/did not answer with JSON/);
		const other = await serving({ hello: 'world' });
		await expect(runDiff({ urlA: ok.url, urlB: other.url, ...tokens })).rejects.toThrow(/environment status/);
		const broken = await server(() => ({ status: 500, body: {} }));
		await expect(runDiff({ urlA: ok.url, urlB: broken.url, ...tokens })).rejects.toThrow(/answered 500/);
	});

	it('refuses a redirect', async () => {
		const ok = await serving(status());
		const target = await serving(status());
		const redirecting = await new Promise<string>((resolve) => {
			const http = createServer((_, res) =>
				res.writeHead(302, { location: `${target.url}/api/configuration/environment` }).end(),
			);
			http.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(http.address() as AddressInfo).port}`));
			closers.push(() => http.close());
		});
		await expect(runDiff({ urlA: ok.url, urlB: redirecting, ...tokens })).rejects.toThrow(/could not reach|redirect/);
		expect(target.seen).toEqual([]);
	});

	it('fails when a server cannot be reached', async () => {
		const ok = await serving(status());
		const err = await runDiff({ urlA: ok.url, urlB: 'http://127.0.0.1:1', ...tokens }).catch((e) => e);
		expect(err).toBeInstanceOf(DiffError);
		expect(err.message).toContain('http://127.0.0.1:1');
	});

	it('fails on a bad address before asking anyone', async () => {
		const ok = await serving(status());
		await expect(runDiff({ urlA: ok.url, urlB: 'not a url', ...tokens })).rejects.toThrow(/not a web address/);
		expect(ok.seen).toEqual([]);
	});
});

describe('the command', () => {
	const work = mkdtempSync(join(tmpdir(), 'brace-diff-cli-'));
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

	const { CMS_TOKEN_A: _a, CMS_TOKEN_B: _b, CMS_DB: _db, PORT: _port, ...clean } = process.env;
	/** Asynchronous, as the servers of the test live in this process. */
	const run = (
		args: string[],
		env: Record<string, string> = { CMS_TOKEN_A: tokens.tokenA, CMS_TOKEN_B: tokens.tokenB },
	) =>
		new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
			const child = spawn(process.execPath, [cli, ...args], { cwd: work, env: { ...clean, ...env } });
			let stdout = '';
			let stderr = '';
			child.stdout.on('data', (d) => (stdout += d));
			child.stderr.on('data', (d) => (stderr += d));
			child.on('close', (code) => resolve({ status: code, stdout, stderr }));
		});

	it('exits 0 for two equal environments', async () => {
		const a = await serving(status());
		const b = await serving(status());
		const res = await run(['config', 'diff', a.url, b.url]);
		expect(res.status, res.stderr).toBe(0);
		expect(res.stdout).toContain('have the same environment');
	});

	it('exits 1 with a line for each difference, and prints no secret and no token', async () => {
		const a = await serving(
			status({
				variables: [
					variable('SITE_NAME', { value: 'Shop' }),
					variable('SMTP_PASS', { secret: true, value: 'hunter2' }),
				],
			}),
		);
		const b = await serving(
			status({
				variables: [
					variable('SITE_NAME', { value: 'Store' }),
					variable('SMTP_PASS', { secret: true, set: false, valid: false }),
				],
				settings: { flags: { checkout: false } },
			}),
		);
		const res = await run(['config', 'diff', `${a.url}/api`, b.url]);
		expect(res.status, res.stderr).toBe(1);
		expect(res.stdout).toContain('SITE_NAME');
		expect(res.stdout).toContain('= Shop');
		expect(res.stdout).toContain('SMTP_PASS: set in');
		expect(res.stdout).toContain('checkout');
		for (const out of [res.stdout, res.stderr]) {
			expect(out).not.toContain('hunter2');
			expect(out).not.toContain('SECRETISH');
		}
	});

	it('skips the variables of --ignore, which may be repeated', async () => {
		const a = await serving(status());
		const b = await serving(
			status({ variables: [variable('SITE_NAME', { value: 'Store' }), variable('PORT', { value: '1' })] }),
		);
		const res = await run([
			'config',
			'diff',
			a.url,
			b.url,
			'--ignore',
			'SITE_NAME',
			'--ignore',
			'PORT',
			'--ignore',
			'SMTP_PASS',
		]);
		expect(res.status, res.stderr).toBe(0);
	});

	it('prints the structured result with --json', async () => {
		const a = await serving(status());
		const b = await serving(status({ config: [] }));
		const res = await run(['config', 'diff', a.url, b.url, '--json']);
		expect(res.status).toBe(1);
		const json = JSON.parse(res.stdout);
		expect(json.differences).toEqual([{ kind: 'config', path: 'email.host', a: true, b: false }]);
		expect(json.a).toBe(new URL(a.url).host);
		expect(res.stdout).not.toContain('SECRETISH');
	});

	it('exits 2 when a token is missing, and names the variable', async () => {
		const a = await serving(status());
		const noB = await run(['config', 'diff', a.url, a.url], { CMS_TOKEN_A: tokens.tokenA });
		expect(noB.status).toBe(2);
		expect(noB.stderr).toContain('CMS_TOKEN_B');
		const noA = await run(['config', 'diff', a.url, a.url], { CMS_TOKEN_B: tokens.tokenB });
		expect(noA.status).toBe(2);
		expect(noA.stderr).toContain('CMS_TOKEN_A');
		expect(a.seen).toEqual([]);
	});

	it('exits 2 with the hint for a refused token', async () => {
		const a = await serving(status());
		const b = await server(() => ({ status: 403, body: { error: 'forbidden' } }));
		const res = await run(['config', 'diff', a.url, b.url]);
		expect(res.status).toBe(2);
		expect(res.stderr).toContain('"environment"');
		expect(res.stderr).not.toContain('SECRETISH');
	});

	it('exits 2 for a bad address, a missing argument and an unknown subcommand', async () => {
		expect((await run(['config', 'diff', 'nope', 'also nope'])).status).toBe(2);
		expect((await run(['config', 'diff', 'http://127.0.0.1:1'])).status).toBe(2);
		const unknown = await run(['config', 'show']);
		expect(unknown.status).toBe(2);
		expect(unknown.stderr).toContain('usage: brace-cms config diff');
		expect((await run(['config'])).status).toBe(2);
	});

	it('exits 2 for a server that cannot be reached', async () => {
		const res = await run(['config', 'diff', 'http://127.0.0.1:1', 'http://127.0.0.1:1']);
		expect(res.status).toBe(2);
		expect(res.stderr).toContain('could not reach');
	});

	it('keeps --json and --ignore for the commands they belong to', () => {
		const res = spawnSync(process.execPath, [cli, 'types', '--ignore', 'X'], {
			cwd: work,
			encoding: 'utf8',
			env: clean,
		});
		expect(res.status).toBe(1);
		expect(res.stderr).toContain('--ignore goes with config diff');
	});
});
