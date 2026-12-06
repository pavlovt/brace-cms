// `brace-cms build`: one app.mjs with the content model, the API and the admin in it, and with
// `--binary` one executable. esbuild and postject are optional: they are loaded only here.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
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

/** The CommonJS script a binary starts with: Node's single executable applications run one. */
const starter = `const { getAsset } = require('node:sea');
const code = Buffer.from(getAsset('app.mjs')).toString('base64');
import('data:text/javascript;base64,' + code).catch((e) => {
	console.error(e);
	process.exit(1);
});
`;

export async function build({ configPath, out, binary, version }: { configPath: string; out: string; binary: boolean; version: string }) {
	const esbuild = await optional('esbuild', 'brace-cms build');
	const adminDir = join(here, 'admin');
	const assets = filesUnder(join(adminDir, 'client'));
	const entry = `import config from ${JSON.stringify(configPath)};
import { run } from ${JSON.stringify(join(here, 'bundle.js'))};
import assets from 'brace:assets';
run({ config, assets, version: ${JSON.stringify(version)}, loadAdmin: () => import(${JSON.stringify(join(adminDir, 'handler.js'))}) });
`;
	const target = resolve(binary ? join(mkdtempSync(join(tmpdir(), 'brace-build-')), 'app.mjs') : out);
	await esbuild.build({
		stdin: { contents: entry, resolveDir: dirname(configPath), loader: 'js', sourcefile: 'brace-entry.mjs' },
		outfile: target,
		bundle: true,
		platform: 'node',
		format: 'esm',
		target: 'node24',
		external: ['node:*', 'sharp'],
		logLevel: 'warning',
		// nothing is read relative to the file once it is one file, and in a binary its URL is a `data:` one
		define: { 'import.meta.url': '__braceUrl' },
		banner: {
			js: `import { createRequire as __bcr } from 'node:module';
import { pathToFileURL as __bpu } from 'node:url';
const require = __bcr(process.execPath);
const __braceUrl = __bpu(process.execPath).href;`,
		},
		plugins: [
			{
				name: 'brace-assets',
				setup(b: { onResolve: Function; onLoad: Function }) {
					b.onResolve({ filter: /^brace:assets$/ }, () => ({ path: 'assets', namespace: 'brace' }));
					b.onLoad({ filter: /.*/, namespace: 'brace' }, () => ({ contents: `export default ${JSON.stringify(assets)};`, loader: 'js' }));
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
	if (!binary) return { file: target, size: statSync(target).size };

	const work = dirname(target);
	try {
		writeFileSync(join(work, 'starter.cjs'), starter);
		writeFileSync(
			join(work, 'sea-config.json'),
			JSON.stringify({ main: 'starter.cjs', output: 'app.blob', disableExperimentalSEAWarning: true, assets: { 'app.mjs': 'app.mjs' } }),
		);
		const made = spawnSync(process.execPath, ['--experimental-sea-config', 'sea-config.json'], { cwd: work, encoding: 'utf8' });
		if (made.status !== 0) throw new Error(`Node could not make the executable's blob: ${made.stderr || made.stdout}`);
		const exe = resolve(process.platform === 'win32' && !out.endsWith('.exe') ? `${out}.exe` : out);
		copyFileSync(process.execPath, exe);
		if (process.platform === 'darwin') spawnSync('codesign', ['--remove-signature', exe]);
		const { inject } = await optional('postject', 'brace-cms build --binary');
		await inject(exe, 'NODE_SEA_BLOB', readFileSync(join(work, 'app.blob')), {
			sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
			...(process.platform === 'darwin' ? { machoSegmentName: 'NODE_SEA' } : {}),
		});
		if (process.platform === 'darwin') spawnSync('codesign', ['--sign', '-', exe]);
		return { file: exe, size: statSync(exe).size };
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}
