import { describe, expect, it } from 'vitest';
import type { CachePurge } from '@brace-cms/schema';
import { purgeCheckRequest } from './cache.ts';

const token = 'tok-secret-1234';

describe('purgeCheckRequest', () => {
	it('reads the Cloudflare zone with the token, and purges nothing', () => {
		const purge: CachePurge = { provider: 'cloudflare', zoneId: 'zone123' };
		expect(purgeCheckRequest(purge, { CLOUDFLARE_API_TOKEN: token })).toEqual({
			url: 'https://api.cloudflare.com/client/v4/zones/zone123',
			method: 'GET',
			headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
		});
		expect(purgeCheckRequest({ ...purge, tokenEnv: 'CF' }, { CF: 'other' }).headers.authorization).toBe('Bearer other');
	});

	it('reads the Fastly service with the key', () => {
		const request = purgeCheckRequest({ provider: 'fastly', serviceId: 'svc/1' }, { FASTLY_API_TOKEN: token });
		expect(request).toEqual({
			url: 'https://api.fastly.com/service/svc%2F1',
			method: 'GET',
			headers: { 'fastly-key': token, accept: 'application/json' },
		});
	});

	it('sends a HEAD to your own address, with the configured headers and no tags', () => {
		const purge: CachePurge = {
			provider: 'url',
			url: 'https://purge.example.com/hook',
			method: 'PURGE',
			headers: { 'x-auth': 'Bearer {env:PURGE_KEY}', 'x-tags': '{tags}' },
			body: '{"tags":{tagsJson}}',
		};
		const request = purgeCheckRequest(purge, { PURGE_KEY: token });
		expect(request).toMatchObject({
			url: 'https://purge.example.com/hook',
			method: 'HEAD',
			headers: { 'x-auth': `Bearer ${token}`, 'x-tags': '' },
		});
		expect('body' in request).toBe(false);
	});

	it('names a missing variable, and never its value', () => {
		expect(() => purgeCheckRequest({ provider: 'cloudflare', zoneId: 'z' }, {})).toThrow(
			'The environment variable CLOUDFLARE_API_TOKEN is not set',
		);
		expect(() => purgeCheckRequest({ provider: 'fastly', serviceId: 's', tokenEnv: 'F' }, { F: 'a\nb' })).toThrow(
			/variable F has a character/,
		);
	});
});
