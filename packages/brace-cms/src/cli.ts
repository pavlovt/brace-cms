#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { getRequestListener } from '@hono/node-server';
import { defineConfig, type Config } from '@brace-cms/schema';
import { backup, backupDir, backupName, createApp, createAudit, defaultMaxSize, generateTypes, openDb, resetTwoFactor } from '@brace-cms/api';

const help = `Usage: brace-cms [start] [options]
       brace-cms types [--out <file>]
       brace-cms backup [file] [--db <file>]
       brace-cms reset-two-factor <email> [--db <file>]

Commands:
  start          Serve the content API (/api) and the admin UI on one port (the default)
  types          Write the TypeScript types of the content model, for brace-cms/client
  backup [file]  Copy the database to file, safely even while the server runs
                 (default: backups/brace-<time>.db next to the database)
  reset-two-factor <email>
                 Turn off two-factor login for a user who lost their phone and backup codes

Options:
  -c, --config <file>  Content model (default: cms.config.ts, .mts, .js or .mjs)
  -p, --port <port>    Port (default: $PORT or 4000)
      --db <file>      SQLite database (default: $CMS_DB or data/cms.db)
  -o, --out <file>     Where the types command writes (default: cms-types.ts)
  -h, --help           Show this help
  -v, --version        Show the version`;

const configNames = ['cms.config.ts', 'cms.config.mts', 'cms.config.js', 'cms.config.mjs'];

function fail(message: string): never {
	console.error(`brace-cms: ${message}`);
	process.exit(1);
}

const { values, positionals } = (() => {
	try {
		return parseArgs({
			allowPositionals: true,
			options: {
				config: { type: 'string', short: 'c' },
				port: { type: 'string', short: 'p' },
				db: { type: 'string' },
				out: { type: 'string', short: 'o' },
				help: { type: 'boolean', short: 'h' },
				version: { type: 'boolean', short: 'v' },
			},
		});
	} catch (e) {
		fail(`${(e as Error).message}\n\n${help}`);
	}
})();

if (values.help) {
	console.log(help);
	process.exit(0);
}
if (values.version) {
	const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
	console.log(pkg.version);
	process.exit(0);
}
const command = positionals[0] ?? 'start';
const dbPath = resolve(values.db ?? process.env.CMS_DB ?? 'data/cms.db');

if (command === 'backup' && positionals.length <= 2) {
	// openDb would create a new, empty database
	if (!existsSync(dbPath)) fail(`no database at ${dbPath}. Pass --db or set CMS_DB.`);
	const db = openDb(dbPath);
	const file = positionals[1] ? resolve(positionals[1]) : join(backupDir(db)!, backupName());
	try {
		backup(db, file);
	} catch (e) {
		fail((e as Error).message);
	}
	console.log(`Backed up ${dbPath} to ${file}`);
	process.exit(0);
}
if (command === 'reset-two-factor' && positionals.length === 2) {
	if (!existsSync(dbPath)) fail(`no database at ${dbPath}. Pass --db or set CMS_DB.`);
	const db = openDb(dbPath);
	const email = positionals[1].trim().toLowerCase();
	if (!resetTwoFactor(db, email)) fail(`no user with the email ${email}`);
	const actor = { type: 'system' as const, name: 'brace-cms reset-two-factor', id: null };
	createAudit(db, { actorOf: () => actor }).write(actor, { action: 'user.two_factor_reset', collection: 'users', details: { email } });
	console.log(`Turned off two-factor login for ${email}. They can log in with their password and set it up again.`);
	process.exit(0);
}
if ((command !== 'start' && command !== 'types') || positionals.length > 1) fail(`unknown command "${positionals.join(' ')}"\n\n${help}`);

const configPath = values.config
	? resolve(values.config)
	: configNames.map((name) => resolve(name)).find((path) => existsSync(path));
if (!configPath || !existsSync(configPath)) {
	fail(`no content model found. Create cms.config.ts in ${process.cwd()} or pass --config.`);
}

// Node 24 runs a .ts config directly by stripping its types
const config: Config = await import(pathToFileURL(configPath).href).then(
	(module) => defineConfig(module.default),
	(e) => fail(`could not load ${configPath}: ${(e as Error).message}`),
);

if (command === 'types') {
	const file = resolve(values.out ?? 'cms-types.ts');
	try {
		writeFileSync(file, generateTypes(config));
	} catch (e) {
		fail((e as Error).message);
	}
	console.log(`Wrote the types of ${configPath} to ${file}`);
	process.exit(0);
}

const port = Number(values.port ?? process.env.PORT ?? 4000);
if (!Number.isInteger(port) || port <= 0) fail(`invalid port "${values.port ?? process.env.PORT}"`);

const api = getRequestListener(createApp({ config, db: openDb(dbPath) }).fetch);

// the admin's server-side code calls the API over HTTP, on this same server
process.env.CMS_API_URL ??= `http://127.0.0.1:${port}`;
// adapter-node assumes https unless ORIGIN is set, which fails its check on form posts.
// This server speaks plain http, so take the origin from the request's Host header,
// and from X-Forwarded-Proto when a TLS proxy sits in front.
process.env.PROTOCOL_HEADER ??= 'x-forwarded-proto';
// the admin passes uploads on to the API, so it must accept bodies as large as the API does
process.env.BODY_SIZE_LIMIT ??= String((config.media?.maxSize ?? defaultMaxSize) + 1024 * 1024);
process.env.HOST_HEADER ??= 'host';
const { handler: admin } = (await import(new URL('./admin/handler.js', import.meta.url).href)) as {
	handler: (req: IncomingMessage, res: ServerResponse) => void;
};

createServer((req, res) => {
	const path = req.url ?? '/';
	if (path === '/api' || path.startsWith('/api/') || path.startsWith('/api?') || path.startsWith('/uploads/')) {
		api(req, res);
	}
	else {
		req.headers['x-forwarded-proto'] ??= 'http';
		admin(req, res);
	}
})
	.on('error', (e) => fail(e.message))
	.listen(port, () => {
		console.log(`brace-cms on http://localhost:${port}`);
		console.log(`  content model: ${configPath}`);
		console.log(`  database:      ${dbPath}`);
	});
