// The links of `admin.links`: each user is told only of those their role sees, and nobody else of any.
import { afterEach, describe, expect, it } from 'vitest';
import { type Config, defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const collections: Config['collections'] = [{ slug: 'posts', fields: [{ name: 'title', type: 'text' }] }];
const config = defineConfig({
	collections,
	roles: { packer: { collections: { posts: ['read'] } } },
	admin: {
		links: [
			{ label: { en: 'Help', bg: 'Помощ' }, url: 'https://help.example.com', newTab: true },
			{ label: 'Packing', url: '/shop/packing', roles: ['packer'] },
			{ label: 'Reports', url: '/shop/reports', roles: ['admin', 'editor'] },
		],
	},
});

const apps: Awaited<ReturnType<typeof createApp>>[] = [];
afterEach(() => {
	for (const app of apps.splice(0)) app.close();
});

async function start(cfg: Config = config) {
	const app = await createApp({ config: cfg, db: openDb(':memory:') });
	apps.push(app);
	const send = async (method: string, path: string, body?: unknown, token = '') => {
		const res = await app.request(path, {
			method,
			headers: {
				...(body === undefined ? {} : { 'content-type': 'application/json' }),
				...(token ? { authorization: `Bearer ${token}` } : {}),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		return { status: res.status, body: (await res.json()) as any };
	};
	const setup = async () =>
		(await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body
			.token as string;
	const join = async (admin: string, email: string, role: string) => {
		const invite = await send('POST', '/api/users/invites', { email, role }, admin);
		return (await send('POST', `/api/auth/invite/${invite.body.token}`, { password: 'long enough' })).body
			.token as string;
	};
	return { send, setup, join };
}

const help = { label: { en: 'Help', bg: 'Помощ' }, url: 'https://help.example.com', newTab: true };
const packing = { label: 'Packing', url: '/shop/packing' };
const reports = { label: 'Reports', url: '/shop/reports' };

describe('the links of the admin', () => {
	it('tells each user the links of their role, without who else sees them', async () => {
		const { send, setup, join } = await start();
		const admin = await setup();
		const tokens = {
			admin,
			editor: await join(admin, 'eve@example.com', 'editor'),
			author: await join(admin, 'ann@example.com', 'author'),
			packer: await join(admin, 'pat@example.com', 'packer'),
		};
		const linksOf = async (token: string) => (await send('GET', '/api/auth/me', undefined, token)).body.links;
		expect(await linksOf(tokens.admin)).toEqual([help, reports]);
		expect(await linksOf(tokens.editor)).toEqual([help, reports]);
		expect(await linksOf(tokens.author)).toEqual([help]);
		expect(await linksOf(tokens.packer)).toEqual([help, packing]);
	});

	it('tells nobody who is not signed in', async () => {
		const { send, setup } = await start();
		await setup();
		expect((await send('GET', '/api/auth/me')).status).toBe(401);
		const status = await send('GET', '/api/auth/status');
		expect(JSON.stringify(status.body)).not.toContain('example.com');
	});

	it('gives an empty list without links', async () => {
		const { send, setup } = await start(defineConfig({ collections }));
		const me = await send('GET', '/api/auth/me', undefined, await setup());
		expect(me.body.links).toEqual([]);
	});
});
