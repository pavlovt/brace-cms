import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as esbuild from 'esbuild';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { build, makeExecutable, missingPeers, optionalSdk, peerResolver, wrapper } from './build.ts';

// postject is an optional package; here it is not installed
vi.mock('postject', () => {
	throw new Error('Cannot find package postject');
});

const dirs: string[] = [];
const temp = () => {
	const dir = mkdtempSync(join(tmpdir(), 'brace-build-test-'));
	dirs.push(dir);
	return dir;
};
afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

describe('build --binary', () => {
	it('asks for postject before it makes anything', async () => {
		const dir = temp();
		const out = join(dir, 'bin', 'app');
		await expect(
			build({ configPath: join(dir, 'cms.config.mjs'), out, binary: true, version: '1.0.0' }),
		).rejects.toThrow(/needs postject/);
		expect(existsSync(join(dir, 'bin'))).toBe(false);
	});

	it('makes the folder of the program, and leaves no copy of Node behind when it fails', async () => {
		const dir = temp();
		const node = join(dir, 'node');
		writeFileSync(node, 'a pretend Node');
		const exe = join(dir, 'a', 'b', 'app');
		const failing = vi.fn(async () => {
			throw new Error('could not inject');
		});
		await expect(makeExecutable(exe, Buffer.from('blob'), failing, node)).rejects.toThrow('could not inject');
		expect(existsSync(join(dir, 'a', 'b'))).toBe(true);
		expect(existsSync(exe)).toBe(false);
	});

	it('injects the blob into the copy', async () => {
		const dir = temp();
		const node = join(dir, 'node');
		writeFileSync(node, 'a pretend Node');
		const exe = join(dir, 'x', 'app');
		const inject = vi.fn(async () => {});
		await makeExecutable(exe, Buffer.from('blob'), inject, node);
		expect(existsSync(exe)).toBe(true);
		expect(inject).toHaveBeenCalledWith(
			exe,
			'NODE_SEA_BLOB',
			Buffer.from('blob'),
			expect.objectContaining({ sentinelFuse: expect.any(String) }),
		);
	});

	it('names the packages the program could not load from where it runs', () => {
		const dir = temp();
		mkdirSync(join(dir, 'node_modules', 'present'), { recursive: true });
		writeFileSync(
			join(dir, 'node_modules', 'present', 'package.json'),
			'{"name":"present","version":"1.0.0","main":"index.js"}',
		);
		writeFileSync(join(dir, 'node_modules', 'present', 'index.js'), '');
		expect(missingPeers(dir, ['present', 'absent'])).toEqual(['absent']);
	});

	it('finds an optional package in the folder it runs in, from the data URL the app is loaded from', () => {
		const dir = temp();
		mkdirSync(join(dir, 'node_modules', 'fake-peer'), { recursive: true });
		writeFileSync(
			join(dir, 'node_modules', 'fake-peer', 'package.json'),
			'{"name":"fake-peer","version":"1.0.0","main":"index.js"}',
		);
		writeFileSync(join(dir, 'node_modules', 'fake-peer', 'index.js'), "module.exports = 'found';");
		const script = join(temp(), 'starter.cjs');
		const load = (name: string) =>
			`import('data:text/javascript,' + encodeURIComponent('const m = await import(${JSON.stringify(name)}); console.log(m.default);')).catch((e) => console.log('failed ' + e.code));`;
		writeFileSync(script, `${peerResolver}${load('fake-peer')}`);
		const found = spawnSync(process.execPath, [script], { cwd: dir, encoding: 'utf8' });
		expect(found.stdout.trim(), found.stderr).toBe('found');
		writeFileSync(script, `${peerResolver}${load('not-installed')}`);
		const missing = spawnSync(process.execPath, [script], { cwd: dir, encoding: 'utf8' });
		expect(missing.stdout.trim(), missing.stderr).toBe('failed ERR_UNSUPPORTED_RESOLVE_REQUEST');
	});
});

describe('app.mjs', () => {
	/** Builds a program that loads the SDK only on demand, as brace-i18n does, and runs it away from node_modules. */
	const run = async (dir: string) => {
		writeFileSync(
			join(dir, 'claude.mjs'),
			"import { name } from '@anthropic-ai/sdk';\nimport { helper } from '@anthropic-ai/sdk/helpers/json-schema';\nexport const found = name + helper;",
		);
		writeFileSync(
			join(dir, 'entry.mjs'),
			"console.log('started');\nconsole.log(await import('./claude.mjs').then((m) => m.found, (e) => e.code));",
		);
		const outfile = join(temp(), 'app.mjs');
		await esbuild.build({
			entryPoints: [join(dir, 'entry.mjs')],
			outfile,
			bundle: true,
			platform: 'node',
			format: 'esm',
			logLevel: 'silent',
			...wrapper(false),
			plugins: [optionalSdk],
		});
		// pnpm sets NODE_PATH for the tests, and through it the program would find the packages of this repository
		const ran = spawnSync(process.execPath, [outfile], { encoding: 'utf8', env: { ...process.env, NODE_PATH: '' } });
		expect(ran.stderr).toBe('');
		return ran.stdout.trim().split('\n');
	};

	it('is made and starts without the SDK of Claude, which is missed only when it is used', async () => {
		expect(await run(temp())).toEqual(['started', 'MODULE_NOT_FOUND']);
	});

	it('has the SDK of Claude in it when that is installed', async () => {
		const dir = temp();
		const sdk = join(dir, 'node_modules', '@anthropic-ai', 'sdk');
		mkdirSync(join(sdk, 'helpers'), { recursive: true });
		writeFileSync(
			join(sdk, 'package.json'),
			'{"name":"@anthropic-ai/sdk","type":"module","exports":{".":"./index.js","./helpers/json-schema":"./helpers/json-schema.js"}}',
		);
		writeFileSync(join(sdk, 'index.js'), "export const name = 'sdk';");
		writeFileSync(join(sdk, 'helpers', 'json-schema.js'), "export const helper = '+helper';");
		expect(await run(dir)).toEqual(['started', 'sdk+helper']);
	});

	it('keeps import.meta.url, and takes its require from it', () => {
		const { define, banner } = wrapper(false);
		expect(define).toEqual({});
		expect(banner.js).toContain('__bcr(import.meta.url)');
		expect(banner.js).not.toContain('execPath');
	});

	it('is a program only in a binary, where import.meta.url is the one of the program', () => {
		const { define, banner } = wrapper(true);
		expect(define['import.meta.url']).toBe('__braceUrl');
		expect(banner.js).toContain('process.execPath');
	});
});
