// `brace-cms doctor`: checks that what the config and the environment promise is there, before a deploy. Each check
// stands alone and never throws out. Nothing secret is printed: not a variable's value, a token, a password, nor
// the path of a webhook's address (which may hold a secret).
import { accessSync, constants, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { aiKeyEnv, type Config } from '@brace-cms/schema';
import { checkSmtp, createStorage, envProblems, checkEnv, purgeCheckRequest, safeFetch } from '@brace-cms/api';

export type DoctorResult = {
	check: string;
	/** False when the check found a problem. A skipped check is ok. */
	ok: boolean;
	/** The feature isn't configured, so there was nothing to check. */
	skipped?: true;
	/** Passed, but something is worth a look; it doesn't change the exit code. */
	warn?: true;
	detail: string;
};

export type DoctorOptions = {
	config: Config;
	/** The SQLite file the server would open. */
	dbPath: string;
	/** Default: process.env. */
	env?: Record<string, string | undefined>;
	/** For the calls to webhooks and the purge target. Default: `safeFetch`. */
	fetch?: typeof safeFetch;
};

const webhookTimeoutMs = 5_000;
const storageTimeoutMs = 15_000;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** One line, with no control characters: names and details may come from stored data. */
const oneLine = (text: string) => text.replace(/\p{Cc}+/gu, ' ').trim();
const origin = (url: string) => {
	try {
		return new URL(url).origin;
	} catch {
		return 'an address that is not valid';
	}
};

/** The error's message with the address left out, as it may hold a token in its path or query. */
const without = (text: string, url: string) => (url ? text.split(url).join(origin(url)) : text);

/** The nearest folder at or above `dir` that exists, as that is where `mkdir -p` would start writing. */
function existingFolder(dir: string): string {
	let at = dir;
	while (!existsSync(at) && dirname(at) !== at) at = dirname(at);
	return at;
}

function writable(dir: string) {
	accessSync(existingFolder(dir), constants.W_OK);
}

async function within<T>(ms: number, work: Promise<T>, what: string): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	try {
		return await Promise.race([
			work,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms / 1000} s`)), ms);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

/** Runs a check; a throw becomes a failed result. */
async function guard(check: string, run: () => Promise<Omit<DoctorResult, 'check'>> | Omit<DoctorResult, 'check'>) {
	try {
		return { check, ...(await run()) };
	} catch (e) {
		return { check, ok: false, detail: message(e) };
	}
}

function environment({ config, env }: { config: Config; env: Record<string, string | undefined> }) {
	const problems = envProblems(config, env);
	if (problems.length) return { ok: false, detail: problems.join('; ') };
	return {
		ok: true,
		detail: `${checkEnv(config, env).length} variables checked, and the values the config needs are set`,
	};
}

function database(dbPath: string) {
	if (dbPath === ':memory:') return { ok: true, skipped: true as const, detail: 'an in-memory database' };
	if (!existsSync(dbPath)) {
		writable(dirname(dbPath));
		return {
			ok: true,
			detail: `no database at ${dbPath} yet; the server creates it on its first start (its folder is writable)`,
		};
	}
	accessSync(dirname(dbPath), constants.W_OK);
	// opening a file that exists changes nothing; the lock is what a write needs
	const db = new DatabaseSync(dbPath);
	try {
		db.exec('PRAGMA busy_timeout = 3000');
		db.exec('BEGIN IMMEDIATE');
		db.exec('ROLLBACK');
	} finally {
		db.close();
	}
	return { ok: true, detail: `${dbPath} is writable: its folder is, and a write lock can be taken` };
}

async function storage({ config, dbPath }: { config: Config; dbPath: string }) {
	const s3 = config.media?.storage;
	if (!s3) {
		const uploads = join(dirname(dbPath), 'uploads');
		writable(uploads);
		return { ok: true, skipped: true as const, detail: `local; ${uploads} is writable` };
	}
	// a file that isn't there is the good answer: it shows that the bucket answers and takes the keys
	try {
		const body = await within(
			storageTimeoutMs,
			createStorage(s3, undefined).get('doctor-probe/probe.txt'),
			'the bucket',
		);
		await body?.cancel();
	} catch (e) {
		const text = message(e);
		const hint = / 40[13]$/.test(text)
			? '; check the access key and its rights (a key that may not list the bucket is also refused a missing file)'
			: '';
		return { ok: false, detail: `bucket ${s3.bucket}: ${text}${hint}` };
	}
	return { ok: true, detail: `bucket ${s3.bucket} answers and takes the access key` };
}

async function mail(config: Config) {
	const email = config.email;
	if (!email) return { ok: true, skipped: true as const, detail: 'no email settings' };
	const { smtp } = email;
	const session = await within(25_000, checkSmtp(smtp), 'the mail server');
	const how = { tls: 'over TLS', starttls: 'with STARTTLS', none: 'unencrypted, on this computer' }[session.encryption];
	return {
		ok: true,
		detail: `${smtp.host} answered ${how}${session.login ? ' and took the login' : ''}; no message was sent`,
	};
}

/** The AI provider's key is optional: without it the server starts and the AI buttons answer that there is no key. */
function ai({ config, env }: { config: Config; env: Record<string, string | undefined> }) {
	if (!config.ai) return { ok: true, skipped: true as const, detail: 'no AI provider is configured' };
	const name = aiKeyEnv(config.ai);
	if (!name) return { ok: true, detail: `${config.ai.provider} needs no key` };
	if (!env[name])
		return { ok: true, warn: true as const, detail: `${name} is not set, so the AI features will say there is no key` };
	return { ok: true, detail: `${name} is set` };
}

/** The enabled webhooks, from the database as it is; undefined when there is none to read. */
function enabledWebhooks(dbPath: string): { name: string; url: string }[] | undefined {
	if (dbPath === ':memory:' || !existsSync(dbPath)) return undefined;
	const db = new DatabaseSync(dbPath, { readOnly: true });
	try {
		return db.prepare('SELECT name, url FROM webhooks WHERE enabled = 1 ORDER BY created_at').all() as {
			name: string;
			url: string;
		}[];
	} catch {
		return undefined; // a database from before webhooks
	} finally {
		db.close();
	}
}

async function webhooks({
	config,
	dbPath,
	fetch,
}: {
	config: Config;
	dbPath: string;
	fetch: typeof safeFetch;
}): Promise<DoctorResult[]> {
	let rows: { name: string; url: string }[] | undefined;
	try {
		rows = enabledWebhooks(dbPath);
	} catch (e) {
		return [{ check: 'webhooks', ok: false, detail: `could not read them: ${message(e)}` }];
	}
	if (!rows) return [{ check: 'webhooks', ok: true, skipped: true, detail: 'no database yet' }];
	if (!rows.length) return [{ check: 'webhooks', ok: true, skipped: true, detail: 'no enabled webhooks' }];
	const allowPrivate = config.webhooks?.allowPrivate === true;
	return Promise.all(
		rows.map(({ name, url }) =>
			guard(`webhook ${name}`, async () => {
				try {
					// a redirect is an answer: where it leads is not what is being checked
					const res = await fetch(url, {
						method: 'HEAD',
						redirect: 'manual',
						allowPrivate,
						signal: AbortSignal.timeout(webhookTimeoutMs),
					});
					await res.body?.cancel();
					return { ok: true, detail: `${origin(url)} answered ${res.status}` };
				} catch (e) {
					return { ok: false, detail: `${origin(url)} could not be reached: ${without(message(e), url)}` };
				}
			}),
		),
	);
}

async function purge({
	config,
	env,
	fetch,
}: {
	config: Config;
	env: Record<string, string | undefined>;
	fetch: typeof safeFetch;
}) {
	const target = config.cache?.purge;
	if (!target) return { ok: true, skipped: true as const, detail: 'no cache purge is configured' };
	const request = purgeCheckRequest(target, env);
	const where = origin(request.url);
	let status: number;
	try {
		// the operator set the address, so it may be on this computer or the intranet
		const res = await fetch(request.url, {
			method: request.method,
			headers: request.headers,
			redirect: 'manual',
			allowPrivate: true,
			signal: AbortSignal.timeout(webhookTimeoutMs),
		});
		await res.body?.cancel();
		status = res.status;
	} catch (e) {
		return {
			ok: false,
			detail: `${target.provider}: ${where} could not be reached: ${without(message(e), request.url)}`,
		};
	}
	if (status === 401 || status === 403)
		return {
			ok: false,
			detail: `${target.provider}: ${where} refused the credentials (${status}); the token may be wrong, or may lack the right to read the ${
				target.provider === 'cloudflare' ? 'zone' : target.provider === 'fastly' ? 'service' : 'address'
			}`,
		};
	// your own address may refuse a HEAD, which still shows that it answers; the CDNs' reads must succeed
	const fine = target.provider === 'url' ? status < 500 : status >= 200 && status < 300;
	return {
		ok: fine,
		detail: `${target.provider}: ${where} answered ${status}${fine ? '; nothing was purged' : ''}`,
	};
}

/** Runs every check, in the order of the list below. Never throws. */
export async function runDoctor(options: DoctorOptions): Promise<DoctorResult[]> {
	const { config, dbPath } = options;
	const env = options.env ?? process.env;
	const fetch = options.fetch ?? safeFetch;
	const groups = await Promise.all([
		guard('environment', () => environment({ config, env })),
		guard('database', () => database(dbPath)),
		guard('storage', () => storage({ config, dbPath })),
		guard('email', () => mail(config)),
		guard('ai', () => ai({ config, env })),
		webhooks({ config, dbPath, fetch }).catch((e) => [{ check: 'webhooks', ok: false, detail: message(e) }]),
		guard('cache purge', () => purge({ config, env, fetch })),
	]);
	return groups.flat().map((r) => ({ ...r, check: oneLine(r.check), detail: oneLine(r.detail) }));
}

/** One line for each result: `ok`, `FAIL` or `skip`, the check and what it found. */
export function formatDoctor(results: DoctorResult[]): string {
	const width = Math.max(...results.map((r) => r.check.length));
	return results
		.map(
			(r) =>
				`${(r.skipped ? 'skip' : !r.ok ? 'FAIL' : r.warn ? 'warn' : 'ok').padEnd(4)}  ${r.check.padEnd(width)}  ${r.detail}`,
		)
		.join('\n');
}
