// The applications that are compared, each in a folder of its own, all started in the same way.
import { execFileSync, spawnSync } from 'node:child_process';
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

export const root = join(import.meta.dirname, '../../../..');

/** The last commit with `vendor/hinojs-0.29.0.tgz`, which the move to a newer Hino has taken out. */
const oldHino = { commit: 'e91490d', file: 'vendor/hinojs-0.29.0.tgz' };

export const variantNames = ['hino', 'hino-0.29', 'hono'] as const;
export type VariantName = (typeof variantNames)[number];

export interface Variant {
	name: VariantName;
	folder: string;
	/** The commit of its code. */
	commit: string;
	/** Not all of the code is in the commit. */
	changed: boolean;
	versions: Record<string, string>;
}

export const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const blob = (...args: string[]) => execFileSync('git', args, { cwd: root, maxBuffer: 2 ** 30 });
const untar = (archive: Buffer, into: string, ...args: string[]) => {
	mkdirSync(into, { recursive: true });
	// from the standard input: tar takes `C:` in a name for another machine
	const done = spawnSync('tar', ['-xf', '-', ...args], {
		cwd: into,
		input: archive,
		stdio: ['pipe', 'inherit', 'inherit'],
	});
	if (done.status !== 0) throw new Error(`tar could not write ${into}`);
};

const packages = ['apps/api', 'packages/schema'];

/** Links everything that a package of this repository has installed, but `except`. */
function link(from: string, to: string, except: string[]) {
	mkdirSync(to, { recursive: true });
	for (const name of readdirSync(from)) {
		if (name.startsWith('.')) continue;
		const names = name.startsWith('@') ? readdirSync(join(from, name)).map((inner) => `${name}/${inner}`) : [name];
		for (const one of names) {
			if (except.includes(one)) continue;
			mkdirSync(dirname(join(to, one)), { recursive: true });
			symlinkSync(realpathSync(join(from, one)), join(to, one), 'junction');
		}
	}
}

/** The code of this checkout, with the packages it has installed, or with an older Hino in place of its own. */
function copyOwn(folder: string, hinojs?: Buffer) {
	for (const path of packages) {
		cpSync(join(root, path, 'src'), join(folder, path, 'src'), { recursive: true });
		cpSync(join(root, path, 'package.json'), join(folder, path, 'package.json'));
		link(join(root, path, 'node_modules'), join(folder, path, 'node_modules'), [
			'@brace-cms/schema',
			...(hinojs ? ['hinojs'] : []),
		]);
	}
	mkdirSync(join(folder, 'apps/api/node_modules/@brace-cms'), { recursive: true });
	symlinkSync(join(folder, 'packages/schema'), join(folder, 'apps/api/node_modules/@brace-cms/schema'), 'junction');
	if (hinojs) {
		// 0.29 has no limit of its own, and takes `false` for one of 0 bytes
		const engine = join(folder, 'apps/api/src/engine.ts');
		const source = readFileSync(engine, 'utf8');
		if (!source.includes('bodyLimit: false,')) throw new Error('engine.ts no longer has `bodyLimit: false`: look here');
		writeFileSync(engine, source.replace('bodyLimit: false,', ''));
	}
	// it finds Hono and the others where the application does, so all variants run the same Hono
	if (hinojs) untar(hinojs, join(folder, 'apps/api/node_modules/hinojs'), '-z', '--strip-components=1');
}

/** `main`, with the packages of its own lockfile. */
function installMain(folder: string, ref: string) {
	untar(blob('archive', '--format=tar', ref), folder);
	const done = spawnSync('pnpm install --frozen-lockfile --ignore-scripts --filter "@brace-cms/api..."', {
		cwd: folder,
		shell: true,
		stdio: ['ignore', 'ignore', 'inherit'],
		env: { ...process.env, CI: 'true' },
	});
	if (done.status !== 0) throw new Error('pnpm could not install the packages of main');
}

export function prepare(name: VariantName, data: string): Variant {
	const folder = join(data, 'variants', name);
	const mainCommit = name === 'hono' ? git('rev-parse', '--short', 'main') : '';
	// main takes minutes to install, so it is kept as long as it is the same commit
	const mark = join(folder, 'installed.txt');
	const kept = name === 'hono' && existsSync(mark) && readFileSync(mark, 'utf8') === mainCommit;
	if (!kept) {
		// the links are taken out, and not what they point to
		rmSync(folder, { recursive: true, force: true });
		if (name === 'hono') {
			installMain(folder, mainCommit);
			writeFileSync(mark, mainCommit);
		} else copyOwn(folder, name === 'hino' ? undefined : blob('cat-file', 'blob', `${oldHino.commit}:${oldHino.file}`));
	}
	cpSync(join(import.meta.dirname, 'variant-entry.ts'), join(folder, 'apps/api/entry.ts'));

	const versions: Record<string, string> = {};
	for (const one of ['hinojs', 'hono', '@hono/node-server', 'brace-auth', 'valibot']) {
		const file = join(folder, 'apps/api/node_modules', one, 'package.json');
		if (existsSync(file)) versions[one] = JSON.parse(readFileSync(file, 'utf8')).version;
	}
	return {
		name,
		folder,
		commit: mainCommit || git('rev-parse', '--short', 'HEAD'),
		changed: name !== 'hono' && git('status', '--porcelain', '--', 'apps/api/src', 'packages/schema/src') !== '',
		versions,
	};
}
