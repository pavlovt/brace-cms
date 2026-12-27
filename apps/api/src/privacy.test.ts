import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const config = defineConfig({
	email: { from: 'cms@example.test', smtp: { host: 'smtp.example.test', port: 587 } },
	visitors: {
		links: { verify: 'https://site.example.test/verify?t={token}', reset: 'https://site.example.test/reset?t={token}' },
	},
	forms: [
		{
			slug: 'contact',
			fields: [
				{ name: 'email', type: 'email', required: true },
				{ name: 'message', type: 'textarea' },
			],
			rateLimit: false,
		},
	],
	collections: [],
});

async function setup() {
	const db = openDb(':memory:');
	const sent: string[] = [];
	const app = await createApp({ config, db, sendEmail: async (_s, message) => void sent.push(message.text) });
	const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
		app.request(path, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...headers },
			body: JSON.stringify(body),
		});
	const { token: admin } = (await (
		await post('/api/auth/setup', { email: 'admin@example.test', password: 'password123' })
	).json()) as { token: string };
	const asAdmin = { authorization: `Bearer ${admin}` };
	const member = async (email: string, password = 'visitor-pass-1') => {
		await post('/api/visitors/signup', { email, password });
		await new Promise((resolve) => setImmediate(resolve));
		const token = decodeURIComponent(sent.at(-1)!.match(/t=([\w%-]+)/)![1]);
		await post('/api/visitors/verify/confirm', { token, password });
		const { token: session, visitor } = (await (await post('/api/visitors/login', { email, password })).json()) as {
			token: string;
			visitor: { id: string };
		};
		return { id: visitor.id, as: { authorization: `Bearer ${session}` }, password };
	};
	const count = (table: string) => (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
	return { app, db, post, asAdmin, member, count };
}

describe('personal data export and deletion', () => {
	it('exports the account, submissions sent signed in and ones with the email in them, and no hashes', async () => {
		const { app, post, member } = await setup();
		const vera = await member('vera@example.test');
		await post('/api/forms/contact', { email: 'other@example.test', message: 'signed in' }, vera.as);
		await post('/api/forms/contact', { email: 'Vera@Example.test', message: 'anonymous, with her email' });
		await post('/api/forms/contact', { email: 'someone@example.test', message: 'not hers' });
		const res = await app.request('/api/visitors/me/export', { headers: vera.as });
		expect(res.status).toBe(200);
		const text = await res.text();
		const data = JSON.parse(text);
		expect(data.account.email).toBe('vera@example.test');
		expect(data.submissions.map((s: { data: { message: string } }) => s.data.message).sort()).toEqual([
			'anonymous, with her email',
			'signed in',
		]);
		expect(text).not.toContain('scrypt$');
		expect(text).not.toContain('password_hash');
	});

	it('deletes the visitor, their sessions and submissions, and leaves other people alone', async () => {
		const { app, post, member, count, db } = await setup();
		const vera = await member('vera@example.test');
		const other = await member('other@example.test');
		await post('/api/forms/contact', { email: 'x@example.test', message: 'hers' }, vera.as);
		await post('/api/forms/contact', { email: 'someone@example.test', message: 'not hers' });
		const refused = await app.request('/api/visitors/me', {
			method: 'DELETE',
			headers: { ...vera.as, 'content-type': 'application/json' },
			body: JSON.stringify({ password: 'wrong-password' }),
		});
		expect(refused.status).toBe(401);
		const done = await app.request('/api/visitors/me', {
			method: 'DELETE',
			headers: { ...vera.as, 'content-type': 'application/json' },
			body: JSON.stringify({ password: vera.password }),
		});
		expect(done.status).toBe(204);
		expect((await app.request('/api/visitors/me', { headers: vera.as })).status).toBe(401);
		expect(count('visitors')).toBe(1);
		expect(count('visitor_sessions')).toBe(1);
		expect(
			(db.prepare('SELECT data FROM submissions').all() as { data: string }[]).map((r) => JSON.parse(r.data).message),
		).toEqual(['not hers']);
		expect((await app.request('/api/visitors/me', { headers: other.as })).status).toBe(200);
	});

	it('lets someone without a password delete only with a recent session', async () => {
		const { app, member, db } = await setup();
		const vera = await member('vera@example.test');
		db.prepare("UPDATE visitors SET password_hash = ''").run();
		// a session older than 10 minutes
		db.prepare('UPDATE visitor_sessions SET expires_at = ?').run(new Date(Date.now() + 29 * 86_400_000).toISOString());
		const old = await app.request('/api/visitors/me', { method: 'DELETE', headers: vera.as });
		expect([old.status, ((await old.json()) as { error: string }).error]).toEqual([403, 'sign_in_again']);
		db.prepare('UPDATE visitor_sessions SET expires_at = ?').run(
			new Date(Date.now() + 30 * 86_400_000 - 60_000).toISOString(),
		);
		expect((await app.request('/api/visitors/me', { method: 'DELETE', headers: vera.as })).status).toBe(204);
	});

	it("lets an admin export and delete, and a visitor can't touch another's", async () => {
		const { app, asAdmin, member, count } = await setup();
		const vera = await member('vera@example.test');
		const other = await member('other@example.test');
		expect((await app.request(`/api/visitors/${vera.id}/export`, { headers: other.as })).status).toBe(403);
		expect((await app.request(`/api/visitors/${vera.id}`, { method: 'DELETE', headers: other.as })).status).toBe(403);
		const exported = (await (await app.request(`/api/visitors/${vera.id}/export`, { headers: asAdmin })).json()) as {
			account: { email: string };
		};
		expect(exported.account.email).toBe('vera@example.test');
		expect((await app.request(`/api/visitors/${vera.id}`, { method: 'DELETE', headers: asAdmin })).status).toBe(204);
		expect(count('visitors')).toBe(1);
	});

	it('writes each request to the audit log, without the data', async () => {
		const { app, asAdmin, member, db } = await setup();
		const vera = await member('vera@example.test');
		await app.request('/api/visitors/me/export', { headers: vera.as });
		await app.request(`/api/visitors/${vera.id}`, { method: 'DELETE', headers: asAdmin });
		const rows = db
			.prepare("SELECT action, details FROM audit_log WHERE action LIKE 'privacy.%' ORDER BY id")
			.all() as { action: string; details: string | null }[];
		expect(rows.map((r) => r.action)).toEqual(['privacy.export', 'privacy.delete']);
		expect(JSON.stringify(rows)).not.toContain('vera@example.test');
	});
});
