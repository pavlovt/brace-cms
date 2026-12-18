// Loads seed.json into an empty database and puts the pictures where the server looks for uploads.
import { cpSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
mkdirSync(here('data'), { recursive: true });
cpSync(here('images'), here('data/uploads'), { recursive: true });
const cli = here('node_modules/@brace-cms/cms/dist/cli.js');
const result = spawnSync(process.execPath, [cli, 'seed', here('seed.json'), '--db', here('data/cms.db')], {
	cwd: here('.'),
	stdio: 'inherit',
});
process.exit(result.status ?? 1);
