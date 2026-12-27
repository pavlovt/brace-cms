// The environment variables a config declares: what is known, how values are checked, what the boot refuses.
import { describe, expect, it } from 'vitest';
import { defineConfig, type Config } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { assertEnv, checkEnv, configValues, declaredEnv, envProblems, envValueProblem } from './env.ts';

const base: Config = {
	collections: [{ slug: 'posts', access: { read: 'public' }, fields: [{ name: 'title', type: 'text' }] }],
};
const config = (extra: Partial<Config> = {}) => defineConfig({ ...base, ...extra });
const status = (cfg: Config, env: Record<string, string | undefined>, name: string) =>
	checkEnv(cfg, env).find((v) => v.name === name);

describe('declaredEnv', () => {
	it('treats a declared variable named like a secret as secret, unless it says otherwise', () => {
		const list = declaredEnv(
			config({
				env: { SHOP_API_KEY: {}, PUBLIC_URL: {}, SHOP_TOKEN: { secret: false }, DB_PASSWORD: { secret: true } },
				modules: [{ name: 'maps', env: { MAPS_SECRET: {} } }],
			}),
		);
		const secret = (name: string) => list.find((v) => v.name === name)?.secret;
		expect([secret('SHOP_API_KEY'), secret('PUBLIC_URL'), secret('SHOP_TOKEN'), secret('DB_PASSWORD')]).toEqual([
			true,
			false,
			false,
			true,
		]);
		expect(secret('MAPS_SECRET')).toBe(true);
	});

	it('lists the variables the server reads, all optional, when nothing is declared', () => {
		const list = declaredEnv(config());
		const names = list.map((v) => v.name);
		for (const name of [
			'CMS_DB',
			'PORT',
			'HOST',
			'CMS_API_URL',
			'ORIGIN',
			'BODY_SIZE_LIMIT',
			'ADDRESS_HEADER',
			'PROTOCOL_HEADER',
			'HOST_HEADER',
			'XFF_DEPTH',
			'NODE_ENV',
		])
			expect(names).toContain(name);
		expect(list.every((v) => v.source === 'core' && !v.required)).toBe(true);
		expect(list.find((v) => v.name === 'PORT')?.type).toBe('port');
		expect(list.find((v) => v.name === 'CMS_API_URL')?.type).toBe('url');
	});

	it('adds the purge providers token as a required secret, by its default or chosen name', () => {
		const cloudflare = declaredEnv(config({ cache: { purge: { provider: 'cloudflare', zoneId: 'z' } } }));
		expect(cloudflare.find((v) => v.name === 'CLOUDFLARE_API_TOKEN')).toMatchObject({
			required: true,
			secret: true,
			source: 'cache.purge',
		});
		const fastly = declaredEnv(
			config({ cache: { purge: { provider: 'fastly', serviceId: 's', tokenEnv: 'EDGE_TOKEN' } } }),
		);
		expect(fastly.map((v) => v.name)).toContain('EDGE_TOKEN');
		expect(fastly.map((v) => v.name)).not.toContain('FASTLY_API_TOKEN');
	});

	it('adds the key of the AI provider as an optional secret, by its default or chosen name, and none for a local model', () => {
		const anthropic = declaredEnv(config({ ai: { provider: 'anthropic', model: 'm' } }));
		expect(anthropic.find((v) => v.name === 'ANTHROPIC_API_KEY')).toMatchObject({
			required: false,
			secret: true,
			source: 'ai',
		});
		const named = declaredEnv(config({ ai: { provider: 'openai-compatible', model: 'm', apiKeyEnv: 'LLM_KEY' } }));
		expect(named.map((v) => v.name)).toContain('LLM_KEY');
		expect(named.map((v) => v.name)).not.toContain('OPENAI_API_KEY');
		const local = declaredEnv(
			config({ ai: { provider: 'openai-compatible', model: 'llama3.1', baseUrl: 'http://localhost:11434/v1' } }),
		);
		expect(local.some((v) => v.source === 'ai')).toBe(false);
		// a missing key never stops the CMS: the AI buttons answer ai_key instead
		expect(envProblems(config({ ai: { provider: 'anthropic', model: 'm' } }), {})).toEqual([]);
	});

	it('adds the {env:NAME} placeholders of a url purge as required secrets', () => {
		const list = declaredEnv(
			config({
				cache: {
					purge: {
						provider: 'url',
						url: 'http://localhost:9/purge',
						headers: { authorization: 'Bearer {env:VARNISH_TOKEN}', 'x-other': '{env:VARNISH_TOKEN}{env:SECOND}' },
					},
				},
			}),
		);
		expect(list.filter((v) => v.name === 'VARNISH_TOKEN')).toHaveLength(1);
		expect(list.find((v) => v.name === 'VARNISH_TOKEN')).toMatchObject({ required: true, secret: true });
		expect(list.find((v) => v.name === 'SECOND')?.required).toBe(true);
	});

	it('adds the config declarations and the modules, naming where each is declared', () => {
		const list = declaredEnv(
			config({
				env: { SHOP_URL: { type: 'url', required: true, description: 'The shop' } },
				modules: [{ name: 'maps', env: { MAPS_KEY: { required: true, secret: true } } }],
			}),
		);
		expect(list.find((v) => v.name === 'SHOP_URL')).toMatchObject({
			source: 'config.env',
			type: 'url',
			required: true,
			secret: false,
			description: 'The shop',
		});
		expect(list.find((v) => v.name === 'MAPS_KEY')).toMatchObject({ source: 'module "maps"', secret: true });
	});

	it('merges one variable declared in several places', () => {
		const list = declaredEnv(
			config({
				env: { PORT: { required: true }, SHARED: { type: 'number' } },
				modules: [
					{ name: 'a', env: { SHARED: { secret: true } } },
					{ name: 'b', env: { SHARED: { required: true } } },
				],
			}),
		);
		expect(list.filter((v) => v.name === 'PORT')).toHaveLength(1);
		expect(list.find((v) => v.name === 'PORT')).toMatchObject({
			required: true,
			type: 'port',
			source: 'core, config.env',
		});
		expect(list.find((v) => v.name === 'SHARED')).toMatchObject({
			type: 'number',
			required: true,
			secret: true,
			source: 'config.env, module "a", module "b"',
		});
	});
});

describe('envValueProblem', () => {
	const cases: [Parameters<typeof envValueProblem>[0], string[], string[]][] = [
		['string', ['', 'anything', ' '], []],
		['number', ['1', '-2.5', '1e3', ' 7 '], ['', ' ', 'abc', 'Infinity', 'NaN', '1,5']],
		['boolean', ['true', 'false', '1', '0', 'TRUE'], ['yes', '', '2', 'on']],
		['port', ['1', '4000', '65535'], ['0', '65536', '-1', '80.5', 'abc', '1e3', '']],
		[
			'url',
			['http://localhost:4000', 'https://a.example.com/x?y=1'],
			['example.com', 'ftp://a.example.com', 'javascript:alert(1)', ''],
		],
		[
			'email',
			['a@example.com', 'first.last+tag@sub.example.org'],
			['a', 'a@b', '@example.com', 'a b@example.com', 'a@@example.com'],
		],
		['json', ['{}', '[1,2]', '"x"', 'null', '3'], ['{', 'abc', '']],
	];
	for (const [type, good, bad] of cases) {
		it(`checks ${type}`, () => {
			for (const value of good)
				expect(envValueProblem(type, value), `${type} ${JSON.stringify(value)}`).toBeUndefined();
			for (const value of bad)
				expect(envValueProblem(type, value), `${type} ${JSON.stringify(value)}`).toEqual(expect.any(String));
		});
	}

	it('never repeats the value in the problem', () => {
		for (const [type] of cases) {
			if (type === 'string') continue;
			expect(envValueProblem(type, 'zqxj-secret-value')).not.toContain('zqxj');
		}
	});
});

describe('checkEnv', () => {
	const cfg = config({
		env: {
			API_PORT: { type: 'port', required: true },
			SITE_NAME: { description: 'Shown in emails' },
			SESSION_SECRET: { required: true, secret: true },
			ADMIN_EMAIL: { type: 'email' },
		},
	});

	it('reports a missing required variable, and fine for a missing optional one', () => {
		const result = checkEnv(cfg, {});
		expect(result.find((v) => v.name === 'API_PORT')).toMatchObject({ set: false, valid: false, required: true });
		expect(status(cfg, {}, 'API_PORT')?.problem).toMatch(/required/);
		expect(status(cfg, {}, 'SITE_NAME')).toMatchObject({ set: false, valid: true });
		expect(status(cfg, {}, 'SITE_NAME')?.problem).toBeUndefined();
		expect(status(cfg, {}, 'PORT')).toMatchObject({ set: false, valid: true, required: false });
	});

	it('counts an empty value as not set', () => {
		expect(status(cfg, { API_PORT: '', SESSION_SECRET: '' }, 'API_PORT')).toMatchObject({ set: false, valid: false });
		expect(status(cfg, { SESSION_SECRET: '' }, 'SESSION_SECRET')).toMatchObject({ set: false, valid: false });
	});

	it('checks the type of what is set, and an unset optional one is not checked', () => {
		const env = { API_PORT: '99999', SESSION_SECRET: 'x', ADMIN_EMAIL: 'nope', PORT: 'abc' };
		expect(status(cfg, env, 'API_PORT')).toMatchObject({ set: true, valid: false });
		expect(status(cfg, env, 'ADMIN_EMAIL')).toMatchObject({ set: true, valid: false });
		expect(status(cfg, env, 'PORT')).toMatchObject({ set: true, valid: false });
		expect(status(cfg, { ...env, API_PORT: '8080' }, 'API_PORT')).toMatchObject({ set: true, valid: true });
	});

	it('returns the value of a plain variable, and never of a secret', () => {
		const env = { API_PORT: '8080', SITE_NAME: 'My site', SESSION_SECRET: 'hunter2-hunter2' };
		expect(status(cfg, env, 'SITE_NAME')?.value).toBe('My site');
		expect(status(cfg, env, 'API_PORT')?.value).toBe('8080');
		const secret = status(cfg, env, 'SESSION_SECRET');
		expect(secret).toMatchObject({ set: true, valid: true, secret: true });
		expect(secret).not.toHaveProperty('value');
		expect(JSON.stringify(checkEnv(cfg, env))).not.toContain('hunter2');
		// no length either, anywhere in the result
		expect(JSON.stringify(secret)).not.toMatch(/15/);
		expect(Object.keys(secret ?? {}).sort()).toEqual(
			['name', 'required', 'secret', 'set', 'source', 'type', 'valid'].sort(),
		);
	});

	it('does not put an invalid secret in the problem', () => {
		const typed = config({ env: { TOKEN: { type: 'port', secret: true } } });
		const result = status(typed, { TOKEN: 'not-a-port-zzz' }, 'TOKEN');
		expect(result).toMatchObject({ set: true, valid: false });
		expect(JSON.stringify(result)).not.toContain('zzz');
		expect(result).not.toHaveProperty('value');
	});

	it('does not leak the secret of a purge token either', () => {
		const purge = config({ cache: { purge: { provider: 'cloudflare', zoneId: 'z' } } });
		const result = checkEnv(purge, { CLOUDFLARE_API_TOKEN: 'cf-token-abc' });
		expect(result.find((v) => v.name === 'CLOUDFLARE_API_TOKEN')).toMatchObject({ set: true, valid: true });
		expect(JSON.stringify(result)).not.toContain('cf-token-abc');
		expect(checkEnv(purge, {}).find((v) => v.name === 'CLOUDFLARE_API_TOKEN')).toMatchObject({
			set: false,
			valid: false,
		});
	});

	it('does not read names that objects have, from the env it is given', () => {
		const list = checkEnv(
			config({ env: { CONSTRUCTOR: {}, TO_STRING: {} } }),
			Object.create({ CONSTRUCTOR: 'inherited' }),
		);
		expect(list.find((v) => v.name === 'CONSTRUCTOR')?.set).toBe(false);
	});

	it('knows a module declaration', () => {
		const withModule = config({ modules: [{ name: 'maps', env: { MAPS_KEY: { required: true, secret: true } } }] });
		expect(status(withModule, {}, 'MAPS_KEY')).toMatchObject({ source: 'module "maps"', valid: false });
		expect(status(withModule, { MAPS_KEY: 'k' }, 'MAPS_KEY')).toMatchObject({ valid: true });
	});
});

describe('configValues', () => {
	it('is empty when the config needs nothing', () => {
		expect(configValues(config())).toEqual([]);
	});

	it('lists what storage, email, providers, translation, forms and the purge config need', () => {
		const cfg: Config = {
			...base,
			url: 'https://cms.example.com',
			media: { storage: { type: 's3', bucket: 'b', accessKeyId: 'id', secretAccessKey: '' } },
			email: { from: 'a@example.com', smtp: { host: 'smtp.example.com' } },
			translation: { deepl: { key: 'k' } },
			auth: {
				providers: {
					google: { type: 'google', clientId: 'c', clientSecret: '' },
					apple: { type: 'apple', clientId: 'c', teamId: 't', keyId: 'k', privateKey: 'p' },
				},
			},
			forms: [{ slug: 'contact', fields: [], captcha: { provider: 'turnstile', secret: '' } }],
			cache: { purge: { provider: 'cloudflare', zoneId: 'z' } },
		};
		const list = configValues(cfg);
		const by = (path: string) => list.find((v) => v.path === path);
		expect(by('media.storage.secretAccessKey')).toEqual({
			path: 'media.storage.secretAccessKey',
			secret: true,
			set: false,
		});
		expect(by('media.storage.accessKeyId')).toMatchObject({ secret: true, set: true });
		expect(by('media.storage.bucket')).toMatchObject({ secret: false, set: true });
		expect(by('email.smtp.host')).toMatchObject({ secret: false, set: true });
		expect(by('email.from')).toMatchObject({ set: true });
		expect(by('translation.deepl.key')).toMatchObject({ secret: true, set: true });
		expect(by('auth.providers.google.clientSecret')).toMatchObject({ secret: true, set: false });
		expect(by('auth.providers.apple.privateKey')).toMatchObject({ secret: true, set: true });
		expect(by('forms.contact.captcha.secret')).toMatchObject({ secret: true, set: false });
		expect(by('cache.purge.zoneId')).toMatchObject({ set: true });
		expect(list.map((v) => v.path)).not.toContain('auth.providers.google.clientSecret.value');
		expect(JSON.stringify(list)).not.toMatch(/"value"/);
	});
});

describe('the boot check', () => {
	const bad = config({
		env: {
			API_PORT: { type: 'port', required: true },
			SESSION_SECRET: { required: true, secret: true },
			ADMIN_EMAIL: { type: 'email' },
		},
		modules: [{ name: 'maps', env: { MAPS_KEY: { required: true } } }],
		cache: { purge: { provider: 'cloudflare', zoneId: 'z' } },
	});

	it('passes when everything required is there', () => {
		const env = {
			API_PORT: '8080',
			SESSION_SECRET: 's',
			MAPS_KEY: 'k',
			CLOUDFLARE_API_TOKEN: 't',
			ADMIN_EMAIL: 'a@b.co',
		};
		expect(envProblems(bad, env)).toEqual([]);
		expect(() => assertEnv(bad, env)).not.toThrow();
	});

	it('throws one error listing every problem, naming each variable and where it is declared', () => {
		let message = '';
		try {
			assertEnv(bad, { ADMIN_EMAIL: 'nope', PORT: '70000', NODE_ENV: 'production' });
		} catch (error) {
			message = (error as Error).message;
		}
		for (const name of ['API_PORT', 'SESSION_SECRET', 'MAPS_KEY', 'CLOUDFLARE_API_TOKEN', 'ADMIN_EMAIL', 'PORT'])
			expect(message, name).toContain(name);
		expect(message).toContain('config.env');
		expect(message).toContain('module "maps"');
		expect(message).toContain('cache.purge');
		expect(message).toContain('6 problems');
		// the values stay out
		expect(message).not.toContain('nope');
		expect(message).not.toContain('70000');
	});

	it('also stops for an empty required value in the config, such as a storage key read from a missing variable', () => {
		const cfg: Config = {
			...base,
			media: {
				storage: { type: 's3', bucket: 'b', accessKeyId: 'id', secretAccessKey: undefined as unknown as string },
			},
		};
		expect(() => assertEnv(cfg, {})).toThrow(/media\.storage\.secretAccessKey/);
	});

	it('stops createApp before it opens anything', async () => {
		const db = openDb(':memory:');
		await expect(() => createApp({ config: bad, db, env: {} })).rejects.toThrow(/API_PORT[\s\S]*MAPS_KEY/);
		const env = { API_PORT: '8080', SESSION_SECRET: 's', MAPS_KEY: 'k', CLOUDFLARE_API_TOKEN: 't' };
		const app = await createApp({ config: bad, db, env });
		app.close();
	});

	it('lets a config that declares nothing start whatever the environment', async () => {
		const db = openDb(':memory:');
		const app = await createApp({ config: base, db, env: { UNRELATED: 'x' } });
		app.close();
	});
});
