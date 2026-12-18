// Feature flags: switches and small settings that are read at run time, kept in the config (the default) and
// in a system collection (what editors change in the admin). Checked here, and the collection is built here.
import type { Collection, Config, Field } from './index.ts';

export const flagTypes = ['boolean', 'string', 'number', 'json'] as const;
export type FlagType = (typeof flagTypes)[number];

type FlagBase = {
	/** What the code asks for: letters, digits and `_`, starting with a letter. Not a name objects already have. */
	key: string;
	/** What the flag is for, shown in the admin. */
	description?: string;
	/** Anyone may read it from `GET /api/flags`, no token needed. Default: only users and API keys that may read it. */
	public?: boolean;
	/** The admin asks to confirm before it is changed. */
	production?: boolean;
};

/**
 * A flag and its default, used until someone sets it in the admin. A `boolean` flag's `value` is whether it is on;
 * for the others the default is the value, and the admin turns it on or off.
 */
export type Flag = FlagBase &
	(
		| { type: 'boolean'; value: boolean }
		| { type: 'string'; value: string }
		| { type: 'number'; value: number }
		| { type: 'json'; value: unknown }
	);

/** The slug of the collection that holds the flags that were set in the admin. */
export const flagsSlug = 'feature-flags';
/** The most flags a config may list. */
export const maxFlags = 500;
export const maxFlagKeyLength = 100;
export const maxFlagDescription = 500;
export const flagKeyPattern = /^[a-zA-Z][a-zA-Z0-9_]*$/;

/** Whether `value` can be the value of a flag of this type: JSON all the way down for `json`. */
export function flagValueFits(type: string, value: unknown): boolean {
	switch (type) {
		case 'boolean':
			return typeof value === 'boolean';
		case 'string':
			return typeof value === 'string';
		case 'number':
			return typeof value === 'number' && Number.isFinite(value);
		case 'json':
			try {
				// undefined, functions and symbols stringify to nothing; cycles and bigints throw
				return JSON.stringify(value) !== undefined;
			} catch {
				return false;
			}
		default:
			return false;
	}
}

/**
 * The flags that brace-cms itself applies, so the admin can change them without a deploy. Each is a `string` flag;
 * an entry that is published and switched on replaces the config's value.
 * - `emailFrom`: the "from" address of the mail it sends (`email.from`), a bare address such as `cms@example.com`.
 * - `siteUrl`: the address of this server in the links of its sign-in mails (`url`), `https://cms.example.com`.
 * Where a mail comes from and where its links lead are what a phishing mail needs, so only an admin user may write
 * them (see `flagsCollection`); the sign-in providers' callback addresses stay in the config.
 */
export const settingKeys = ['emailFrom', 'siteUrl'] as const;
export type SettingKey = (typeof settingKeys)[number];
export const isSettingKey = (key: unknown): key is SettingKey => (settingKeys as readonly unknown[]).includes(key);

const addressPattern = /^[^\s<>@",;:()\[\]\\]+@[^\s<>@",;:()\[\]\\]+\.[^\s<>@",;:()\[\]\\]+$/;

/**
 * What is wrong with a value for one of the settings above, or undefined when it is fine. An empty string is
 * fine: it means the setting isn't set, and the config decides.
 */
export function settingProblem(key: SettingKey, value: unknown): string | undefined {
	if (typeof value !== 'string') return 'a string';
	if (value === '') return;
	if (key === 'emailFrom') {
		if (value.length > 200 || !addressPattern.test(value)) return 'an email address such as cms@example.com';
		return;
	}
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return 'a web address such as https://cms.example.com';
	}
	if (
		value.length > 200 ||
		!['http:', 'https:'].includes(url.protocol) ||
		url.username ||
		url.password ||
		url.search ||
		url.hash
	)
		return 'a web address such as https://cms.example.com, without a user name, query or fragment';
}

const keyProblem = (key: unknown): string | undefined => {
	if (typeof key !== 'string' || key.length > maxFlagKeyLength || !flagKeyPattern.test(key))
		return `the key must be 1 to ${maxFlagKeyLength} letters, digits and _, starting with a letter (${flagKeyPattern})`;
	// the API sends flags as one object, which `constructor` and the like would confuse
	if (key in Object.prototype) return 'the key is taken by JavaScript objects; choose another';
};

const wanted: Record<string, string> = {
	boolean: 'a boolean (true or false)',
	string: 'a string',
	number: 'a number',
	json: 'JSON',
};

/** Checks `config.flags` and how the config uses the flags' slug. Throws on the first problem. */
export function checkFlags(config: Config) {
	const flags: unknown = config.flags;
	if (flags !== undefined) {
		if (!Array.isArray(flags)) throw new Error('flags must be a list');
		if (flags.length > maxFlags) throw new Error(`flags: at most ${maxFlags} flags, not ${flags.length}`);
		const keys = new Set<string>();
		for (const [i, flag] of flags.entries()) {
			if (typeof flag !== 'object' || flag === null || Array.isArray(flag))
				throw new Error('flags: each flag must be an object');
			const key = (flag as Record<string, unknown>).key;
			const where = typeof key === 'string' ? `flag "${key}"` : `flag ${i + 1}`;
			const problem = keyProblem(key);
			if (problem) throw new Error(`${where}: ${problem}`);
			if (keys.has(key as string)) throw new Error(`${where} is defined twice`);
			keys.add(key as string);
			const { type, value, description, public: isPublic, production } = flag as Record<string, unknown>;
			if (typeof type !== 'string' || !(flagTypes as readonly string[]).includes(type))
				throw new Error(`${where}: type must be ${flagTypes.slice(0, -1).join(', ')} or ${flagTypes.at(-1)}`);
			if (!flagValueFits(type, value)) throw new Error(`${where}: the value must be ${wanted[type]}`);
			if (isSettingKey(key)) {
				const asked = type === 'string' ? settingProblem(key, value) : 'a string';
				if (asked) throw new Error(`${where}: brace-cms applies this setting, so the value must be ${asked}`);
			}
			if (description !== undefined && (typeof description !== 'string' || description.length > maxFlagDescription))
				throw new Error(`${where}: description must be text of at most ${maxFlagDescription} characters`);
			if (isPublic !== undefined && typeof isPublic !== 'boolean')
				throw new Error(`${where}: public must be true or false`);
			if (production !== undefined && typeof production !== 'boolean')
				throw new Error(`${where}: production must be true or false`);
		}
	}
	for (const collection of config.collections) {
		const where = `collection "${collection.slug}"`;
		const system: unknown = collection.system;
		if (system !== undefined && system !== 'flags') throw new Error(`${where}: system must be "flags"`);
		if (system === 'flags') {
			// added by withSystemCollections, never written by hand
			if (flags === undefined || collection.slug !== flagsSlug)
				throw new Error(
					`${where}: system collections are added by brace-cms; set \`flags\` in the config to have this one`,
				);
		} else if (flags !== undefined && (collection.slug === flagsSlug || collection.slug === 'flags')) {
			throw new Error(
				`${where}: the slug is used by feature flags; rename the collection, or remove \`flags\` from the config`,
			);
		}
	}
}

/**
 * The collection that holds the flags set in the admin. One entry per flag; an entry with the same key as one in
 * `config.flags` takes the place of its default. Only a published entry counts. `enabled` is the on/off switch,
 * `value` the value of a string, number or JSON flag, and `overrides` change both for a site or a locale.
 * With `sites` the collection is shared: there is one set of flags, and an override names the site.
 */
export function flagsCollection(config: Config): Collection {
	const choose = (name: string, label: string, values: string[] | undefined): Field =>
		values?.length
			? { name, label, type: 'select', options: values.map((value) => ({ value })) }
			: { name, label, type: 'text', maxLength: 100 };
	const typeOf = (doc: Record<string, unknown>) => (typeof doc.type === 'string' ? doc.type : undefined);
	return {
		slug: flagsSlug,
		system: 'flags',
		labels: { singular: 'Feature flag', plural: 'Feature flags' },
		useAsTitle: 'key',
		...(config.sites?.length ? { shared: true } : {}),
		// a role, or a key, that may change flags may not change what brace-cms applies itself: only an admin user
		access: {
			create: ({ user, data }) => user?.role === 'admin' || !isSettingKey(data.key),
			update: ({ user, doc, data }) => user?.role === 'admin' || !(isSettingKey(doc.key) || isSettingKey(data.key)),
			delete: ({ user, doc }) => user?.role === 'admin' || !isSettingKey(doc.key),
			publish: ({ user, doc }) => user?.role === 'admin' || !isSettingKey(doc.key),
		},
		fields: [
			{
				name: 'key',
				type: 'text',
				required: true,
				unique: true,
				maxLength: maxFlagKeyLength,
				validate: (value) => (value === undefined || value === null ? undefined : keyProblem(value)),
			},
			{ name: 'description', type: 'text', maxLength: maxFlagDescription },
			{
				name: 'type',
				type: 'select',
				required: true,
				options: flagTypes.map((value) => ({ value })),
				validate: (value, doc) =>
					isSettingKey(doc.key) && value !== undefined && value !== 'string'
						? `${doc.key} is applied by brace-cms and must be a string`
						: undefined,
			},
			{
				name: 'value',
				type: 'json',
				// a boolean flag is on or off; `enabled` says which
				condition: { field: 'type', in: flagTypes.filter((t) => t !== 'boolean') },
				validate: (value, doc) => {
					const type = typeOf(doc);
					if (value === undefined || value === null || !type) return;
					if (!flagValueFits(type, value)) return `Must be ${wanted[type]}`;
					if (isSettingKey(doc.key) && type === 'string') {
						const asked = settingProblem(doc.key, value);
						if (asked) return `Must be ${asked}`;
					}
				},
			},
			{ name: 'enabled', type: 'boolean' },
			{ name: 'public', type: 'boolean' },
			{ name: 'production', type: 'boolean' },
			{
				name: 'overrides',
				type: 'array',
				fields: [
					choose(
						'site',
						'Site',
						config.sites?.map((s) => s.name),
					),
					choose('locale', 'Locale', config.localization?.locales),
					{ name: 'enabled', type: 'boolean' },
					{ name: 'value', type: 'json' },
				],
				validate: (rows, doc) => {
					if (isSettingKey(doc.key) && Array.isArray(rows) && rows.length)
						return `${doc.key} is applied by brace-cms for the whole server: it has no overrides`;
					const type = typeOf(doc);
					if (!Array.isArray(rows) || !type || type === 'boolean') return;
					for (const [i, row] of rows.entries()) {
						const value = (row as Record<string, unknown> | null)?.value;
						if (value !== undefined && value !== null && !flagValueFits(type, value))
							return `Row ${i + 1}: the value must be ${wanted[type]}`;
					}
				},
			},
		],
	};
}

/**
 * The config with the collections that brace-cms keeps for itself added: today the flags collection, and only
 * when `flags` is in the config. Gives the same object when there is nothing to add, or it is added already.
 */
export function withSystemCollections(config: Config): Config {
	if (config.flags === undefined || config.collections.some((c) => c.system === 'flags')) return config;
	return { ...config, collections: [...config.collections, flagsCollection(config)] };
}

const secretKey = /secret|token|passw(or)?d|pwd|api[_-]?key|private[_-]?key|access[_-]?key|credential|bearer/i;
const secretValues = [
	/^(sk|rk)_(live|test)_[A-Za-z0-9]{16,}/, // Stripe
	/^sk-[A-Za-z0-9_-]{20,}/, // OpenAI, Anthropic
	/^(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,})/, // GitHub
	/^xox[abprs]-[A-Za-z0-9-]{10,}/, // Slack
	/^AKIA[0-9A-Z]{16}$/, // AWS
	/^AIza[0-9A-Za-z_-]{35}$/, // Google
	/^eyJ[\w-]+\.[\w-]+\.[\w-]*$/, // a JWT
	/-----BEGIN [A-Z ]*PRIVATE KEY-----/,
	/^Bearer\s+\S{10,}/i,
	/^Basic\s+[A-Za-z0-9+/]{12,}=*$/i,
];

/** A string that looks random: long, no spaces, a mix of upper and lower case and digits. */
const looksRandom = (text: string) =>
	text.length >= 32 && /^[A-Za-z0-9+/_=-]+$/.test(text) && /[a-z]/.test(text) && /[A-Z]/.test(text) && /\d/.test(text);

/**
 * Whether a flag looks like it holds a secret: a key that names one (`apiKey`, `stripe_secret`, a token), or a
 * value that has the shape of one (a known provider's key, a JWT, a private key, a long random string), also
 * inside a JSON value. Flags are readable by anyone with the right to read them, and by everyone when `public`,
 * so the admin warns. A guess, not a check. A switch or a number is judged by its value alone, which can't be a secret.
 */
export function looksSecret(key: string, value?: unknown): boolean {
	const walk = (name: string, v: unknown, depth: number): boolean => {
		if (typeof v === 'boolean' || typeof v === 'number') return false;
		if (secretKey.test(name) && v !== undefined && v !== null && v !== '') return true;
		if (typeof v === 'string') return secretValues.some((p) => p.test(v)) || looksRandom(v);
		if (depth >= 6 || typeof v !== 'object' || v === null) return false;
		return Object.entries(v).some(([k, inner]) => walk(k, inner, depth + 1));
	};
	// without a value, the key alone says
	return value === undefined ? secretKey.test(key) : walk(key, value, 0);
}
