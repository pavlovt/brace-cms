// Measures the API over HTTP with many connections: see README.md. Run: pnpm bench:http [-- --size=10000]
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fork } from 'node:child_process';
import { parseArgs } from 'node:util';
import { type LoadVariant, type MeasuredServer, runLoad, startServer } from '../load/index.js';
import type { CpuProfile } from '../load/profile.js';
import { shares } from './profile.ts';
import {
	findings,
	isValid,
	type Listed,
	listedOf,
	type Round,
	type Row,
	rowOf,
	type Statement,
	table,
} from './report.ts';
import { type BenchRequest, requestsOf } from './requests.ts';
import { countsOf, seedVersion } from './seed.ts';
import { git, prepare, type Variant, type VariantName, variantNames } from './variants.ts';

const { values } = parseArgs({
	// `pnpm bench:http -- --size=10000` hands on the `--` too
	args: process.argv.slice(2).filter((arg) => arg !== '--'),
	options: {
		size: { type: 'string', default: '10000' },
		variants: { type: 'string', default: variantNames.join(',') },
		only: { type: 'string' },
		rounds: { type: 'string', default: '5' },
		duration: { type: 'string', default: '10' },
		warmup: { type: 'string', default: '3' },
		connections: { type: 'string', default: '64' },
		rate: { type: 'string' },
		seed: { type: 'string', default: '1' },
		port: { type: 'string', default: '0' },
		profile: { type: 'boolean', default: false },
		data: { type: 'string', default: join(tmpdir(), 'brace-cms-bench') },
		fresh: { type: 'boolean', default: false },
	},
});
const number = (name: 'size' | 'rounds' | 'duration' | 'warmup' | 'connections' | 'seed' | 'port', least: number) => {
	const value = Number(values[name]);
	if (!Number.isFinite(value) || value < least) throw new Error(`--${name} is a number from ${least}`);
	return value;
};
const settings = {
	size: number('size', 1000),
	rounds: number('rounds', 0),
	/** Seconds. */
	duration: number('duration', 0.1),
	warmup: number('warmup', 0),
	connections: number('connections', 1),
	rate: values.rate === undefined ? undefined : Number(values.rate),
	seed: number('seed', 0),
};
if (settings.rate !== undefined && !(settings.rate > 0)) throw new Error('--rate is a number above 0');
const names = values.variants.split(',') as VariantName[];
const strange = names.filter((name) => !variantNames.includes(name));
if (strange.length) throw new Error(`--variants: no ${strange.join(', ')}. There are ${variantNames.join(', ')}`);

const startedAt = new Date().toISOString();
const serverFile = new URL('./server.ts', import.meta.url);
const running: MeasuredServer[] = [];
let ports = number('port', 0);

const envOf = (variant: Variant, file: string) => ({ BENCH_VARIANT: variant.folder, BENCH_DB: file });

async function start(variant: Variant, file: string, more: Record<string, string> = {}) {
	const port = ports ? ports++ : 0;
	const server = await startServer(serverFile, { env: { ...envOf(variant, file), BENCH_PORT: String(port), ...more } });
	running.push(server);
	return server;
}

/** The database of a size, made once and kept: a million posts take a while. Every run works on copies of it. */
async function database(maker: Variant): Promise<string> {
	const folder = join(values.data, 'data');
	const name = `${settings.size}-${settings.seed}-v${seedVersion}`;
	const file = join(folder, `${name}.db`);
	const mark = join(folder, `${name}.done`);
	// what the application clears out after 30 days is ten days old when it is made
	const young = existsSync(mark) && Date.now() - statSync(mark).mtimeMs < 10 * 86_400_000;
	if (young && !values.fresh) return file;
	mkdirSync(folder, { recursive: true });
	for (const end of ['', '-wal', '-shm', '-journal']) rmSync(`${file}${end}`, { force: true });
	rmSync(mark, { force: true });
	console.log(`Making ${settings.size.toLocaleString('en')} posts in ${file}`);
	await new Promise<void>((resolve, reject) => {
		const env = { ...process.env, ...envOf(maker, file), BENCH_SEED: String(settings.size) };
		const child = fork(serverFile, { env: { ...env, BENCH_START: String(settings.seed) }, stdio: 'inherit' });
		child.once('error', reject);
		child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`The seed ended with code ${code}`))));
	});
	writeFileSync(mark, startedAt);
	return file;
}

async function ask(server: MeasuredServer, { method = 'GET', path, headers = {}, body }: LoadVariant) {
	const answer = await fetch(server.url + path, { method, headers, ...(body !== undefined && { body }) });
	return { status: answer.status, text: await answer.text() };
}

const measured = (request: BenchRequest, variant: Variant) => variant.name !== 'hono' || request.same === true;

async function main() {
	const variants = names.map((name) => prepare(name, values.data));
	const seeded = await database(variants[0]);
	const copies = join(values.data, `run-${process.pid}`);
	mkdirSync(copies, { recursive: true });
	cleanups.push(() => rmSync(copies, { recursive: true, force: true }));
	const fileOf = (variant: Variant) => {
		const file = join(copies, `${variant.name}.db`);
		if (!existsSync(file)) copyFileSync(seeded, file);
		return file;
	};

	// what each request runs, one at a time, in a server of its own: the list costs time
	const db = new DatabaseSync(seeded, { readOnly: true });
	const tables = new Set(
		(
			db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%'").all() as {
				name: string;
			}[]
		).map((row) => row.name),
	);
	db.close();
	const statements: Record<string, Record<string, Listed>> = {};
	const lines: string[] = [];
	const refused: string[] = [];
	let known: string[] = [];
	const wanted = values.only?.split(',');
	const chosen = (request: BenchRequest) => !wanted || wanted.includes(request.name);
	for (const variant of variants) {
		const server = await start(variant, fileOf(variant), { BENCH_LIST: '1' });
		const requests = requestsOf(settings.size, await server.ask('tokens'));
		known = requests.map(({ name }) => name);
		statements[variant.name] = {};
		for (const request of requests.filter((one) => chosen(one) && measured(one, variant))) {
			await server.ask('statements');
			const answer = await ask(server, request.variants[0]);
			if (answer.status !== (request.status ?? 200))
				refused.push(`${request.name} on ${variant.name}: ${answer.status} ${answer.text.slice(0, 300)}`);
			// what a write does after its answer, such as its webhooks, belongs to it
			if (request.writes) await new Promise((resolve) => setTimeout(resolve, 100));
			const listed = listedOf(await server.ask<Statement[]>('statements'), tables);
			statements[variant.name][request.name] = listed;
			if (variant === variants[0]) lines.push(...findings(request.name, listed, request.scans));
		}
		await server.ask('reset');
		await server.stop();
	}
	if (refused.length) throw new Error(`These requests don't answer as they should:\n  ${refused.join('\n  ')}`);
	const unknown = (wanted ?? []).filter((name) => name !== 'mixed' && !known.includes(name));
	if (unknown.length) throw new Error(`--only: no ${unknown.join(', ')}. There are ${known.join('; ')}; mixed`);

	const servers = new Map<Variant, { server: MeasuredServer; requests: BenchRequest[] }>();
	for (const variant of variants) {
		const server = await start(variant, fileOf(variant));
		servers.set(variant, { server, requests: requestsOf(settings.size, await server.ask('tokens')) });
	}
	/** One kind of request, or `mixed`: those that every variant answers with the same code, by their weight. */
	const loadOf = (name: string, variant: Variant) => {
		const { requests } = servers.get(variant)!;
		return name === 'mixed'
			? requests.filter((one) => one.same === true && !one.scans && !one.writes)
			: requests.filter((one) => one.name === name && measured(one, variant));
	};
	const run = async (name: string, variant: Variant, seconds: number, seed: number): Promise<Round> => {
		const { server } = servers.get(variant)!;
		const requests = loadOf(name, variant);
		await server.begin();
		const load = await runLoad({
			url: server.url,
			requests: requests.map(({ name, weight, status, variants }) => ({ name, weight, status, variants })),
			connections: settings.connections,
			duration: seconds * 1000,
			...(settings.rate !== undefined && { rate: settings.rate }),
			seed,
		});
		const cost = await server.read();
		if (requests.some((one) => one.writes)) await server.ask('reset');
		return { load, cost };
	};

	// those that read everything on purpose take seconds with much data: under load only when they are asked for
	const everything = new Set(
		requestsOf(settings.size, { session: '', key: '' }).flatMap((one) => (one.scans ? [one.name] : [])),
	);
	const scenarios = [...known, 'mixed'].filter((name) => (wanted ? wanted.includes(name) : !everything.has(name)));
	const pairs = scenarios.map((name) => ({ name, on: variants.filter((one) => loadOf(name, one).length) }));
	console.log(
		`\n${settings.size.toLocaleString('en')} posts, ${settings.connections} connections, ` +
			`${settings.rate === undefined ? 'as fast as they go' : `${settings.rate} requests per second`}, ` +
			`${settings.rounds} rounds of ${settings.duration} s`,
	);
	if (settings.warmup && settings.rounds)
		for (const { name, on } of pairs)
			for (const variant of on) await run(name, variant, settings.warmup, settings.seed);

	const rounds = new Map<string, Round[]>();
	const keyOf = (name: string, variant: Variant) => `${name}\n${variant.name}`;
	for (let round = 0; round < settings.rounds; round++) {
		for (const { name, on } of pairs) {
			// another variant begins in each round, and every second round goes the other way round
			const turned = on.map((_, i) => on[(i + (round >> 1)) % on.length]);
			for (const variant of round % 2 ? turned.reverse() : turned) {
				const key = keyOf(name, variant);
				rounds.set(key, [
					...(rounds.get(key) ?? []),
					await run(name, variant, settings.duration, settings.seed + round),
				]);
			}
		}
		process.stdout.write('.');
	}
	if (settings.rounds) console.log('\n');
	const rows: Row[] = pairs.flatMap(({ name, on }) =>
		on.flatMap((variant) => {
			const of = rounds.get(keyOf(name, variant));
			return of ? [rowOf(name, variant.name, of)] : [];
		}),
	);

	const folder = join(values.data, 'results');
	mkdirSync(folder, { recursive: true });
	const file = join(folder, `${settings.size}-${startedAt.replaceAll(/[:.]/g, '-')}`);
	const all = [...rounds.values()].flat();
	const profiles: Record<string, Record<string, ReturnType<typeof shares>>> = {};
	if (values.profile) {
		// apart from the rounds: a profiler costs time
		for (const { name, on } of pairs) {
			for (const variant of on) {
				const { server } = servers.get(variant)!;
				await server.startProfile();
				all.push(await run(name, variant, settings.duration, settings.seed));
				const profile = (await server.stopProfile()) as CpuProfile;
				writeFileSync(`${file}-${name.replaceAll(/\W+/g, '-')}-${variant.name}.cpuprofile`, JSON.stringify(profile));
				(profiles[name] ??= {})[variant.name] = shares(profile);
			}
		}
	}

	const problems = [
		...new Set(
			all.flatMap(({ load }) => [
				...load.errorSamples,
				...(load.errors || isValid(load) ? [] : ['A server did not hold the rate']),
			]),
		),
	];
	const result = {
		valid: problems.length === 0,
		problems,
		date: startedAt,
		commit: git('rev-parse', '--short', 'HEAD'),
		changed: git('status', '--porcelain') !== '',
		machine: {
			cpu: cpus()[0]?.model.trim(),
			cores: cpus().length,
			memory: totalmem(),
			system: `${platform()} ${release()}`,
		},
		versions: { node: process.version, sqlite: process.versions.sqlite },
		variants: variants.map(({ name, commit, changed, versions }) => ({ name, commit, changed, versions })),
		settings,
		rows: { ...countsOf(settings.size), databaseBytes: statSync(seeded).size },
		notOnHono: requestsOf(settings.size, { session: '', key: '' }).flatMap(({ name, same }) =>
			same === true ? [] : [{ name, why: same }],
		),
		findings: lines,
		statements,
		results: rows,
		rounds: Object.fromEntries([...rounds].map(([key, of]) => [key.replace('\n', ' on '), of])),
		profiles,
	};
	writeFileSync(`${file}.json`, `${JSON.stringify(result, null, '\t')}\n`);

	if (rows.length) console.log(table(rows));
	for (const [name, of] of Object.entries(profiles)) {
		for (const [variant, { groups, functions }] of Object.entries(of)) {
			console.log(`\nCPU of ${name} on ${variant}, in percent`);
			console.log(`  ${groups.map((group) => `${group.name} ${group.share.toFixed(1)}`).join(', ')}`);
			for (const one of functions.slice(0, 5))
				console.log(`  ${one.share.toFixed(1).padStart(5)}  ${one.name}  ${one.at}`);
		}
	}
	if (lines.length) console.log(`\nWhat the statements show:\n  ${lines.join('\n  ')}`);
	console.log(`\nWritten to ${file}.json`);
	const busiest = Math.max(0, ...rows.map((row) => row.generatorBusy));
	if (busiest > 0.8)
		console.log(`The load generator was ${Math.round(busiest * 100)}% busy: it may have been the limit.`);
	if (settings.rounds < 5) console.log('Fewer than five rounds: not a result to publish.');
	if (problems.length) {
		console.error(`INVALID, the times of these requests mean nothing:\n  ${problems.join('\n  ')}`);
		process.exitCode = 1;
	}
}

/** What has to go, however the run ends. */
const cleanups: (() => unknown)[] = [];
const clean = async () => {
	for (const server of running) await server.stop().catch(() => {});
	for (const cleanup of cleanups.splice(0)) cleanup();
};
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => clean().then(() => process.exit(130)));
try {
	await main();
} catch (error) {
	console.error(error);
	process.exitCode = 1;
} finally {
	await clean();
}
