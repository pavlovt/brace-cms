import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

afterEach(() => vi.restoreAllMocks());

describe('a slow request', () => {
	it('names its slowest statement', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const config = defineConfig({ collections: [{ slug: 'posts', fields: [{ name: 'title', type: 'text' }] }] });
		const app = await createApp({ config, db: openDb(':memory:') });
		const setup = await app.request('/api/auth/setup', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ email: 'admin@example.com', password: 'correct horse' }),
		});
		const { token } = (await setup.json()) as { token: string };
		warn.mockClear();
		let now = 0;
		vi.spyOn(performance, 'now').mockImplementation(() => (now += 150));
		await app.request('/api/posts?draft=1', { headers: { authorization: `Bearer ${token}` } });
		expect(warn).toHaveBeenCalledWith(
			expect.stringMatching(/GET \/api\/posts took \d+ ms; slowest statement \d+ ms: (SELECT|WITH)/),
		);
	});
});
