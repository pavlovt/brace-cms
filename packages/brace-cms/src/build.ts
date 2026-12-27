// `brace-cms build`: one app.mjs with the content model, the API and the admin in it, and with
// `--binary` one executable. esbuild and postject are optional: they are loaded only here.
import { spawnSync } from 'node:child_process';
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { typeOf, type EmbeddedAsset } from './bundle.ts';

/** This file's folder when it is running from `dist`: the admin and `bundle.js` are next to it. */
const here = dirname(fileURLToPath(import.meta.url));

/** A package that is installed next to brace-cms only when it is wanted, with a message when it isn't. */
async function optional(name: string, why: string) {
	try {
		return await import(name);
	} catch {
		throw new Error(`${why} needs ${name}. Install it with: npm install --save-dev ${name}`);
	}
}

/** Every file under a folder, as URL paths from its root. */
function filesUnder(root: string, dir = root): EmbeddedAsset[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const file = join(dir, entry.name);
		if (entry.isDirectory()) return filesUnder(root, file);
		const path = `/${relative(root, file).split(/[\\/]/).join('/')}`;
		return [{ path, type: typeOf(path), data: readFileSync(file).toString('base64') }];
	});
}

/** The packages brace-cms loads only when they are installed, and what it does without them. */
export const optionalPeers = {
	sharp: 'images are sent at their original size',
	'@simplewebauthn/server': 'passkeys do not work',
	oauth4webapi: 'sign-in with a provider does not work',
};

/** The optional packages that `from` can't load, which a binary looks for in the folder it runs from. */
export function missingPeers(from: string, names = Object.keys(optionalPeers)): string[] {
	const require = createRequire(join(from, 'noop.js'));
	return names.filter((name) => {
		try {
			// package.json, as a package's main file may have only an `import` condition
			require.resolve(`${name}/package.json`);
			return false;
		} catch (e) {
			// a package that doesn't list package.json in its exports is still there
			return (e as NodeJS.ErrnoException).code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED';
		}
	});
}

/**
 * Runs first in a binary. The app is loaded from a `data:` URL, from which a bare name such as `sharp` can't
 * be resolved, so a name that fails is looked for from the folder the binary runs in, like any program's.
 */
export const peerResolver = `const { registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');
const { join } = require('node:path');
registerHooks({
	resolve(specifier, context, nextResolve) {
		try {
			return nextResolve(specifier, context);
		} catch (e) {
			if (!context.parentURL?.startsWith('data:') || /^[./]|^[a-z][a-z0-9+.-]*:/i.test(specifier)) throw e;
			try {
				return nextResolve(specifier, { ...context, parentURL: pathToFileURL(join(process.cwd(), 'noop.mjs')).href });
			} catch {
				throw e;
			}
		}
	},
});
`;

/**
 * The CommonJS script a binary starts with: Node's single executable applications run one. In Node 26 an `import()`
 * written in that script loads built-in modules only, so the app is imported by a module, which uses Node's own loader.
 */
const starter = `${peerResolver}const { getAsset } = require('node:sea');
const { Module } = require('node:module');
const loader = new Module(process.execPath);
loader._compile('module.exports = (url) => import(url);', process.execPath);
const code = Buffer.from(getAsset('app.mjs')).toString('base64');
loader.exports('data:text/javascript;base64,' + code).catch((e) => {
	console.error(e);
	process.exit(1);
});
`;

/** What esbuild adds so that code written for Node's modules runs in one file. */
export function wrapper(binary: boolean): { define: Record<string, string>; banner: { js: string } } {
	// in a binary the file is a `data:` URL, so what is read relative to it is read relative to the program
	if (binary) {
		return {
			define: { 'import.meta.url': '__braceUrl' },
			banner: {
				js: `import { createRequire as __bcr } from 'node:module';
import { pathToFileURL as __bpu } from 'node:url';
const require = __bcr(process.execPath);
const __braceUrl = __bpu(process.execPath).href;`,
			},
		};
	}
	return {
		define: {},
		banner: { js: `import { createRequire as __bcr } from 'node:module';\nconst require = __bcr(import.meta.url);` },
	};
}

/**
 * Lets the build go on without the package that translates with Claude. brace-i18n imports it at the top of a module
 * that is loaded only then, which esbuild can't resolve when it is not installed. External is no way out: in one file
 * that import moves to the top of the program, which would not start. So it is asked for when it is first used.
 */
export const optionalSdk = {
	name: 'brace-optional-sdk',
	setup(b: { onResolve: Function; onLoad: Function; resolve: Function }) {
		b.onResolve(
			{ filter: /^@anthropic-ai\/sdk(\/|$)/ },
			async (args: { path: string; namespace: string; pluginData?: unknown; [key: string]: unknown }) => {
				if (args.namespace === 'brace-optional') return { path: args.path, external: true };
				if (args.pluginData === optionalSdk) return;
				const { path, importer, namespace, resolveDir, kind } = args;
				const found = await b.resolve(path, { importer, namespace, resolveDir, kind, pluginData: optionalSdk });
				return found.errors.length ? { path, namespace: 'brace-optional' } : found;
			},
		);
		b.onLoad({ filter: /.*/, namespace: 'brace-optional' }, (args: { path: string }) => ({
			contents: `module.exports = require(${JSON.stringify(args.path)});`,
			loader: 'js',
		}));
	},
};

/** Copies Node to `exe` and puts the blob in it. The copy, which is ~100 MB, is removed when that fails. */
export async function makeExecutable(
	exe: string,
	blob: Buffer,
	inject: (exe: string, name: string, blob: Buffer, options: Record<string, unknown>) => Promise<void>,
	node = process.execPath,
) {
	mkdirSync(dirname(exe), { recursive: true });
	try {
		copyFileSync(node, exe);
		if (process.platform === 'darwin') spawnSync('codesign', ['--remove-signature', exe]);
		await inject(exe, 'NODE_SEA_BLOB', blob, {
			sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
			...(process.platform === 'darwin' ? { machoSegmentName: 'NODE_SEA' } : {}),
		});
		if (process.platform === 'darwin') spawnSync('codesign', ['--sign', '-', exe]);
	} catch (e) {
		rmSync(exe, { force: true });
		throw e;
	}
}

export async function build({
	configPath,
	out,
	binary,
	version,
}: {
	configPath: string;
	out: string;
	binary: boolean;
	version: string;
}) {
	const esbuild = await optional('esbuild', 'brace-cms build');
	// before any work is done, and before Node is copied
	const postject = binary ? await optional('postject', 'brace-cms build --binary') : undefined;
	if (binary) {
		for (const name of missingPeers(process.cwd())) {
			console.warn(
				`brace-cms: ${name} is not installed here, so the program will not find it: ${optionalPeers[name as keyof typeof optionalPeers]}, unless it is installed in the folder the program runs in`,
			);
		}
	}
	const adminDir = join(here, 'admin');
	const assets = filesUnder(join(adminDir, 'client'));
	const entry = `import config from ${JSON.stringify(configPath)};
import { run } from ${JSON.stringify(join(here, 'bundle.js'))};
import assets from 'brace:assets';
run({ config, assets, version: ${JSON.stringify(version)}, loadAdmin: () => import(${JSON.stringify(join(adminDir, 'handler.js'))}) });
`;
	// a binary is made in a folder of its own, which is removed at the end
	const work = binary ? mkdtempSync(join(tmpdir(), 'brace-build-')) : undefined;
	const target = resolve(work ? join(work, 'app.mjs') : out);
	try {
		await esbuild.build({
			stdin: { contents: entry, resolveDir: dirname(configPath), loader: 'js', sourcefile: 'brace-entry.mjs' },
			outfile: target,
			bundle: true,
			platform: 'node',
			format: 'esm',
			target: 'node24',
			external: ['node:*', 'sharp'],
			logLevel: 'warning',
			...wrapper(binary),
			plugins: [
				optionalSdk,
				{
					name: 'brace-assets',
					setup(b: { onResolve: Function; onLoad: Function }) {
						b.onResolve({ filter: /^brace:assets$/ }, () => ({ path: 'assets', namespace: 'brace' }));
						b.onLoad({ filter: /.*/, namespace: 'brace' }, () => ({
							contents: `export default ${JSON.stringify(assets)};`,
							loader: 'js',
						}));
					},
				},
				{
					// esbuild doesn't wait for a top-level await behind `export *`, so the handler would still be
					// undefined when it is first asked for; a named export is waited for
					name: 'brace-admin-handler',
					setup(b: { onLoad: Function }) {
						b.onLoad({ filter: /admin[\\/]handler\.js$/ }, (args: { path: string }) => ({
							contents: readFileSync(args.path, 'utf8').replace('export * from', 'export { handler } from'),
							resolveDir: dirname(args.path),
							loader: 'js',
						}));
					},
				},
			],
		});

		if (!work) return { file: target, size: statSync(target).size };

		writeFileSync(join(work, 'starter.cjs'), starter);
		writeFileSync(
			join(work, 'sea-config.json'),
			JSON.stringify({
				main: 'starter.cjs',
				output: 'app.blob',
				disableExperimentalSEAWarning: true,
				assets: { 'app.mjs': 'app.mjs' },
			}),
		);
		const made = spawnSync(process.execPath, ['--experimental-sea-config', 'sea-config.json'], {
			cwd: work,
			encoding: 'utf8',
		});
		if (made.status !== 0) throw new Error(`Node could not make the executable's blob: ${made.stderr || made.stdout}`);
		const exe = resolve(process.platform === 'win32' && !out.endsWith('.exe') ? `${out}.exe` : out);
		await makeExecutable(exe, readFileSync(join(work, 'app.blob')), postject!.inject);
		return { file: exe, size: statSync(exe).size };
	} finally {
		if (work) rmSync(work, { recursive: true, force: true });
	}
}
