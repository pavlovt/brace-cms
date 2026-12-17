import { describe, expect, it } from 'vitest';
import { defineConfig, type Config, type EnvVar } from './index.ts';

const withEnv =
	(env: unknown, extra: Partial<Config> = {}) =>
	() =>
		defineConfig({ collections: [], env: env as Record<string, EnvVar>, ...extra });

describe('env in the config', () => {
	it('accepts variables of every type, and an empty list', () => {
		expect(withEnv({})).not.toThrow();
		expect(
			withEnv({
				SITE_NAME: {},
				WEB_PORT: { type: 'port', required: true, description: 'Where the site listens' },
				ADMIN_EMAIL: { type: 'email' },
				PUBLIC_URL: { type: 'url' },
				RATE: { type: 'number' },
				DEBUG: { type: 'boolean' },
				LIMITS: { type: 'json' },
				SESSION_SECRET: { type: 'string', secret: true, required: true },
				_PRIVATE: {},
			}),
		).not.toThrow();
	});

	it('refuses names that are not shouting snake case', () => {
		for (const name of ['lower', 'Mixed', '1ABC', 'A-B', 'A B', '', 'constructor', '__proto__', 'toString']) {
			expect(withEnv({ [name]: {} }), name).toThrow(/env\./);
		}
	});

	it('refuses an own __proto__ key, as JSON.parse makes', () => {
		expect(withEnv(JSON.parse('{"__proto__": {"type": "string"}}'))).toThrow(/__proto__/);
	});

	it('refuses things that are not a plain object of declarations', () => {
		for (const env of [[], 'A', 1, null, [{ A: {} }], new Map([['A', {}]])]) {
			expect(withEnv(env), String(env)).toThrow(/env must be an object/);
		}
		for (const decl of [null, 'string', 1, [], true]) {
			expect(withEnv({ A: decl }), String(decl)).toThrow(/env\.A must be an object/);
		}
	});

	it('refuses an unknown key, a bad type and badly typed options', () => {
		expect(withEnv({ A: { requierd: true } })).toThrow(/env\.A: unknown option "requierd"/);
		expect(withEnv({ A: { type: 'integer' } })).toThrow(/env\.A\.type must be one of/);
		expect(withEnv({ A: { type: 'constructor' } })).toThrow(/env\.A\.type must be one of/);
		expect(withEnv({ A: { required: 'yes' } })).toThrow(/env\.A\.required must be true or false/);
		expect(withEnv({ A: { secret: 1 } })).toThrow(/env\.A\.secret must be true or false/);
		expect(withEnv({ A: { description: 5 } })).toThrow(/env\.A\.description must be text/);
		expect(withEnv({ A: { description: 'x'.repeat(501) } })).toThrow(/env\.A\.description/);
	});

	it('limits how many variables a config declares', () => {
		const many = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`VAR_${i}`, {}]));
		expect(withEnv(many)).toThrow(/at most 200/);
	});

	it('lets modules declare variables, checked the same way', () => {
		const module = (env: unknown) => () =>
			defineConfig({ collections: [], modules: [{ name: 'maps', env: env as Record<string, EnvVar> }] });
		expect(module({ MAPS_KEY: { required: true, secret: true } })).not.toThrow();
		expect(module({ maps_key: {} })).toThrow(/module "maps": env\.maps_key/);
		expect(module({ constructor: {} })).toThrow(/module "maps": env\.constructor/);
		expect(module({ A: { type: 'nope' } })).toThrow(/module "maps": env\.A\.type/);
		expect(module([])).toThrow(/module "maps": env must be an object/);
	});

	it('lets two places declare a variable only with the same type', () => {
		const config = (a: EnvVar, b: EnvVar) => () =>
			defineConfig({
				collections: [],
				env: { SHARED: a },
				modules: [{ name: 'maps', env: { SHARED: b } }],
			});
		expect(config({ type: 'port' }, { type: 'port', required: true })).not.toThrow();
		expect(config({}, { type: 'port' })).not.toThrow();
		expect(config({ type: 'port' }, { type: 'url' })).toThrow(/SHARED.*port.*url|SHARED.*url.*port/);
	});
});
