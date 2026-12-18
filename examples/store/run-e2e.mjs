// Builds one site, starts it with the CMS and runs the shared suite against it:  pnpm e2e sveltekit   (or next, nuxt, angular)
// A CMS that is already running on CMS_PORT (default 4000) is used as it is; otherwise one is started on a new, seeded database.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const sites = { sveltekit: 5301, next: 5302, nuxt: 5303, angular: 5304 };
const site = process.argv[2];
if (!Object.hasOwn(sites, site)) {
	console.error(`Usage: pnpm e2e <${Object.keys(sites).join('|')}>`);
	process.exit(2);
}
const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const cmsPort = process.env.CMS_PORT ?? '4000';
const cmsUrl = `http://localhost:${cmsPort}`;
const siteUrl = `http://localhost:${sites[site]}`;
// where each site finds the CMS (Next reads NEXT_PUBLIC_*, Nuxt NUXT_*; the others the plain names)
const siteEnv = {
	CMS_URL: cmsUrl,
	PUBLIC_CMS_URL: cmsUrl,
	SITE_URL: siteUrl,
	NEXT_PUBLIC_CMS_URL: cmsUrl,
	NUXT_CMS_URL: cmsUrl,
	NUXT_PUBLIC_CMS_URL: cmsUrl,
	NUXT_PUBLIC_SITE_URL: siteUrl,
};
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const started = [];

function run(args, cwd, env = {}) {
	const result = spawnSync(pnpm, args, { cwd: here(cwd), stdio: 'inherit', env: { ...process.env, ...env }, shell: process.platform === 'win32' });
	if (result.status !== 0) throw new Error(`pnpm ${args.join(' ')} failed in ${cwd}`);
}
function start(args, cwd, env) {
	const child = spawn(pnpm, args, {
		cwd: here(cwd),
		stdio: 'inherit',
		env: { ...process.env, ...env },
		shell: process.platform === 'win32',
		detached: process.platform !== 'win32',
	});
	started.push(child);
}
function stopAll() {
	for (const child of started) {
		if (child.exitCode !== null || !child.pid) continue;
		if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
		else process.kill(-child.pid);
	}
}
async function up(url, what) {
	for (let i = 0; i < 120; i++) {
		try {
			if ((await fetch(url)).ok) return;
		} catch {}
		await new Promise((resolve) => setTimeout(resolve, 1000));
	}
	throw new Error(`${what} did not answer at ${url}`);
}
// it is the CMS of this folder when it answers with the site's settings
const running = (url) =>
	fetch(url)
		.then((r) => r.json())
		.then((body) => typeof body?.siteName === 'string', () => false);

let code = 1;
try {
	if (!(await running(`${cmsUrl}/api/settings`))) {
		// the shop is switched on by a Stripe key; the tests mock Stripe, so the CMS needs none
		if (existsSync(here('cms/data'))) rmSync(here('cms/data'), { recursive: true });
		run(['seed'], 'cms');
		// the contact test sends many messages: no limit that a second run would hit
		start(['exec', 'brace-cms', 'start', '--port', cmsPort, '--db', 'data/cms.db'], 'cms', { CONTACT_LIMIT: '1000' });
		await up(`${cmsUrl}/api/settings`, 'The CMS');
	}
	run(['build'], site, siteEnv);
	start(['start'], site, { ...siteEnv, PORT: String(sites[site]) });
	await up(`${siteUrl}/en`, `The ${site} site`);
	const tests = spawnSync(pnpm, ['test'], {
		cwd: here('e2e'),
		stdio: 'inherit',
		env: { ...process.env, BASE_URL: siteUrl, CMS_URL: cmsUrl },
		shell: process.platform === 'win32',
	});
	code = tests.status ?? 1;
} catch (error) {
	console.error(error.message);
} finally {
	stopAll();
}
process.exit(code);
