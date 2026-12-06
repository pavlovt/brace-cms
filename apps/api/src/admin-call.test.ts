import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const config = defineConfig({ collections: [{ slug: 'posts', fields: [{ name: 'title', type: 'text' }] }] });

/** Makes a post as the admin's server would, and says which address the audit log has for it. */
async function auditedAddress(env?: { braceAdmin: boolean }) {
	const db = openDb(':memory:');
	const app = createApp({ config, db });
	const setup = await app.request('/api/auth/setup', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ email: 'a@example.test', password: 'correct horse' }),
	});
	const { token } = (await setup.json()) as { token: string };
	await app.fetch(
		new Request('http://127.0.0.1/api/posts', {
			method: 'POST',
			headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' },
			body: JSON.stringify({ title: 'Hi' }),
		}),
		env,
	);
	return (db.prepare("SELECT ip FROM audit_log WHERE collection = 'posts' ORDER BY id DESC LIMIT 1").get() as { ip: string | null }).ip;
}

describe('a call from the admin in the same process', () => {
	it('is audited with the browser address it forwards', async () => {
		expect(await auditedAddress({ braceAdmin: true })).toBe('203.0.113.9');
	});
	it('is not trusted without the flag, which an HTTP request cannot carry', async () => {
		expect(await auditedAddress()).toBeNull();
	});
});
