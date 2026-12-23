import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// The CLI is bundled from source into a folder of its own, so these tests need no `pnpm build`. The admin is a
// stub: it is only loaded when a server starts.
const work = mkdtempSync(join(tmpdir(), 'brace-cli-'));
const cli = join(work, 'cli.mjs');

beforeAll(async () => {
	mkdirSync(join(work, 'admin'));
	writeFileSync(join(work, 'admin', 'handler.js'), "export const handler = (_req, res) => res.end('admin');\n");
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

const dirs: string[] = [];
/** A project folder with a cms.config.mjs in it. */
function project(
	config = 'export default { collections: [{ slug: "pages", fields: [{ name: "title", type: "text" }] }] };\n',
) {
	const dir = mkdtempSync(join(tmpdir(), 'brace-project-'));
	dirs.push(dir);
	writeFileSync(join(dir, 'cms.config.mjs'), config);
	return dir;
}
afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const { CMS_DB: _db, PORT: _port, HOST: _host, CMS_API_URL: _url, ...clean } = process.env;
const run = (cwd: string, args: string[], env: Record<string, string> = {}, input?: string) =>
	spawnSync(process.execPath, [cli, ...args], {
		cwd,
		encoding: 'utf8',
		env: { ...clean, ...env },
		timeout: 30_000,
		input,
	});

describe('loading the config', () => {
	it('reports a content model that defineConfig refuses, like any other problem with it', () => {
		const dir = project('export default { collections: [{ slug: "a", fields: [] }, { slug: "a", fields: [] }] };\n');
		const res = run(dir, ['types']);
		expect(res.status).toBe(1);
		expect(res.stderr).toMatch(/^brace-cms: /);
		expect(res.stderr).not.toContain('node:internal');
	});
});

describe('settings from the environment', () => {
	it('takes an empty CMS_DB as unset', () => {
		const dir = project();
		const res = run(dir, ['backup'], { CMS_DB: '' });
		expect(res.status).toBe(1);
		expect(res.stderr).toContain(join(dir, 'data', 'cms.db'));
	});
});

describe('one-shot commands', () => {
	it('close the database, so its write-ahead log is gone', () => {
		const dir = project();
		writeFileSync(
			join(dir, 'cms.seed.json'),
			JSON.stringify({ entries: [{ collection: 'pages', data: { title: 'Home' } }] }),
		);
		const res = run(dir, ['seed']);
		expect(res.status, res.stderr).toBe(0);
		expect(existsSync(join(dir, 'data', 'cms.db'))).toBe(true);
		expect(existsSync(join(dir, 'data', 'cms.db-wal'))).toBe(false);
	});
});

/** Starts `start` with the arguments, and resolves with the child once it says it is listening. */
async function serve(cwd: string, args: string[], env: Record<string, string> = {}) {
	const child = spawn(process.execPath, [cli, ...args], {
		cwd,
		env: { ...clean, ...env },
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	let out = '';
	const listening = new Promise<void>((resolve, reject) => {
		child.stdout.on('data', (chunk) => {
			out += chunk;
			if (out.includes('brace-cms on')) resolve();
		});
		child.stderr.on('data', (chunk) => (out += chunk));
		child.on('exit', () => reject(new Error(`stopped: ${out}`)));
	});
	await listening;
	return { child, out: () => out };
}

/** A free port: asked of the system, then given back. */
async function freePort() {
	const { createServer } = await import('node:net');
	return new Promise<number>((resolve) => {
		const probe = createServer().listen(0, '127.0.0.1', () => {
			const port = (probe.address() as { port: number }).port;
			probe.close(() => resolve(port));
		});
	});
}

describe('the address it listens on', () => {
	it('is the one of --host', async () => {
		const port = await freePort();
		const { child, out } = await serve(project(), ['start', '--port', String(port), '--host', '127.0.0.1']);
		try {
			expect(out()).toContain(`http://127.0.0.1:${port}`);
			expect((await fetch(`http://127.0.0.1:${port}/api/auth/status`)).status).toBe(200);
		} finally {
			child.kill();
		}
	});

	it('is the one of HOST', async () => {
		const port = await freePort();
		const { child, out } = await serve(project(), ['start', '--port', String(port)], { HOST: '127.0.0.1' });
		try {
			expect(out()).toContain(`http://127.0.0.1:${port}`);
			expect((await fetch(`http://127.0.0.1:${port}/api/auth/status`)).status).toBe(200);
		} finally {
			child.kill();
		}
	});

	it('is this computer only in dev, so --host is refused there', () => {
		const res = run(project(), ['dev', '--host', '0.0.0.0']);
		expect(res.status).toBe(1);
		expect(res.stderr).toContain('--host');
	});
});

describe('arguments and exit codes', () => {
	it('prints the help and exits 0 for --help and -h', () => {
		for (const flag of ['--help', '-h']) {
			const res = run(project(), [flag]);
			expect(res.status).toBe(0);
			expect(res.stdout).toContain('Usage: brace-cms');
		}
	});

	it('prints the package version for --version', () => {
		// the CLI reads ../package.json, so the bundle is copied next to one
		mkdirSync(join(work, 'pkg', 'dist'), { recursive: true });
		copyFileSync(cli, join(work, 'pkg', 'dist', 'cli.mjs'));
		writeFileSync(join(work, 'pkg', 'package.json'), '{"version":"9.8.7"}');
		const res = spawnSync(process.execPath, [join(work, 'pkg', 'dist', 'cli.mjs'), '--version'], {
			encoding: 'utf8',
			env: clean,
		});
		expect(res.status, res.stderr).toBe(0);
		expect(res.stdout.trim()).toBe('9.8.7');
	});

	it('refuses an unknown option, with the help', () => {
		const res = run(project(), ['--nope']);
		expect(res.status).toBe(1);
		expect(res.stderr).toMatch(/^brace-cms: /);
		expect(res.stderr).toContain('Usage: brace-cms');
	});

	it('refuses an unknown command, too many arguments and an import with no file', () => {
		const dir = project();
		for (const args of [['frobnicate'], ['types', 'extra'], ['import'], ['send-test-email']]) {
			const res = run(dir, args);
			expect(res.status, args.join(' ')).toBe(1);
			expect(res.stderr).toContain('unknown command');
		}
	});

	it('says so when there is no content model', () => {
		const dir = mkdtempSync(join(tmpdir(), 'brace-empty-'));
		dirs.push(dir);
		const res = run(dir, ['types']);
		expect(res.status).toBe(1);
		expect(res.stderr).toContain('no content model found');
	});

	it('does not fall back to another config when --config names a missing file', () => {
		const dir = project();
		const res = run(dir, ['types', '--config', join(dir, 'missing.mjs')]);
		expect(res.status).toBe(1);
		expect(res.stderr).toContain('no content model found');
	});

	it('refuses an invalid port from --port and from PORT, and takes an empty PORT as unset', async () => {
		const dir = project();
		for (const res of [
			run(dir, ['start', '--port', 'abc']),
			run(dir, ['start'], { PORT: 'abc' }),
			run(dir, ['start', '--port', '0']),
		]) {
			expect(res.status).toBe(1);
			expect(res.stderr).toContain('invalid port');
		}
		const port = await freePort();
		const { child, out } = await serve(dir, ['start', '--host', '127.0.0.1'], { PORT: String(port) });
		try {
			expect(out()).toContain(`http://127.0.0.1:${port}`);
		} finally {
			child.kill();
		}
	});

	it('refuses a port above 65535 before it opens the database', () => {
		const dir = project();
		for (const res of [run(dir, ['start', '--port', '70000']), run(dir, ['start'], { PORT: '70000' })]) {
			expect(res.status).toBe(1);
			expect(res.stderr).toMatch(/^brace-cms: invalid port "70000"/);
		}
		expect(existsSync(join(dir, 'data'))).toBe(false);
	});

	it('refuses dev in production', () => {
		const res = run(project(), ['dev'], { NODE_ENV: 'production' });
		expect(res.status).toBe(1);
		expect(res.stderr).toContain('dev is for your own computer');
	});

	it('refuses --from and --map without import, and an unknown --from', () => {
		const dir = project();
		expect(run(dir, ['seed', '--map', 'm.json']).stderr).toContain('go with import');
		const res = run(dir, ['import', 'x.json', '--from', 'drupal']);
		expect(res.status).toBe(1);
		expect(res.stderr).toContain('--from takes wordpress');
		expect(run(dir, ['import', 'x.json', '--from', 'wordpress']).stderr).toContain('needs --map');
	});

	it('writes the types to --out, and exits 0', () => {
		const dir = project();
		const res = run(dir, ['types', '--out', 'my-types.ts']);
		expect(res.status, res.stderr).toBe(0);
		expect(existsSync(join(dir, 'my-types.ts'))).toBe(true);
	});

	it('checks the content model alone with check, and says what is wrong as JSON', () => {
		const dir = project();
		const ok = run(dir, ['check', '--json']);
		expect(ok.status, ok.stderr).toBe(0);
		expect(JSON.parse(ok.stdout)).toEqual({
			ok: true,
			config: join(dir, 'cms.config.mjs'),
			collections: [{ slug: 'pages', single: false, fields: ['title'] }],
		});
		expect(run(dir, ['check']).stdout).toContain('1 collection');
		const twice = project('export default { collections: [{ slug: "a", fields: [] }, { slug: "a", fields: [] }] };\n');
		const bad = run(twice, ['check', '--json']);
		expect(bad.status).toBe(1);
		const report = JSON.parse(bad.stdout);
		expect(report.ok).toBe(false);
		expect(report.error).toContain('a');
		expect(run(twice, ['check']).stderr).toContain('brace-cms:');
		expect(run(mkdtempSync(join(tmpdir(), 'brace-empty-')), ['check', '--json']).status).toBe(2);
	});

	it('needs a database for backup, export, rename and reset-two-factor', () => {
		const dir = project();
		for (const args of [['backup'], ['export'], ['rename'], ['reset-two-factor', 'a@b.c']]) {
			const res = run(dir, args, { CMS_DB: join(dir, 'none.db') });
			expect(res.status, args.join(' ')).toBe(1);
			expect(res.stderr).toContain('no database at');
		}
	});

	it('reads the database from --db before CMS_DB, and exports and backs it up', () => {
		const dir = project();
		writeFileSync(
			join(dir, 'cms.seed.json'),
			JSON.stringify({ entries: [{ collection: 'pages', data: { title: 'Home' } }] }),
		);
		const db = join(dir, 'other.db');
		expect(run(dir, ['seed', '--db', db], { CMS_DB: join(dir, 'ignored.db') }).status).toBe(0);
		expect(existsSync(join(dir, 'ignored.db'))).toBe(false);
		const exported = run(dir, ['export', 'out.json', '--db', db]);
		expect(exported.status, exported.stderr).toBe(0);
		expect(exported.stdout).toContain('Exported 1 entries');
		const copy = join(dir, 'copy.db');
		expect(run(dir, ['backup', copy], { CMS_DB: db }).status).toBe(0);
		expect(existsSync(copy)).toBe(true);
		// a second seed leaves a filled database alone
		expect(run(dir, ['seed', '--db', db]).stdout).toContain('already has content');
	});

	it('fails an import with a missing or wrong file and writes nothing on --dry-run', () => {
		const dir = project();
		const db = join(dir, 'd.db');
		expect(run(dir, ['import', 'missing.json', '--db', db]).stderr).toContain('could not read');
		writeFileSync(join(dir, 'bad.json'), JSON.stringify({ entries: [{ collection: 'nope', data: {} }] }));
		const bad = run(dir, ['import', 'bad.json', '--db', db]);
		expect(bad.status).toBe(1);
		expect(bad.stderr).toContain('nothing was written');
		writeFileSync(join(dir, 'ok.json'), JSON.stringify({ entries: [{ collection: 'pages', data: { title: 'A' } }] }));
		const dry = run(dir, ['import', 'ok.json', '--dry-run', '--db', db]);
		expect(dry.status, dry.stderr).toBe(0);
		expect(dry.stdout).toContain('Would create 1');
	});

	it('creates no database for a --dry-run of import or seed', () => {
		const dir = project();
		writeFileSync(
			join(dir, 'cms.seed.json'),
			JSON.stringify({ entries: [{ collection: 'pages', data: { title: 'Home' } }] }),
		);
		writeFileSync(join(dir, 'wp.xml'), '<rss xmlns:wp="http://wordpress.org/export/1.2/"><channel></channel></rss>');
		writeFileSync(join(dir, 'map.json'), '{}');
		const db = join(dir, 'typo', 'cms.db');
		for (const args of [
			['import', 'cms.seed.json'],
			['seed'],
			['import', 'wp.xml', '--from', 'wordpress', '--map', 'map.json'],
		]) {
			const res = run(dir, [...args, '--dry-run', '--db', db]);
			expect(res.status, res.stderr).toBe(0);
			expect(res.stdout).toContain('Would create');
			expect(existsSync(join(dir, 'typo')), args.join(' ')).toBe(false);
		}
	});

	it('moves renamed values only on a yes, and says so when stdin ends without one', () => {
		const dir = project();
		writeFileSync(
			join(dir, 'cms.seed.json'),
			JSON.stringify({ entries: [{ collection: 'pages', data: { title: 'Home' } }] }),
		);
		expect(run(dir, ['seed']).status).toBe(0);
		writeFileSync(
			join(dir, 'cms.config.mjs'),
			'export default { collections: [{ slug: "pages", fields: [{ name: "headline", type: "text", renamedFrom: "title" }] }] };\n',
		);
		const unanswered = run(dir, ['rename'], {}, '');
		expect(unanswered.status).toBe(1);
		expect(unanswered.stderr).toContain('nothing was moved');
		const yes = run(dir, ['rename'], {}, 'y\n');
		expect(yes.status, yes.stderr).toBe(0);
		expect(yes.stdout).toContain('Moved.');
	});

	it('reports a user that does not exist for reset-two-factor', () => {
		const dir = project();
		const db = join(dir, 'd.db');
		writeFileSync(join(dir, 'cms.seed.json'), '{"entries":[]}');
		expect(run(dir, ['seed', '--db', db]).status).toBe(0);
		const res = run(dir, ['reset-two-factor', 'Nobody@Example.com', '--db', db]);
		expect(res.status).toBe(1);
		expect(res.stderr).toContain('no user with the email nobody@example.com');
	});
});
