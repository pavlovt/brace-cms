// Starts the built brace-cms (packages/brace-cms/dist, made by `pnpm build`) for the end-to-end
// tests: the content model of e2e/cms.config.ts on a fresh database in e2e/.run, with `dev`, so the
// builder is on and the server restarts after it saves cms.schema.json.
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const run = here('./.run/');
const cli = here('../../../packages/brace-cms/dist/cli.js');
if (!existsSync(cli)) {
	console.error(`No ${cli}: run pnpm build first.`);
	process.exit(1);
}

rmSync(run, { recursive: true, force: true, maxRetries: 5 });
mkdirSync(run, { recursive: true });
copyFileSync(here('./cms.config.ts'), `${run}cms.config.ts`);
writeFileSync(`${run}cms.schema.json`, '{ "collections": [] }\n');

const port = process.env.E2E_PORT ?? '4500';
const child = spawn(
	process.execPath,
	[cli, 'dev', '--config', `${run}cms.config.ts`, '--db', `${run}cms.db`, '--port', port],
	{
		stdio: 'inherit',
		// the two variables cms.config.ts declares, for the Environment tab (environment.spec.ts reads their values)
		env: {
			...process.env,
			NODE_ENV: 'development',
			E2E_SHOP_URL: 'https://shop.e2e.example/api',
			E2E_SHOP_TOKEN: 'tok-e2e-0123456789-do-not-show',
			// the shop's keys: a test key that opens nothing, as no test calls Stripe
			STRIPE_SECRET_KEY: 'sk_test_e2e-not-a-real-key-0123456789',
			STRIPE_WEBHOOK_SECRET: 'whsec_e2e-not-a-real-secret-0123456789',
		},
	},
);
child.on('exit', (code) => process.exit(code ?? 0));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
