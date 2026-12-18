import { describe, expect, it } from 'vitest';
import { aiKeyEnv, defineConfig, type AiConfig, type Config, type Field } from './index.ts';

const withAi =
	(ai: unknown, extra: Partial<Config> = {}) =>
	() =>
		defineConfig({ collections: [], ai: ai as AiConfig, ...extra });

describe('ai in the config', () => {
	it('accepts both providers, a local model and every option', () => {
		expect(withAi({ provider: 'openai-compatible', model: 'gpt-4o-mini' })).not.toThrow();
		expect(withAi({ provider: 'anthropic', model: 'claude-haiku-4-5' })).not.toThrow();
		expect(
			withAi(
				{
					provider: 'openai-compatible',
					model: 'llama3.1',
					baseUrl: 'http://localhost:11434/v1',
					apiKeyEnv: 'OLLAMA_KEY',
					roles: ['admin', 'writer'],
					limits: { perMinute: 1000, perDay: 10000 },
					timeout: 120_000,
				},
				{ roles: { writer: { collections: {} } } },
			),
		).not.toThrow();
		expect(
			withAi({ provider: 'anthropic', model: 'm', limits: { perMinute: 1, perDay: 1 }, timeout: 1000 }),
		).not.toThrow();
	});

	it('refuses an unknown provider, a missing model and unknown options', () => {
		expect(withAi({ provider: 'gemini', model: 'm' })).toThrow(/ai\.provider/);
		expect(withAi({ provider: 'anthropic' })).toThrow(/ai\.model/);
		expect(withAi({ provider: 'anthropic', model: '' })).toThrow(/ai\.model/);
		expect(withAi({ provider: 'anthropic', model: 'm', apiKey: 'sk-123' })).toThrow(/ai: unknown option "apiKey"/);
		expect(withAi('anthropic')).toThrow(/ai must be an object/);
	});

	it('takes only an http or https baseUrl, without a password, query or fragment', () => {
		for (const baseUrl of [
			'ftp://example.com',
			'file:///etc/passwd',
			'not a url',
			'https://user:pass@example.com/v1',
			'https://example.com/v1?key=1',
			'https://example.com/v1#x',
		])
			expect(withAi({ provider: 'openai-compatible', model: 'm', baseUrl }), baseUrl).toThrow(/ai\.baseUrl/);
	});

	it('sends a key over http only to this machine or a private network', () => {
		const key = { provider: 'openai-compatible', model: 'm', apiKeyEnv: 'LLM_KEY' } as const;
		for (const baseUrl of [
			'http://api.openai.com/v1',
			'http://203.0.113.5/v1',
			'http://172.32.0.1/v1',
			'http://192.169.0.1/v1',
			'http://11.0.0.1/v1',
			'http://example.com:8080/v1',
			'http://localhost.example.com/v1',
			'http://[2001:db8::1]/v1',
		])
			expect(withAi({ ...key, baseUrl }), baseUrl).toThrow(/ai\.baseUrl.*https/);
		for (const baseUrl of [
			'https://api.openai.com/v1',
			'http://localhost:11434/v1',
			'http://127.0.0.1:8080/v1',
			'http://127.1.2.3/v1',
			'http://[::1]:8080/v1',
			'http://10.1.2.3/v1',
			'http://172.16.0.1/v1',
			'http://172.31.255.255/v1',
			'http://192.168.1.10/v1',
			'http://ollama.local/v1',
			'http://llm.internal:8000/v1',
			'http://ollama:11434/v1',
		])
			expect(withAi({ ...key, baseUrl }), baseUrl).not.toThrow();
		// no key, nothing to leak
		expect(withAi({ provider: 'openai-compatible', model: 'm', baseUrl: 'http://example.com/v1' })).not.toThrow();
	});

	it('names the key by an environment variable, never holds it', () => {
		expect(withAi({ provider: 'anthropic', model: 'm', apiKeyEnv: 'sk-ant-123' })).toThrow(/ai\.apiKeyEnv/);
		expect(withAi({ provider: 'anthropic', model: 'm', apiKeyEnv: '__proto__' })).toThrow(/ai\.apiKeyEnv/);
	});

	it('takes roles that exist', () => {
		expect(withAi({ provider: 'anthropic', model: 'm', roles: ['nobody'] })).toThrow(/ai\.roles: "nobody"/);
		expect(withAi({ provider: 'anthropic', model: 'm', roles: [] })).toThrow(/ai\.roles/);
		expect(withAi({ provider: 'anthropic', model: 'm', roles: 'admin' })).toThrow(/ai\.roles/);
	});

	it('keeps limits and the timeout within bounds', () => {
		for (const limits of [
			{ perMinute: 0 },
			{ perMinute: 1001 },
			{ perMinute: 1.5 },
			{ perDay: 0 },
			{ perDay: 10_001 },
			{ perDay: '5' },
			{ perHour: 5 },
		])
			expect(withAi({ provider: 'anthropic', model: 'm', limits }), JSON.stringify(limits)).toThrow(/ai\.limits/);
		for (const timeout of [0, 999, 120_001, 1.5, '5000'])
			expect(withAi({ provider: 'anthropic', model: 'm', timeout }), String(timeout)).toThrow(/ai\.timeout/);
	});

	it('names the variable of the key: apiKeyEnv, the default of the provider, or none for a local model', () => {
		expect(aiKeyEnv({ provider: 'openai-compatible', model: 'm' })).toBe('OPENAI_API_KEY');
		expect(aiKeyEnv({ provider: 'anthropic', model: 'm' })).toBe('ANTHROPIC_API_KEY');
		expect(aiKeyEnv({ provider: 'anthropic', model: 'm', apiKeyEnv: 'MY_KEY' })).toBe('MY_KEY');
		expect(
			aiKeyEnv({ provider: 'openai-compatible', model: 'm', baseUrl: 'http://localhost:11434/v1' }),
		).toBeUndefined();
		expect(
			aiKeyEnv({
				provider: 'openai-compatible',
				model: 'm',
				baseUrl: 'https://openrouter.ai/api/v1',
				apiKeyEnv: 'OR_KEY',
			}),
		).toBe('OR_KEY');
	});
});

describe('the ai flag of a field', () => {
	const withField = (field: Field) => () =>
		defineConfig({ collections: [{ slug: 'posts', fields: [{ name: 'title', type: 'text' }, field] }] });

	it('is true or false, at any depth', () => {
		expect(withField({ name: 'notes', type: 'textarea', ai: false })).not.toThrow();
		expect(
			withField({ name: 'meta', type: 'group', fields: [{ name: 'internal', type: 'text', ai: false }] }),
		).not.toThrow();
		expect(withField({ name: 'notes', type: 'textarea', ai: 'no' as never })).toThrow(/ai must be true or false/);
		expect(
			withField({ name: 'meta', type: 'group', fields: [{ name: 'internal', type: 'text', ai: 0 as never }] }),
		).toThrow(/ai must be true or false/);
	});
});
