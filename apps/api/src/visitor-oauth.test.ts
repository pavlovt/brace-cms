import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import type { Identity, OAuthClient } from './oauth.ts';

const base = {
	url: 'https://cms.example.test',
	email: { from: 'cms@example.test', smtp: { host: 'smtp.example.test', port: 587 } },
	auth: { providers: { google: { type: 'google' as const, clientId: 'g', clientSecret: 's' } } },
	collections: [],
};
const links = {
	verify: 'https://site.example.test/verify?t={token}',
	reset: 'https://site.example.test/reset?t={token}',
};

async function setup(visitors: { signup?: boolean } = {}) {
	const state = { who: { subject: 'g-1', email: 'v@example.test', emailVerified: true } as Identity };
	const client: OAuthClient = {
		async authorizationUrl(_p, flow) {
			return `https://idp.example.test/auth?state=${flow.state}&redirect_uri=${encodeURIComponent(flow.redirectUri)}`;
		},
		async complete(_p, flow) {
			if (flow.callbackUrl.searchParams.get('state') !== flow.state) throw new Error('bad state');
			return state.who;
		},
	};
	const db = openDb(':memory:');
	const config = defineConfig({ ...base, visitors: { ...visitors, links, providers: ['google'] } });
	const app = await createApp({ config, db, oauthClient: client, sendEmail: async () => {} });
	const post = (path: string, body: unknown) =>
		app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
	/** Starts a flow and has the provider send the browser back: the redirect the site gets. */
	const run = async (returnTo = 'https://site.example.test/signed-in') => {
		const started = (await (await post('/api/visitors/oauth/google/start', { return: returnTo })).json()) as {
			url: string;
			binding: string;
		};
		const state = new URL(started.url).searchParams.get('state')!;
		const back = await app.request(`/api/visitors/oauth/google/callback?code=c&state=${state}`);
		return { back, binding: started.binding, location: new URL(back.headers.get('location')!) };
	};
	return { app, db, post, run, state };
}

describe('visitors signing in through a provider', () => {
	it('sends the provider back to the API, and the visitor to the site with a one-time code, never a session', async () => {
		const { post, run } = await setup();
		const started = (await (
			await post('/api/visitors/oauth/google/start', { return: 'https://site.example.test/in' })
		).json()) as { url: string };
		expect(new URL(started.url).searchParams.get('redirect_uri')).toBe(
			'https://cms.example.test/api/visitors/oauth/google/callback',
		);
		const { back, location, binding } = await run();
		expect(back.status).toBe(303);
		expect(location.origin + location.pathname).toBe('https://site.example.test/signed-in');
		expect(location.searchParams.get('code')).toBeTruthy();
		expect(location.href).not.toContain('bv_');
		expect(binding).toBeTruthy();
	});

	it('trades the code for a session once, and only with the binding of the browser that began', async () => {
		const { app, post, run } = await setup();
		const first = await run();
		const code = first.location.searchParams.get('code');
		expect((await post('/api/visitors/oauth/exchange', { code, binding: 'someone-elses' })).status).toBe(404);
		// the wrong try used the code up
		expect((await post('/api/visitors/oauth/exchange', { code, binding: first.binding })).status).toBe(404);

		const second = await run();
		const code2 = second.location.searchParams.get('code');
		const res = await post('/api/visitors/oauth/exchange', { code: code2, binding: second.binding });
		expect(res.status).toBe(200);
		const { token, visitor } = (await res.json()) as { token: string; visitor: { email: string; verified: boolean } };
		expect([token.startsWith('bv_'), visitor.email, visitor.verified]).toEqual([true, 'v@example.test', true]);
		expect((await app.request('/api/visitors/me', { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
		expect((await post('/api/visitors/oauth/exchange', { code: code2, binding: second.binding })).status).toBe(404);
	});

	it('refuses to send anyone to a page that is not the site', async () => {
		const { post } = await setup();
		expect((await post('/api/visitors/oauth/google/start', { return: 'https://evil.example/steal' })).status).toBe(400);
		expect((await post('/api/visitors/oauth/google/start', { return: 'not a url' })).status).toBe(400);
		expect((await post('/api/visitors/oauth/github/start', { return: 'https://site.example.test/in' })).status).toBe(
			404,
		);
	});

	it('matches an existing visitor by a verified email, and by the provider id after that', async () => {
		const { post, run, state, db } = await setup();
		await post('/api/visitors/signup', { email: 'v@example.test', password: 'visitor-pass-1' });
		const first = await run();
		expect(first.location.searchParams.get('code')).toBeTruthy();
		expect(db.prepare('SELECT count(*) AS n FROM visitors').get()).toEqual({ n: 1 });
		// the email changed at the provider
		state.who = { subject: 'g-1', email: 'new@example.test', emailVerified: true };
		expect((await run()).location.searchParams.get('code')).toBeTruthy();
		expect(db.prepare('SELECT count(*) AS n FROM visitors').get()).toEqual({ n: 1 });
	});

	it('does not take an email the provider does not vouch for, and makes new visitors only when sign-up is open', async () => {
		const open = await setup();
		open.state.who = { subject: 'g-2', email: 'x@example.test', emailVerified: false };
		expect((await open.run()).location.searchParams.get('error')).toBe('no_account');
		open.state.who = { subject: 'g-2', email: 'x@example.test', emailVerified: true };
		expect((await open.run()).location.searchParams.get('code')).toBeTruthy();
		const row = open.db
			.prepare("SELECT password_hash, email_verified_at FROM visitors WHERE email = 'x@example.test'")
			.get() as { password_hash: string; email_verified_at: string | null };
		expect([row.password_hash, row.email_verified_at !== null]).toEqual(['', true]);

		const closed = await setup({ signup: false });
		expect((await closed.run()).location.searchParams.get('error')).toBe('no_account');
	});

	it('leaves a disabled visitor out', async () => {
		const { post, run, db } = await setup();
		await run();
		db.prepare('UPDATE visitors SET disabled_at = ?').run(new Date().toISOString());
		expect((await run()).location.searchParams.get('error')).toBe('no_account');
		expect(post).toBeTruthy();
	});

	it('uses a flow once, and checks the settings', async () => {
		const { app, post } = await setup();
		const started = (await (
			await post('/api/visitors/oauth/google/start', { return: 'https://site.example.test/in' })
		).json()) as { url: string };
		const state = new URL(started.url).searchParams.get('state');
		expect((await app.request(`/api/visitors/oauth/google/callback?state=${state}`)).status).toBe(303);
		expect((await app.request(`/api/visitors/oauth/google/callback?state=${state}`)).status).toBe(400);
		expect(() => defineConfig({ ...base, visitors: { links, providers: ['nope'] } })).toThrow('not in auth.providers');
	});
});
