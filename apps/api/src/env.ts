// The environment variables the server knows about: its own, the ones a config or a module declares, and the ones
// the cache purge config names. `checkEnv` says which are set and fit their type; the boot refuses to go on when a
// required one is missing or one is malformed. The value of a secret is never read into a result, nor is its length.
import {
	aiKeyEnv,
	looksSecret,
	shopSecretKeyEnv,
	shopWebhookSecretEnv,
	type Config,
	type EnvType,
} from '@brace-cms/schema';

export type Env = Record<string, string | undefined>;

export interface DeclaredEnv {
	name: string;
	/** Where it is declared: `core`, `cache.purge`, `ai`, `shop`, `config.env` or `module "<name>"`; several, joined with `, `. */
	source: string;
	type: EnvType;
	required: boolean;
	secret: boolean;
	description?: string;
}

export interface EnvStatus extends DeclaredEnv {
	/** Set to something. An empty value counts as not set. */
	set: boolean;
	/** False when it is required and not set, or is set and doesn't fit its type. */
	valid: boolean;
	problem?: string;
	/** The value: only of a variable that isn't secret, and is set. */
	value?: string;
}

/** A value the config must hold, such as a storage key. `set` is whether it is there; its value is never returned. */
export interface ConfigValue {
	path: string;
	secret: boolean;
	set: boolean;
}

/** What `brace-cms` itself reads, none of it required. Keep in step with the server, the CLI and the docs. */
const core: [name: string, type: EnvType, description: string][] = [
	['CMS_DB', 'string', 'The database file. Default: data/cms.db.'],
	['PORT', 'port', 'The port the server listens on. Default: 4000.'],
	['HOST', 'string', 'The address the server listens on.'],
	['CMS_API_URL', 'url', 'The address the admin calls the API at. Default: http://127.0.0.1:<port>.'],
	['ORIGIN', 'url', "The admin's public address, when a proxy changes the host."],
	['BODY_SIZE_LIMIT', 'string', 'The largest request body the admin accepts, in bytes, or with a K, M or G suffix.'],
	['ADDRESS_HEADER', 'string', "The header that holds the client's address, behind a proxy."],
	['PROTOCOL_HEADER', 'string', 'The header that holds the protocol, behind a proxy.'],
	['HOST_HEADER', 'string', 'The header that holds the host, behind a proxy.'],
	['XFF_DEPTH', 'number', 'How many proxies sit in front, for X-Forwarded-For.'],
	['NODE_ENV', 'string', 'production on a live server.'],
];

/** Every variable the server knows, once each, in the order core, cache purge, AI key, shop, config, modules. */
export function declaredEnv(config: Config): DeclaredEnv[] {
	const known = new Map<string, DeclaredEnv>();
	const add = (
		name: string,
		source: string,
		v: { type?: EnvType; required?: boolean; secret?: boolean; description?: string },
	) => {
		const old = known.get(name);
		if (!old) {
			known.set(name, {
				name,
				source,
				type: v.type ?? 'string',
				required: v.required === true,
				secret: v.secret === true,
				...(v.description ? { description: v.description } : {}),
			});
			return;
		}
		known.set(name, {
			...old,
			source: old.source.split(', ').includes(source) ? old.source : `${old.source}, ${source}`,
			type: v.type ?? old.type,
			required: old.required || v.required === true,
			secret: old.secret || v.secret === true,
			...(old.description || v.description ? { description: old.description ?? v.description } : {}),
		});
	};

	for (const [name, type, description] of core) add(name, 'core', { type, description });

	const purge = config.cache?.purge;
	if (purge) {
		const secret = { required: true, secret: true };
		if (purge.provider === 'cloudflare')
			add(purge.tokenEnv ?? 'CLOUDFLARE_API_TOKEN', 'cache.purge', {
				...secret,
				description: 'The Cloudflare API token that may purge the cache.',
			});
		else if (purge.provider === 'fastly')
			add(purge.tokenEnv ?? 'FASTLY_API_TOKEN', 'cache.purge', {
				...secret,
				description: 'The Fastly API token that may purge the cache.',
			});
		else if (purge.provider === 'url') {
			for (const value of Object.values(purge.headers ?? {}))
				for (const [, name] of String(value).matchAll(/\{env:([A-Z_][A-Z0-9_]*)\}/g))
					add(name, 'cache.purge', { ...secret, description: 'Sent in a header of the cache purge request.' });
		}
	}

	// the key of the AI provider: listed, but not required, so a missing key never stops the CMS (the AI buttons answer
	// `ai_key` instead, and `keySet` says so); none for a local model
	const aiKey = config.ai && aiKeyEnv(config.ai);
	if (aiKey)
		add(aiKey, 'ai', {
			required: false,
			secret: true,
			description: `The API key of the AI provider (${config.ai!.provider}).`,
		});

	// the Stripe keys of the shop: required, since an order can't be taken or believed without them
	if (config.shop) {
		add(shopSecretKeyEnv(config.shop), 'shop', {
			required: true,
			secret: true,
			description: 'The Stripe secret key (sk_...), used to open checkouts and make refunds.',
		});
		add(shopWebhookSecretEnv(config.shop), 'shop', {
			required: true,
			secret: true,
			description: "The signing secret (whsec_...) of Stripe's webhook, which makes orders.",
		});
	}

	// a variable whose name says it holds a secret is one unless its declaration says otherwise (`secret: false`), so
	// forgetting the flag doesn't show an API key to every admin
	const declared = (name: string, v: { secret?: boolean }) => ({ ...v, secret: v.secret ?? looksSecret(name) });
	for (const [name, v] of Object.entries(config.env ?? {})) add(name, 'config.env', declared(name, v));
	for (const module of config.modules ?? [])
		for (const [name, v] of Object.entries(module.env ?? {})) add(name, `module "${module.name}"`, declared(name, v));
	return [...known.values()];
}

const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** What is wrong with a value of this type, as a sentence that does not repeat the value; undefined when it fits. */
export function envValueProblem(type: EnvType, value: string): string | undefined {
	switch (type) {
		case 'string':
			return undefined;
		case 'number':
			return value.trim() !== '' && Number.isFinite(Number(value)) ? undefined : 'must be a number';
		case 'boolean':
			return /^(true|false|1|0)$/i.test(value) ? undefined : 'must be true, false, 1 or 0';
		case 'port':
			return /^\d{1,5}$/.test(value) && Number(value) >= 1 && Number(value) <= 65535
				? undefined
				: 'must be a port number, 1 to 65535';
		case 'url':
			try {
				const url = new URL(value);
				if (url.protocol === 'http:' || url.protocol === 'https:') return undefined;
			} catch {
				// reported below
			}
			return 'must be an http or https address, such as https://example.com';
		case 'email':
			return value.length <= 254 && email.test(value) ? undefined : 'must be an email address';
		case 'json':
			try {
				JSON.parse(value);
				return undefined;
			} catch {
				return 'must be JSON';
			}
		default:
			return undefined;
	}
}

/** The value of `name`, if the environment has it as its own and it isn't empty. */
const read = (env: Env, name: string): string | undefined => {
	const value = Object.hasOwn(env, name) ? env[name] : undefined;
	return typeof value === 'string' && value !== '' ? value : undefined;
};

/** Every known variable with whether it is set and fits. Pure: pass the environment in. */
export function checkEnv(config: Config, env: Env = process.env): EnvStatus[] {
	return declaredEnv(config).map((declared) => {
		const value = read(env, declared.name);
		const set = value !== undefined;
		const problem = !set
			? declared.required
				? 'is required, but not set'
				: undefined
			: envValueProblem(declared.type, value);
		return {
			...declared,
			set,
			valid: problem === undefined,
			...(problem ? { problem } : {}),
			...(set && !declared.secret ? { value } : {}),
		};
	});
}

/**
 * The values the config must hold to work, with whether each is there: storage keys, sign-in provider secrets, the
 * SMTP host, the translation key, a form's captcha secret and the purge target. The config reads most of them from
 * environment variables, and an unset one makes them undefined or empty.
 */
export function configValues(config: Config): ConfigValue[] {
	const values: ConfigValue[] = [];
	const need = (path: string, value: unknown, secret = false) =>
		values.push({ path, secret, set: typeof value === 'string' && value !== '' });

	const storage = config.media?.storage;
	if (storage) {
		need('media.storage.bucket', storage.bucket);
		need('media.storage.accessKeyId', storage.accessKeyId, true);
		need('media.storage.secretAccessKey', storage.secretAccessKey, true);
	}
	if (config.email) {
		need('email.from', config.email.from);
		need('email.smtp.host', config.email.smtp?.host);
	}
	if (config.translation?.deepl) need('translation.deepl.key', config.translation.deepl.key, true);
	if (config.translation?.claude) need('translation.claude.key', config.translation.claude.key, true);
	if (config.translation?.openai) need('translation.openai.model', config.translation.openai.model);
	for (const [name, p] of Object.entries(config.auth?.providers ?? {})) {
		const keys: Record<string, string[]> = {
			google: ['clientId', 'clientSecret'],
			github: ['clientId', 'clientSecret'],
			microsoft: ['clientId', 'clientSecret', 'tenant'],
			apple: ['clientId', 'teamId', 'keyId', 'privateKey'],
			oidc: ['issuer', 'clientId', 'clientSecret'],
		};
		for (const key of (Object.hasOwn(keys, p.type) ? keys[p.type] : []) as string[])
			need(
				`auth.providers.${name}.${key}`,
				(p as Record<string, unknown>)[key],
				key === 'clientSecret' || key === 'privateKey',
			);
	}
	for (const form of config.forms ?? [])
		if (form.captcha) need(`forms.${form.slug}.captcha.secret`, form.captcha.secret, true);
	const purge = config.cache?.purge;
	if (purge?.provider === 'cloudflare') need('cache.purge.zoneId', purge.zoneId);
	else if (purge?.provider === 'fastly') need('cache.purge.serviceId', purge.serviceId);
	else if (purge?.provider === 'url') need('cache.purge.url', purge.url);
	return values;
}

/** One line for each thing the boot refuses, naming the variable or path and where it is declared. */
export function envProblems(config: Config, env: Env = process.env): string[] {
	const problems: string[] = [];
	for (const v of checkEnv(config, env)) {
		if (v.problem) problems.push(`${v.name} (${v.source}) ${v.problem}${v.description ? `: ${v.description}` : ''}`);
	}
	for (const v of configValues(config)) {
		if (!v.set)
			problems.push(
				`${v.path} (cms.config.ts) is empty; if it is read from an environment variable, that variable is not set`,
			);
	}
	return problems;
}

/** Throws one error that lists every problem, so an operator fixes them in one go. */
export function assertEnv(config: Config, env: Env = process.env): void {
	const problems = envProblems(config, env);
	if (!problems.length) return;
	throw new Error(
		`The environment is not right for this config; ${problems.length} problem${problems.length === 1 ? '' : 's'}:\n` +
			problems.map((p) => `  - ${p}`).join('\n') +
			'\nSet the variables in the environment (or the .env file your host loads), or change what `env` declares in cms.config.ts.',
	);
}
