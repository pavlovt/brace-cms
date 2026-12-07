// Starts the built brace-cms (packages/brace-cms/dist, made by `pnpm build`) for the end-to-end
// tests: the content model of e2e/cms.config.ts on a fresh database in e2e/.run, in development
// mode so the builder is on.
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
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

const port = process.env.E2E_PORT ?? '4500';
const child = spawn(process.execPath, [cli, 'start', '--config', `${run}cms.config.ts`, '--db', `${run}cms.db`, '--port', port], {
	stdio: 'inherit',
	env: { ...process.env, BRACE_CMS_DEV: '1', NODE_ENV: 'development' },
});
child.on('exit', (code) => process.exit(code ?? 0));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
