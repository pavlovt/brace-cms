import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
function project(config = 'export default { collections: [{ slug: "pages", fields: [{ name: "title", type: "text" }] }] };\n') {
	const dir = mkdtempSync(join(tmpdir(), 'brace-project-'));
	dirs.push(dir);
	writeFileSync(join(dir, 'cms.config.mjs'), config);
	return dir;
}
afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const { CMS_DB: _db, PORT: _port, HOST: _host, CMS_API_URL: _url, ...clean } = process.env;
const run = (cwd: string, args: string[], env: Record<string, string> = {}) =>
	spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', env: { ...clean, ...env }, timeout: 30_000 });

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
		writeFileSync(join(dir, 'cms.seed.json'), JSON.stringify({ entries: [{ collection: 'pages', data: { title: 'Home' } }] }));
		const res = run(dir, ['seed']);
		expect(res.status, res.stderr).toBe(0);
		expect(existsSync(join(dir, 'data', 'cms.db'))).toBe(true);
		expect(existsSync(join(dir, 'data', 'cms.db-wal'))).toBe(false);
	});
});

/** Starts `start` with the arguments, and resolves with the child once it says it is listening. */
async function serve(cwd: string, args: string[], env: Record<string, string> = {}) {
	const child = spawn(process.execPath, [cli, ...args], { cwd, env: { ...clean, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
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
