#!/usr/bin/env node
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, watch, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { defineConfig, type Config } from '@brace-cms/schema';
import {
	applyRenames,
	backup,
	backupDir,
	backupName,
	createAudit,
	createStorage,
	exportData,
	generateTypes,
	importData,
	importWordpress,
	isEmptyDatabase,
	openDb,
	pendingRenames,
	resetTwoFactor,
	sendSmtp,
} from '@brace-cms/api';
import { DiffError, formatDiff, runDiff } from './diff.ts';
import { formatDoctor, runDoctor } from './doctor.ts';
import { apiUrlOf, fromEnv, portOf } from './env.ts';
import { createCms } from './server.ts';
import { shutdownOn } from './shutdown.ts';

const help = `Usage: brace-cms [start] [options]
       brace-cms dev [options]
       brace-cms types [--out <file>]
       brace-cms build [--out <file>] [--binary]
       brace-cms backup [file] [--db <file>]
       brace-cms export [file] [--db <file>]
       brace-cms import <file> [--dry-run] [--db <file>]
       brace-cms import <file> --from wordpress --map <file> [--dry-run] [--db <file>]
       brace-cms seed [file] [--db <file>]
       brace-cms rename [--yes] [--db <file>]
       brace-cms reset-two-factor <email> [--db <file>]
       brace-cms send-test-email <address>
       brace-cms check [--json] [--config <file>]
       brace-cms doctor [--json] [--config <file>] [--db <file>]
       brace-cms config diff <url-a> <url-b> [--ignore <NAME>]... [--json]

Commands:
  start          Serve the content API (/api) and the admin UI on one port (the default)
  dev            Like start, on this computer only: restarts when cms.config.ts or cms.schema.json
                 changes, and lets admins change cms.schema.json in the admin
  types          Write the TypeScript types of the content model, for @brace-cms/cms/client
  build          Write app.mjs: the content model, the API and the admin in one file, run with node app.mjs.
                 Needs esbuild (npm install --save-dev esbuild). With --binary, one executable that
                 needs no Node install, for this operating system; it also needs postject. It loads
                 sharp and the other optional packages from the node_modules of the folder it runs in.
  backup [file]  Copy the database to file, safely even while the server runs
                 (default: backups/brace-<time>.db next to the database)
  export [file]  Write the content as JSON (default: cms-export.json). Uploaded files aren't in it.
  import <file>  Create and update the entries of such a file; nothing is written if any is wrong.
                 With --from wordpress, <file> is a WordPress export (WXR) and --map says
                 which collections and fields to fill; images go next to the database.
  seed [file]    Import file (default: cms.seed.json) into a database that has no entries yet
  rename         Move the stored values of fields renamed with renamedFrom, after asking
  reset-two-factor <email>
                 Turn off two-factor login for a user who lost their phone and backup codes
  send-test-email <address>
                 Send one message with the email settings of the config, to check them
  check          Load and validate the content model alone: no database, no environment. Prints the collections
                 and their fields, or with --json { ok, config, collections } or { ok: false, error }. Exit code
                 0 when it is valid, 1 when it is not, 2 when it could not run (no config file, a wrong argument).
  doctor         Check before a deploy that the environment, database, file storage, mail server, webhooks and
                 cache purge target work, without changing anything. Exit code 0 when every check passes, 1 when
                 one fails, 2 when it could not run (no content model, a wrong argument).
  config diff <url-a> <url-b>
                 Compare the environment of two running servers: variables set or missing, valid or not, the
                 values of those that aren't secret, config paths and flags. Secrets are compared by whether
                 they are set, never printed. The addresses are the servers' own (with or without /api). The tokens
                 (an admin session token, or an API key made with "environment") come from $CMS_TOKEN_A and
                 $CMS_TOKEN_B. Exit code 0 when they are the same, 1 when they differ, 2 when it could not run.

Options:
  -c, --config <file>  Content model (default: cms.config.ts, .mts, .js or .mjs)
  -p, --port <port>    Port (default: $PORT or 4000)
      --host <address> Address to listen on (default: $HOST, or every address). dev always uses this computer only.
      --db <file>      SQLite database (default: $CMS_DB or data/cms.db)
  -o, --out <file>     Where the types command writes (default: cms-types.ts)
      --binary         build: make an executable instead of app.mjs (default name: brace-cms-app)
      --json           check, doctor, config diff: print the results as JSON
      --ignore <name>  config diff: leave a variable out, such as PORT or CMS_DB (repeatable)
      --dry-run        Say what import would do, without writing
      --from <system>  What import reads: wordpress
      --map <file>     The mapping for --from, as JSON
  -y, --yes            Don't ask before renaming
  -h, --help           Show this help
  -v, --version        Show the version`;

const configNames = ['cms.config.ts', 'cms.config.mts', 'cms.config.js', 'cms.config.mjs'];

function fail(message: string, code = 1): never {
	console.error(`brace-cms: ${message}`);
	process.exit(code);
}

/** doctor's exit code is 1 when a check fails, so what stops it from running is 2. */
const unusable = ['check', 'doctor', 'config'].includes(process.argv.slice(2).find((a) => !a.startsWith('-')) ?? '')
	? 2
	: 1;

/** The databases the command opened. The commands leave with process.exit, so they are closed when it runs. */
const opened: ReturnType<typeof openDb>[] = [];
process.on('exit', () => {
	for (const db of opened) if (db.isOpen) db.close();
});
const open = (path: string) => {
	const db = openDb(path);
	opened.push(db);
	return db;
};

const { values, positionals } = (() => {
	try {
		return parseArgs({
			allowPositionals: true,
			options: {
				config: { type: 'string', short: 'c' },
				port: { type: 'string', short: 'p' },
				host: { type: 'string' },
				db: { type: 'string' },
				out: { type: 'string', short: 'o' },
				help: { type: 'boolean', short: 'h' },
				version: { type: 'boolean', short: 'v' },
				'dry-run': { type: 'boolean' },
				binary: { type: 'boolean' },
				from: { type: 'string' },
				map: { type: 'string' },
				yes: { type: 'boolean', short: 'y' },
				json: { type: 'boolean' },
				ignore: { type: 'string', multiple: true },
			},
		});
	} catch (e) {
		fail(`${(e as Error).message}\n\n${help}`, unusable);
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
const dbPath = resolve(values.db || fromEnv('CMS_DB') || 'data/cms.db');
/** For import and seed: a dry run must not create the database, so without one it works on an empty one in memory. */
const openForImport = () => open(values['dry-run'] && !existsSync(dbPath) ? ':memory:' : dbPath);

if (command === 'backup' && positionals.length <= 2) {
	// openDb would create a new, empty database
	if (!existsSync(dbPath)) fail(`no database at ${dbPath}. Pass --db or set CMS_DB.`);
	const db = open(dbPath);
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
	const db = open(dbPath);
	const email = positionals[1].trim().toLowerCase();
	if (!resetTwoFactor(db, email)) fail(`no user with the email ${email}`);
	const actor = { type: 'system' as const, name: 'brace-cms reset-two-factor', id: null };
	createAudit(db, { actorOf: () => actor }).write(actor, {
		action: 'user.two_factor_reset',
		collection: 'users',
		details: { email },
	});
	console.log(`Turned off two-factor login for ${email}. They can log in with their password and set it up again.`);
	process.exit(0);
}
if (command === 'config') {
	if (positionals[1] !== 'diff' || positionals.length !== 4)
		fail(`usage: brace-cms config diff <url-a> <url-b>\n\n${help}`, 2);
	const [tokenA, tokenB] = [process.env.CMS_TOKEN_A, process.env.CMS_TOKEN_B];
	if (!tokenA) fail('set the token of the first server in CMS_TOKEN_A', 2);
	if (!tokenB) fail('set the token of the second server in CMS_TOKEN_B', 2);
	try {
		const result = await runDiff({
			urlA: positionals[2],
			urlB: positionals[3],
			tokenA,
			tokenB,
			ignore: values.ignore,
		});
		console.log(values.json ? JSON.stringify(result, null, '\t') : formatDiff(result));
		process.exit(result.differences.length ? 1 : 0);
	} catch (e) {
		if (e instanceof DiffError) fail(e.message, 2);
		throw e;
	}
}
/** The commands that need the content model, and how many arguments each takes at most. */
const withConfig: Record<string, number> = {
	start: 0,
	dev: 0,
	build: 0,
	types: 0,
	export: 1,
	import: 1,
	seed: 1,
	rename: 0,
	'send-test-email': 1,
	doctor: 0,
	check: 0,
};
if (
	!(command in withConfig) ||
	positionals.length > withConfig[command] + 1 ||
	((command === 'import' || command === 'send-test-email') && !positionals[1])
)
	fail(`unknown command "${positionals.join(' ')}"\n\n${help}`, unusable);
if (values.json && command !== 'doctor' && command !== 'check') fail('--json goes with check, doctor and config diff');
if (values.ignore) fail('--ignore goes with config diff');

const configPath = values.config
	? resolve(values.config)
	: configNames.map((name) => resolve(name)).find((path) => existsSync(path));
if (!configPath || !existsSync(configPath)) {
	fail(`no content model found. Create cms.config.ts in ${process.cwd()} or pass --config.`, unusable);
}

/** Set by `dev` for the server it starts. It makes the content model writable from the admin. */
const development = command === 'start' && process.env.BRACE_CMS_DEV === '1';
if ((command === 'dev' || development) && process.env.NODE_ENV === 'production') {
	fail('dev is for your own computer: it lets the admin change the content model. Use start in production.');
}
const schemaFile = join(dirname(configPath), 'cms.schema.json');
const port = portOf(values.port);
if ((command === 'start' || command === 'dev') && (!Number.isInteger(port) || port <= 0))
	fail(`invalid port "${values.port || fromEnv('PORT')}"`);
// dev and what it starts listen on this computer only, as they let the admin change the content model
const host = values.host || (development ? undefined : fromEnv('HOST'));
if (values.host && (command === 'dev' || development))
	fail('--host is not for dev: it listens on this computer only. Use start to listen elsewhere.');

// dev doesn't load the config itself: it runs start in a process of its own, again after each change
if (command === 'dev') {
	const args = [
		...process.execArgv,
		process.argv[1],
		'start',
		'--config',
		configPath,
		'--db',
		dbPath,
		'--port',
		String(port),
	];
	let child: ChildProcess;
	let restarting = false;
	let stopping = false;
	const run = () => {
		restarting = false;
		child = spawn(process.execPath, args, { stdio: 'inherit', env: { ...process.env, BRACE_CMS_DEV: '1' } });
		child.on('exit', (code) => {
			if (stopping) process.exit(code ?? 0);
			if (restarting) run();
			else console.log('brace-cms: stopped; waiting for a change to the content model');
		});
	};
	let timer: NodeJS.Timeout | undefined;
	const watched = new Set([basename(configPath), basename(schemaFile)]);
	watch(dirname(configPath), (_, name) => {
		if (!name || !watched.has(name)) return;
		clearTimeout(timer);
		// editors write a file in several steps
		timer = setTimeout(() => {
			console.log(`brace-cms: ${name} changed, restarting`);
			if (child.exitCode !== null || child.signalCode !== null) return run();
			restarting = true;
			child.kill();
		}, 300);
	});
	for (const signal of ['SIGINT', 'SIGTERM'] as const) {
		// the server stops itself on the signal; this waits for it, and leaves when it has
		process.on(signal, () => {
			stopping = true;
			clearTimeout(timer);
			if (child.exitCode !== null || child.signalCode !== null) process.exit(0);
			child.kill(signal);
		});
	}
	run();
	// the watcher and the server keep this process alive
	await new Promise(() => {});
}

// the build bundles the config itself, TypeScript and imports included
if (command === 'build') {
	const out = values.out ?? (values.binary ? 'brace-cms-app' : 'app.mjs');
	try {
		const { build } = await import('./build.ts');
		const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
		const done = await build({ configPath, out, binary: !!values.binary, version });
		console.log(`Wrote ${done.file} (${(done.size / 1024 / 1024).toFixed(1)} MB)`);
		console.log(values.binary ? `Run it with ${done.file} --port 8080` : `Run it with: node ${out} --port 8080`);
	} catch (e) {
		fail((e as Error).message);
	}
	process.exit(0);
}

if (command === 'check') {
	try {
		const checked = defineConfig((await import(pathToFileURL(configPath).href)).default);
		// what the types and the API are generated from must not throw either
		generateTypes(checked);
		const collections = checked.collections.map((c) => ({
			slug: c.slug,
			single: !!c.single,
			fields: c.fields.map((f) => f.name),
		}));
		if (values.json) console.log(JSON.stringify({ ok: true, config: configPath, collections }, null, '\t'));
		else {
			console.log(`${configPath} is valid: ${collections.length} collection${collections.length === 1 ? '' : 's'}`);
			for (const c of collections) console.log(`  ${c.slug}${c.single ? ' (single)' : ''}: ${c.fields.join(', ')}`);
		}
		process.exit(0);
	} catch (e) {
		if (values.json)
			console.log(JSON.stringify({ ok: false, config: configPath, error: (e as Error).message }, null, '\t'));
		else console.error(`brace-cms: ${configPath} is not valid: ${(e as Error).message}`);
		process.exit(1);
	}
}

// Node 24 runs a .ts config directly by stripping its types
// (the checks of defineConfig throw too, so they are inside the try)
let config: Config;
try {
	config = defineConfig((await import(pathToFileURL(configPath).href)).default);
} catch (e) {
	fail(`could not load ${configPath}: ${(e as Error).message}`, unusable);
}

if (command === 'doctor') {
	const results = await runDoctor({ config, dbPath });
	console.log(values.json ? JSON.stringify(results, null, '\t') : formatDoctor(results));
	process.exit(results.every((r) => r.ok) ? 0 : 1);
}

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

if (command === 'send-test-email') {
	const { email } = config;
	if (!email) fail(`${configPath} has no email settings`);
	const to = positionals[1];
	try {
		await sendSmtp(email.smtp, {
			from: email.from,
			to: [to],
			subject: 'brace-cms test',
			text: 'Your email settings work.',
		});
	} catch (e) {
		fail((e as Error).message);
	}
	console.log(`The mail server took a message for ${to}.`);
	process.exit(0);
}

if (command === 'rename') {
	if (!existsSync(dbPath)) fail(`no database at ${dbPath}. Pass --db or set CMS_DB.`);
	const db = open(dbPath);
	const renames = pendingRenames(db, config);
	if (!renames.length) {
		console.log('No values are stored under an old field name.');
		process.exit(0);
	}
	for (const r of renames)
		console.log(`${r.collection}: ${r.from} → ${r.to} (${r.entries} entries, ${r.versions} versions)`);
	if (!values.yes) {
		const prompt = createInterface({ input: process.stdin, output: process.stdout });
		// stdin that ends leaves the question unanswered for good
		const closed = new Promise<string>((done) => prompt.once('close', () => done('')));
		const answer = await Promise.race([
			prompt.question('Move these values? A backup first is a good idea. [y/N] '),
			closed,
		]);
		prompt.close();
		if (!/^y(es)?$/i.test(answer.trim())) fail('nothing was moved');
	}
	try {
		applyRenames(db, config);
	} catch (e) {
		fail((e as Error).message);
	}
	console.log('Moved. renamedFrom can now be removed from the config.');
	process.exit(0);
}
if (command === 'export') {
	if (!existsSync(dbPath)) fail(`no database at ${dbPath}. Pass --db or set CMS_DB.`);
	const file = resolve(positionals[1] ?? 'cms-export.json');
	let data;
	try {
		data = exportData(open(dbPath), config);
	} catch (e) {
		fail((e as Error).message);
	}
	writeFileSync(file, `${JSON.stringify(data, null, '\t')}\n`);
	console.log(`Exported ${data.entries.length} entries and ${data.media.length} media rows to ${file}`);
	process.exit(0);
}
if (command === 'import' && values.from !== undefined) {
	if (values.from !== 'wordpress') fail(`--from takes wordpress, not "${values.from}"`);
	if (!values.map) fail('--from wordpress needs --map, a JSON file naming the collections and fields');
	const read = (path: string) => {
		try {
			return readFileSync(resolve(path), 'utf8');
		} catch (e) {
			fail(`could not read ${path}: ${(e as Error).message}`);
		}
	};
	const dryRun = !!values['dry-run'];
	let result;
	try {
		const uploadsDir = join(dirname(dbPath), 'uploads');
		result = await importWordpress(openForImport(), config, read(positionals[1]), JSON.parse(read(values.map)), {
			uploadsDir,
			storage: createStorage(config.media?.storage, uploadsDir),
			dryRun,
		});
	} catch (e) {
		fail((e as Error).message);
	}
	for (const note of result.notes) console.log(`note: ${note}`);
	if (result.problems.length) fail(`nothing was written:\n  ${result.problems.join('\n  ')}`);
	console.log(
		`${dryRun ? 'Would create' : 'Created'} ${result.created} and ${dryRun ? 'update' : 'updated'} ${result.updated} entries, with ${result.images} images.`,
	);
	process.exit(0);
}
if (values.from !== undefined || values.map !== undefined) fail('--from and --map go with import');
if (command === 'import' || command === 'seed') {
	const file = resolve(positionals[1] ?? 'cms.seed.json');
	let data: unknown;
	try {
		data = JSON.parse(readFileSync(file, 'utf8'));
	} catch (e) {
		fail(`could not read ${file}: ${(e as Error).message}`);
	}
	const db = openForImport();
	if (command === 'seed' && !isEmptyDatabase(db)) {
		console.log(`${dbPath} already has content, so it is not seeded.`);
		process.exit(0);
	}
	const dryRun = !!values['dry-run'];
	let result;
	try {
		result = importData(db, config, data, { dryRun });
	} catch (e) {
		fail((e as Error).message);
	}
	if (result.problems.length) fail(`nothing was written:\n  ${result.problems.join('\n  ')}`);
	console.log(
		`${dryRun ? 'Would create' : 'Created'} ${result.created} and ${dryRun ? 'update' : 'updated'} ${result.updated} entries.`,
	);
	process.exit(0);
}

const cms = await createCms({
	config,
	db: dbPath,
	apiUrl: apiUrlOf(fromEnv('CMS_API_URL'), port),
	schemaFile: development ? schemaFile : undefined,
	version: (() => {
		try {
			return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
		} catch {
			return undefined; // a copy of the command bundled without its package.json
		}
	})(),
});

const server = createServer(cms.handler)
	.on('error', (e) => {
		cms.close();
		fail(e.message);
	})
	// in development the content model can be changed, so only this computer may reach it
	.listen({ port, host: development ? '127.0.0.1' : host }, () => {
		console.log(`brace-cms on http://${host?.includes(':') ? `[${host}]` : (host ?? 'localhost')}:${port}`);
		console.log(`  content model: ${configPath}`);
		console.log(`  database:      ${dbPath}`);
		if (development) console.log('  development mode: admins can change cms.schema.json in the admin');
	});

// SIGINT and SIGTERM: finish the requests under way, then close the database
shutdownOn(server, cms);
