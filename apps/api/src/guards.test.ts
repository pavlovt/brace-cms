import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Source scans for the rules in AGENTS.md ("Security rules"). A failure here is a prompt to read the rule, not
// always a bug: if the new code is right, add it to the list with a reason.

const root = fileURLToPath(new URL('../../../', import.meta.url));

function sources(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === 'fixtures' ? [] : sources(path);
		return /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [path] : [];
	});
}

const server = [...sources(join(root, 'apps/api/src')), ...sources(join(root, 'packages/brace-cms/src'))];
const named = (files: string[]) => files.map((f) => relative(root, f).replaceAll('\\', '/')).sort();

describe('outbound requests', () => {
	// Every place that can call another server. Each takes an injectable `fetchFn`, and each must answer for
	// where it may connect (private addresses, redirects) before it is added here. When `safeFetch` exists
	// (docs/audit-plan.md, WP-08) these files use it and this list stops growing.
	const allowed = [
		'apps/api/src/embeds.ts', // oEmbed providers
		'apps/api/src/forms.ts', // the captcha provider's verify URL
		'apps/api/src/hooks.ts', // `ctx.fetch` for modules, limited to the hosts they declare
		'apps/api/src/storage.ts', // the S3 endpoint from the config
		'apps/api/src/translate.ts', // the translation provider
		'apps/api/src/webhooks.ts', // URLs entered by admins
		'apps/api/src/wordpress.ts', // images in an import file
	];

	it('are made only from the files that were reviewed for it', () => {
		const calling = server.filter((file) => /(?:=\s*fetch\b|globalThis\.fetch|(?<![.\w])fetch\()/.test(readFileSync(file, 'utf8')));
		expect(named(calling).filter((file) => !allowed.includes(file))).toEqual([]);
	});
});

describe('type-checking', () => {
	// `pnpm check` runs `pnpm -r check`, which skips a package that has no `check` script without a word: that is
	// how the admin went unchecked. A new package has one, or is listed here with the reason.
	const unchecked = ['apps/site']; // the docs site: built by its own workflow

	it('covers every workspace package', () => {
		const missing = ['apps', 'packages'].flatMap((group) =>
			readdirSync(join(root, group), { withFileTypes: true })
				.filter((entry) => entry.isDirectory() && entry.name !== 'node_modules')
				.map((entry) => `${group}/${entry.name}`)
				.filter((dir) => !unchecked.includes(dir))
				.filter((dir) => {
					try {
						return !(JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts?.check;
					} catch {
						return false; // not a package
					}
				}),
		);
		expect(missing).toEqual([]);
	});
});
