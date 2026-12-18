// `brace-cms config diff <url-a> <url-b>`: compares what two running servers report at
// GET /api/configuration/environment. A secret is compared only by whether it is set and valid, and is never
// printed; neither is a token. The tokens come from the environment, never from the command line.
import { safeFetch } from '@brace-cms/api';

export type EnvironmentVariable = {
	name: string;
	secret: boolean;
	set: boolean;
	valid: boolean;
	value?: string;
};

export type EnvironmentStatus = {
	version?: string | null;
	nodeEnv?: string | null;
	variables: EnvironmentVariable[];
	config?: { path: string; secret?: boolean; set: boolean }[];
	settings?: { flags?: Record<string, unknown> };
};

export type Difference =
	| { kind: 'variable'; name: string; problem: 'only-in-a' | 'only-in-b' }
	| { kind: 'variable'; name: string; problem: 'set'; a: boolean; b: boolean }
	| { kind: 'variable'; name: string; problem: 'valid'; a: boolean; b: boolean }
	| { kind: 'variable'; name: string; problem: 'value'; a: string; b: string }
	| { kind: 'config'; path: string; a: boolean; b: boolean }
	| { kind: 'flag'; key: string; a: unknown; b: unknown };

export type DiffResult = {
	a: string;
	b: string;
	differences: Difference[];
	/** Shown, but not a difference that fails the run. */
	info: { version: [string | null, string | null]; nodeEnv: [string | null, string | null] };
};

export type DiffOptions = {
	urlA: string;
	urlB: string;
	tokenA: string;
	tokenB: string;
	/** Variable names to leave out, such as PORT or CMS_DB, which differ by design. */
	ignore?: string[];
	/** Default: `safeFetch`. */
	fetch?: typeof safeFetch;
};

/** The command could not run or a server could not be read. The command exits with 2. */
export class DiffError extends Error {}

const timeoutMs = 10_000;
const maxBytes = 5 * 1024 * 1024;
const path = '/api/configuration/environment';

/** The status address of a server's base address, with or without `/api` and a trailing slash. */
export function statusUrl(input: string): URL {
	let url: URL;
	try {
		url = new URL(input);
	} catch {
		throw new DiffError(`"${input}" is not a web address`);
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:')
		throw new DiffError(`"${input}" is not an http or https address`);
	if (url.username || url.password)
		throw new DiffError('put no user name or password in the address: use CMS_TOKEN_A and CMS_TOKEN_B');
	url.search = '';
	url.hash = '';
	url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/api$/, '') + path;
	return url;
}

async function load(url: URL, token: string, variable: string, fetch: typeof safeFetch): Promise<EnvironmentStatus> {
	let res: Response;
	try {
		res = await fetch(url, {
			headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
			allowPrivate: true,
			redirect: 'error',
			signal: AbortSignal.timeout(timeoutMs),
			maxBytes,
		});
	} catch (e) {
		const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
		const why = timedOut ? `no answer within ${timeoutMs / 1000} s` : e instanceof Error ? e.message : String(e);
		throw new DiffError(`could not reach ${url.origin}: ${why.split(token).join('***')}`);
	}
	if (res.status === 401 || res.status === 403)
		throw new DiffError(
			`${url.host} refused the token in ${variable} (${res.status}). Use an admin session token, or an API key made with "environment" on.`,
		);
	if (!res.ok) throw new DiffError(`${url.host} answered ${res.status} for ${url.pathname}`);
	let body: unknown;
	try {
		body = await res.json();
	} catch {
		throw new DiffError(`${url.host} did not answer with JSON: is this the address of a brace-cms server?`);
	}
	if (!body || typeof body !== 'object' || !Array.isArray((body as EnvironmentStatus).variables))
		throw new DiffError(`${url.host} did not answer with an environment status: is it a brace-cms 0.27 or later?`);
	return body as EnvironmentStatus;
}

const text = (value: unknown) => (typeof value === 'string' ? value : null);

/** The label of a side: its host, or `A` and `B` when both are the same. */
function labels(a: URL, b: URL): [string, string] {
	return a.host === b.host ? [`A (${a.host})`, `B (${b.host})`] : [a.host, b.host];
}

export function compare(
	a: EnvironmentStatus,
	b: EnvironmentStatus,
	labelA: string,
	labelB: string,
	ignore: string[] = [],
): DiffResult {
	const differences: Difference[] = [];
	const skipped = new Set(ignore);
	// names come from another server: Maps, never a plain object
	const varsA = new Map(a.variables.map((v) => [v.name, v]));
	const varsB = new Map(b.variables.map((v) => [v.name, v]));
	for (const name of new Set([...varsA.keys(), ...varsB.keys()])) {
		if (skipped.has(name)) continue;
		const x = varsA.get(name);
		const y = varsB.get(name);
		if (!x || !y) {
			differences.push({ kind: 'variable', name, problem: x ? 'only-in-a' : 'only-in-b' });
			continue;
		}
		if (!!x.set !== !!y.set) {
			differences.push({ kind: 'variable', name, problem: 'set', a: !!x.set, b: !!y.set });
			continue;
		}
		if (!x.set) continue;
		if (!!x.valid !== !!y.valid)
			differences.push({ kind: 'variable', name, problem: 'valid', a: !!x.valid, b: !!y.valid });
		// a secret's value is never compared, even if a server sent it
		if (!x.secret && !y.secret && typeof x.value === 'string' && typeof y.value === 'string' && x.value !== y.value)
			differences.push({ kind: 'variable', name, problem: 'value', a: x.value, b: y.value });
	}

	const configA = new Map((a.config ?? []).map((c) => [c.path, !!c.set]));
	const configB = new Map((b.config ?? []).map((c) => [c.path, !!c.set]));
	for (const p of new Set([...configA.keys(), ...configB.keys()])) {
		const x = configA.get(p) ?? false;
		const y = configB.get(p) ?? false;
		if (x !== y) differences.push({ kind: 'config', path: p, a: x, b: y });
	}

	const flagsA = new Map(Object.entries(a.settings?.flags ?? {}));
	const flagsB = new Map(Object.entries(b.settings?.flags ?? {}));
	for (const key of new Set([...flagsA.keys(), ...flagsB.keys()])) {
		const x = flagsA.get(key);
		const y = flagsB.get(key);
		if (JSON.stringify(x) !== JSON.stringify(y)) differences.push({ kind: 'flag', key, a: x, b: y });
	}

	return {
		a: labelA,
		b: labelB,
		differences,
		info: { version: [text(a.version), text(b.version)], nodeEnv: [text(a.nodeEnv), text(b.nodeEnv)] },
	};
}

export async function runDiff(options: DiffOptions): Promise<DiffResult> {
	const { urlA, urlB, tokenA, tokenB, ignore = [], fetch = safeFetch } = options;
	const a = statusUrl(urlA);
	const b = statusUrl(urlB);
	const [statusA, statusB] = await Promise.all([
		load(a, tokenA, 'CMS_TOKEN_A', fetch),
		load(b, tokenB, 'CMS_TOKEN_B', fetch),
	]);
	const [labelA, labelB] = labels(a, b);
	return compare(statusA, statusB, labelA, labelB, ignore);
}

/** One control-character-free line: values come from another server. */
const one = (value: unknown) => {
	const s = typeof value === 'string' ? value : (JSON.stringify(value) ?? 'missing');
	return s.replace(/\p{Cc}+/gu, ' ');
};
const quote = (value: unknown) => (value === undefined ? 'missing' : one(value));

export function formatDiff(result: DiffResult): string {
	const { a, b, differences } = result;
	const section = (title: string, lines: string[]) =>
		lines.length ? [`${title}`, ...lines.map((l) => `  ${l}`), ''] : [];
	const vars = differences.flatMap((d) => {
		if (d.kind !== 'variable') return [];
		const name = one(d.name);
		switch (d.problem) {
			case 'only-in-a':
				return [`${name}: only in ${a}`];
			case 'only-in-b':
				return [`${name}: only in ${b}`];
			case 'set':
				return [`${name}: ${d.a ? `set in ${a}, missing in ${b}` : `missing in ${a}, set in ${b}`}`];
			case 'valid':
				return [`${name}: ${d.a ? `valid in ${a}, not valid in ${b}` : `not valid in ${a}, valid in ${b}`}`];
			case 'value':
				return [`${name}: ${a} = ${one(d.a)}, ${b} = ${one(d.b)}`];
		}
	});
	const config = differences.flatMap((d) =>
		d.kind === 'config'
			? [`${one(d.path)}: ${d.a ? `set in ${a}, missing in ${b}` : `missing in ${a}, set in ${b}`}`]
			: [],
	);
	const flags = differences.flatMap((d) =>
		d.kind === 'flag' ? [`${one(d.key)}: ${a} = ${quote(d.a)}, ${b} = ${quote(d.b)}`] : [],
	);
	const [va, vb] = result.info.version;
	const [na, nb] = result.info.nodeEnv;
	const info = [
		...(va !== vb ? [`version: ${a} = ${va ?? 'unknown'}, ${b} = ${vb ?? 'unknown'}`] : []),
		...(na !== nb ? [`NODE_ENV: ${a} = ${na ?? 'unknown'}, ${b} = ${nb ?? 'unknown'}`] : []),
	];
	const lines = [
		...section('Variables', vars),
		...section('Config', config),
		...section('Flags', flags),
		...section('Info (not a difference)', info),
	];
	const head = differences.length
		? `${a} and ${b} differ in ${differences.length} ${differences.length === 1 ? 'place' : 'places'}.`
		: `${a} and ${b} have the same environment.`;
	return [head, '', ...lines].join('\n').trimEnd();
}
