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
	// Every place that calls another server with `fetch`, `node:http(s)` or a socket. An address that comes
	// from stored data or a person (webhooks, automations, oEmbed, an import file) goes through `safeFetch`,
	// which refuses private addresses and checks redirects; only fixed or operator-set endpoints are listed.
	const allowed = [
		'apps/api/src/email.ts', // the SMTP server from the config
		'apps/api/src/forms.ts', // the captcha provider's verify URL
		'apps/api/src/hooks.ts', // `ctx.fetch` for the config's code, and for modules limited to the hosts they declare
		'apps/api/src/safe-fetch.ts', // the helper itself
		'apps/api/src/shop.ts', // Stripe's fixed API address, never one from the config, stored data or a request (below)
		'apps/api/src/shop-orders.ts', // the same for refunds: Stripe's fixed address, and nothing else (below)
		'apps/api/src/storage.ts', // the S3 endpoint from the config
		// `brace-cms doctor`: HEAD to the stored webhooks through the injected `safeFetch` (the config's allowPrivate),
		// and one harmless read of the operator-set purge target (`purgeCheckRequest`, allowPrivate true, never a purge)
		'packages/brace-cms/src/doctor.ts',
		// `brace-cms config diff`: reads the status of the two servers the operator typed, through the injected
		// `safeFetch` (allowPrivate true, redirects refused, 10 s, size capped)
		'packages/brace-cms/src/diff.ts',
	];

	it('are made only from the files that were reviewed for it', () => {
		const calling = server.filter((file) =>
			/(?:=\s*fetch\b|globalThis\.fetch|(?<![.\w])fetch\(|import (?:\w+|\{[^}]*\b(?:request|get|connect)\b[^}]*\}) from 'node:(?:https?|net|tls)')/.test(
				readFileSync(file, 'utf8'),
			),
		);
		expect(named(calling).filter((file) => !allowed.includes(file))).toEqual([]);
	});

	it('to addresses from stored data or an import go through safeFetch', () => {
		const callers = [
			'apps/api/src/embeds.ts',
			'apps/api/src/webhooks.ts',
			'apps/api/src/wordpress.ts',
			// the AI provider: the operator's baseUrl, or the provider's public address, with redirects refused
			'apps/api/src/ai.ts',
			// the translation provider, by the same rule
			'apps/api/src/translate.ts',
		];
		expect(
			callers.filter(
				(file) =>
					!/import \{[^}]*\bsafeFetch\b[^}]*\} from '\.\/safe-fetch\.ts'/.test(readFileSync(join(root, file), 'utf8')),
			),
		).toEqual([]);
	});
});

describe('the shop', () => {
	it.each([
		['apps/api/src/shop.ts', 'stripeSessions', 'checkout\\/sessions'],
		['apps/api/src/shop-orders.ts', 'stripeRefunds', 'refunds'],
	])('calls Stripe only at its fixed address, in %s', (file, constant, path) => {
		const source = readFileSync(join(root, file), 'utf8');
		expect(source).toMatch(new RegExp(`const ${constant} = 'https:\\/\\/api\\.stripe\\.com\\/v1\\/${path}';`));
		// every call names that constant, so no address from elsewhere can be put in
		expect([...source.matchAll(/\bstripeFetch\(([^,]*),/g)].map((m) => m[1].trim())).toEqual([constant]);
		expect(source).not.toMatch(/globalThis\.fetch|(?<![.\w])fetch\(/);
		// the address is never read from the environment, where a changed variable could send the key elsewhere
		expect(source).not.toMatch(/process\.env|STRIPE_API|stripeUrl|stripeBase/i);
	});

	it('lists every file that calls Stripe here', () => {
		expect(named(server.filter((file) => /api\.stripe\.com/.test(readFileSync(file, 'utf8'))))).toEqual([
			'apps/api/src/shop-orders.ts',
			'apps/api/src/shop.ts',
		]);
	});
});

describe('brace-cms doctor', () => {
	it('calls webhooks and the purge target only through safeFetch', () => {
		const source = readFileSync(join(root, 'packages/brace-cms/src/doctor.ts'), 'utf8');
		expect(source).toMatch(/import \{[^}]*\bsafeFetch\b[^}]*\} from '@brace-cms\/api'/);
		expect(source).toMatch(/options\.fetch \?\? safeFetch/);
		expect(source).not.toMatch(/globalThis\.fetch|=\s*fetch\b/);
	});
});

describe('brace-cms config diff', () => {
	it('reads the two servers only through safeFetch, without following a redirect', () => {
		const source = readFileSync(join(root, 'packages/brace-cms/src/diff.ts'), 'utf8');
		expect(source).toMatch(/import \{[^}]*\bsafeFetch\b[^}]*\} from '@brace-cms\/api'/);
		expect(source).toMatch(/fetch = safeFetch/);
		expect(source).toMatch(/redirect: 'error'/);
		expect(source).not.toMatch(/globalThis\.fetch|=\s*fetch\b/);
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
						return !(
							JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }
						).scripts?.check;
					} catch {
						return false; // not a package
					}
				}),
		);
		expect(missing).toEqual([]);
	});
});

describe('routes', () => {
	// A route is a method of a controller, which does not boot without a guard (`requireGuards`). A plain route
	// (`app.get(...)`) is outside that check, so none is added to the API. The sign-in routers of brace-auth, which
	// are asked before the caller is known, are given to Hino to mount, open: `requireGuards` and `mounts()` see them.
	it('are not registered on the Hono app directly, outside a controller', () => {
		const plain = /^\s*[A-Za-z_$][\w$]*\.(get|post|put|patch|delete|all|on)\(\s*[`'"]\//m;
		const tests = /\.test\.ts$/;
		expect(
			named(
				sources(join(root, 'apps/api/src')).filter(
					(file) => !tests.test(file) && plain.test(readFileSync(file, 'utf8')),
				),
			),
		).toEqual([]);
	});

	it('are mounted as a router only where the list says', () => {
		const app = readFileSync(join(root, 'apps/api/src/app.ts'), 'utf8');
		expect([...app.matchAll(/^\s*app\.route\(\s*['`]([^'`]*)['`]/gm)].map((found) => found[1])).toEqual([
			// no routes: only the two checks in front of the collection routes, for a path that has no route
			'/api',
		]);
		// what Hino mounts: brace-auth's sign-in, providers and passkeys, and the visitors' passkeys
		const mounted = /routesOf\(\[([\s\S]*?)\]\);/.exec(app)?.[1] ?? '';
		expect([...mounted.matchAll(/path: '([^']*)'/g)].map((found) => found[1])).toEqual(['api/auth', 'api/visitors']);
	});
});
