import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const config = defineConfig({ collections: [{ slug: 'posts', fields: [{ name: 'title', type: 'text' }] }] });

/** Makes a post as the admin's server would, and says which address the audit log has for it. */
async function auditedAddress(env?: Record<string, unknown>, forwardedFor = '203.0.113.9') {
	const db = openDb(':memory:');
	const app = await createApp({ config, db });
	const setup = await app.request('/api/auth/setup', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ email: 'a@example.test', password: 'correct horse' }),
	});
	const { token } = (await setup.json()) as { token: string };
	await app.fetch(
		new Request('http://127.0.0.1/api/posts', {
			method: 'POST',
			headers: {
				authorization: `Bearer ${token}`,
				'content-type': 'application/json',
				...(forwardedFor ? { 'x-forwarded-for': forwardedFor } : {}),
			},
			body: JSON.stringify({ title: 'Hi' }),
		}),
		env,
	);
	return (
		db.prepare("SELECT ip FROM audit_log WHERE collection = 'posts' ORDER BY id DESC LIMIT 1").get() as {
			ip: string | null;
		}
	).ip;
}

describe('a call from the admin in the same process', () => {
	it('is audited with the browser address it forwards', async () => {
		expect(await auditedAddress({ braceAdmin: true })).toBe('203.0.113.9');
		expect(await auditedAddress({ braceAdmin: true }, ' , ')).toBeNull();
	});
	it('is not trusted without the flag, even from loopback, which an HTTP request cannot carry', async () => {
		expect(await auditedAddress()).toBeNull();
		expect(
			await auditedAddress({
				incoming: { socket: { remoteAddress: '127.0.0.1', remotePort: 1, remoteFamily: 'IPv4' } },
			}),
		).toBe('127.0.0.1');
	});
});
