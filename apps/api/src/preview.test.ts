import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { createPreview, previewHours, previewPrefix } from './preview.ts';

describe('preview tokens (unit)', () => {
	const target = { collection: 'posts', id: 'post-1', site: 'main' };

	it('issues and verifies scoped tokens with { collection, id, site, exp }', () => {
		const db = openDb(':memory:');
		const preview = createPreview(db);
		const now = 1_700_000_000_000;
		const { token, expiresAt } = preview.issue(target, now);
		const expectedExp = now + previewHours * 3600_000;

		expect(token.startsWith(previewPrefix)).toBe(true);
		expect(expiresAt).toBe(new Date(expectedExp).toISOString());

		const claims = preview.verify(token, now + 1000);
		expect(claims).toEqual({
			collection: 'posts',
			id: 'post-1',
			site: 'main',
			exp: expectedExp,
		});

		// site may be null (single-site configs)
		const noSite = preview.issue({ collection: 'settings', id: 'settings', site: null }, now);
		expect(preview.verify(noSite.token, now)).toEqual({
			collection: 'settings',
			id: 'settings',
			site: null,
			exp: expectedExp,
		});
	});

	it('rejects tampered payloads, tampered signatures, and malformed tokens', () => {
		const db = openDb(':memory:');
		const preview = createPreview(db);
		const now = 1_700_000_000_000;
		const { token } = preview.issue(target, now);
		const [payload, sig] = token.slice(previewPrefix.length).split('.');

		const forgedPayload = Buffer.from(
			JSON.stringify({ collection: 'settings', id: 'settings', site: 'main', exp: now + 9_999_999 }),
		).toString('base64url');
		const wrongSig = `${sig.slice(0, -1)}${sig.endsWith('a') ? 'b' : 'a'}`;

		for (const bad of [
			`${previewPrefix}${forgedPayload}.${sig}`,
			`${previewPrefix}${payload}.${wrongSig}`,
			`${previewPrefix}${payload}.short`,
			`${previewPrefix}${payload}.${sig}.extra`,
			`${previewPrefix}.${sig}`,
			`${previewPrefix}${payload}.`,
			`${previewPrefix}${payload}`,
			`bk_${payload}.${sig}`,
			'',
		]) {
			expect(preview.verify(bad, now), bad).toBeNull();
		}
	});

	it('rejects expired tokens at and after exp', () => {
		const db = openDb(':memory:');
		const preview = createPreview(db);
		const now = 1_700_000_000_000;
		const { token } = preview.issue(target, now);
		const exp = now + previewHours * 3600_000;

		expect(preview.verify(token, exp - 1)).not.toBeNull();
		expect(preview.verify(token, exp)).toBeNull();
		expect(preview.verify(token, exp + 1000)).toBeNull();
	});

	it('rejects legacy bp_<expiry>.<sig> tokens even when signed with the database secret', () => {
		const db = openDb(':memory:');
		const preview = createPreview(db);
		const secret = (db.prepare("SELECT value FROM settings WHERE key = 'preview_secret'").get() as { value: string })
			.value;
		const futureExp = String(Date.now() + 3600_000);
		const legacySig = createHmac('sha256', secret).update(futureExp).digest('base64url');
		const legacyToken = `${previewPrefix}${futureExp}.${legacySig}`;

		expect(preview.verify(legacyToken)).toBeNull();
	});

	it('rejects tokens with invalid claim shapes even when validly signed', () => {
		const db = openDb(':memory:');
		const preview = createPreview(db);
		const secret = (db.prepare("SELECT value FROM settings WHERE key = 'preview_secret'").get() as { value: string })
			.value;
		const sign = (data: unknown) => {
			const payload = Buffer.from(JSON.stringify(data)).toString('base64url');
			const sig = createHmac('sha256', secret).update(payload).digest('base64url');
			return `${previewPrefix}${payload}.${sig}`;
		};
		const exp = Date.now() + 3600_000;
		for (const badClaims of [
			null,
			[],
			12345,
			{ collection: '', id: '1', site: null, exp },
			{ collection: 'posts', id: '', site: null, exp },
			{ collection: 'posts', id: 123, site: null, exp },
			{ collection: 'posts', id: '1', site: 123, exp },
			{ collection: 'posts', id: '1', site: '', exp },
			{ collection: 'posts', id: '1', exp },
			{ collection: 'posts', id: '1', site: null, exp: String(exp) },
		]) {
			expect(preview.verify(sign(badClaims))).toBeNull();
		}
	});

	it('rotates the secret immediately in memory and in settings', () => {
		const db = openDb(':memory:');
		const preview = createPreview(db);
		const before = (db.prepare("SELECT value FROM settings WHERE key = 'preview_secret'").get() as { value: string })
			.value;
		const { token: oldToken } = preview.issue(target);
		expect(preview.verify(oldToken)).not.toBeNull();

		preview.rotate();

		const after = (db.prepare("SELECT value FROM settings WHERE key = 'preview_secret'").get() as { value: string })
			.value;
		expect(after).not.toBe(before);
		expect(preview.verify(oldToken)).toBeNull();

		const { token: newToken } = preview.issue(target);
		expect(preview.verify(newToken)).not.toBeNull();

		// A newly initialized instance against the same DB uses the rotated secret
		const reloaded = createPreview(db);
		expect(reloaded.verify(oldToken)).toBeNull();
		expect(reloaded.verify(newToken)).not.toBeNull();
	});
});

describe('scoped preview tokens (API)', () => {
	const password = 'correct horse battery';
	const adminCreds = { email: 'admin@example.test', password };

	async function setup(cfg = baseConfig()) {
		const db = openDb(':memory:');
		const app = await createApp({ config: cfg, db });
		const send = (method: string, path: string, body?: unknown, token?: string) =>
			app.request(path, {
				method,
				headers: {
					...(body === undefined ? {} : { 'content-type': 'application/json' }),
					...(token ? { authorization: `Bearer ${token}` } : {}),
				},
				body: body === undefined ? undefined : JSON.stringify(body),
			});
		const initAdmin = async () => {
			const res = await send('POST', '/api/auth/setup', adminCreds);
			return ((await res.json()) as { token: string }).token;
		};
		const joinAs = async (adminToken: string, email: string, role: string) => {
			const inv = await (await send('POST', '/api/users/invites', { email, role }, adminToken)).json();
			const res = await send('POST', `/api/auth/invite/${inv.token}`, { password }, undefined);
			return ((await res.json()) as { token: string }).token;
		};
		return { db, app, send, initAdmin, joinAs };
	}

	function baseConfig() {
		return defineConfig({
			roles: {
				viewer: { label: 'Viewer', collections: { posts: ['read'], settings: ['read'], notes: ['read'] } },
			},
			collections: [
				{
					slug: 'settings',
					single: true,
					access: { read: ({ user }) => user?.role === 'admin' },
					preview: () => 'https://site.test/settings',
					fields: [{ name: 'siteName', type: 'text', required: true }],
				},
				{
					slug: 'orgs',
					access: { read: 'public' },
					fields: [{ name: 'name', type: 'text', required: true }],
				},
				{
					slug: 'authors',
					access: { read: 'public' },
					fields: [
						{ name: 'name', type: 'text', required: true },
						{ name: 'secretEmail', type: 'email', access: { read: ({ user }) => !!user } },
						{ name: 'org', type: 'relation', to: 'orgs' },
					],
				},
				{
					slug: 'notes',
					preview: (doc) => `https://site.test/notes/${doc.id}`,
					fields: [{ name: 'text', type: 'text', required: true }],
				},
				{
					slug: 'gated',
					access: { read: ({ user }) => !!user },
					fields: [{ name: 'secret', type: 'text', required: true }],
				},
				{
					slug: 'posts',
					useAsTitle: 'title',
					access: {
						read: 'public',
						update: ({ user, doc }) => user?.role !== 'editor' || doc.locked !== true,
					},
					preview: (doc) => `https://site.test/posts/${doc.slug}`,
					fields: [
						{ name: 'title', type: 'text', required: true },
						{ name: 'slug', type: 'slug' },
						{ name: 'locked', type: 'boolean' },
						{ name: 'author', type: 'relation', to: 'authors' },
						{ name: 'note', type: 'relation', to: 'notes' },
						{ name: 'gated', type: 'relation', to: 'gated' },
						{ name: 'related', type: 'relation', to: 'posts' },
						{ name: 'internal', type: 'text', access: { read: ({ user }) => !!user } },
					],
				},
			],
		});
	}

	it('grants draft access only to the exact matching entry (normal & singleton) and refuses others', async () => {
		const { send, initAdmin } = await setup();
		const admin = await initAdmin();

		const p1 = await (
			await send('POST', '/api/posts?publish=1', { title: 'Post 1', internal: 'hidden' }, admin)
		).json();
		await send('PATCH', `/api/posts/${p1.id}`, { title: 'Post 1 Draft' }, admin);
		const p2 = await (await send('POST', '/api/posts?publish=1', { title: 'Post 2 Published' }, admin)).json();
		await send('PATCH', `/api/posts/${p2.id}`, { title: 'Post 2 Draft' }, admin);
		const p3 = await (await send('POST', '/api/posts', { title: 'Post 3 Draft Only' }, admin)).json();
		const note = await (await send('POST', '/api/notes', { text: 'Private note draft' }, admin)).json();
		await send('PATCH', '/api/settings', { siteName: 'Draft Site' }, admin);

		const { token } = await (await send('POST', `/api/posts/${p1.id}/preview`, undefined, admin)).json();

		// Matching draft succeeds (and still obeys field access rules)
		const own = await send('GET', `/api/posts/${p1.id}?draft=1`, undefined, token);
		expect(own.status).toBe(200);
		const ownBody = await own.json();
		expect(ownBody.title).toBe('Post 1 Draft');
		expect(ownBody).not.toHaveProperty('internal');

		// Another entry in the same (even public!) collection cannot be read as draft
		expect((await send('GET', `/api/posts/${p2.id}?draft=1`, undefined, token)).status).toBe(403);
		expect((await send('GET', `/api/posts/${p3.id}?draft=1`, undefined, token)).status).toBe(403);
		expect((await send('GET', `/api/posts/${p2.id}/events?draft=1`, undefined, token)).status).toBe(403);

		// List endpoint must never return drafts
		expect((await send('GET', '/api/posts?draft=1', undefined, token)).status).toBe(403);
		expect((await send('GET', '/api/posts/events?draft=1', undefined, token)).status).toBe(403);

		// Published list on public collection returns ONLY published entries (never drafts)
		const pubList = await send('GET', '/api/posts', undefined, token);
		expect(pubList.status).toBe(200);
		const pubDocs = (await pubList.json()).docs as { id: string; title: string }[];
		expect(pubDocs.map((d) => [d.id, d.title])).toEqual([
			[p2.id, 'Post 2 Published'],
			[p1.id, 'Post 1'],
		]);

		// Other collections (both private and singleton) are refused
		expect((await send('GET', `/api/notes/${note.id}?draft=1`, undefined, token)).status).toBe(403);
		expect((await send('GET', `/api/notes/${note.id}`, undefined, token)).status).toBe(403);
		expect((await send('GET', '/api/notes?draft=1', undefined, token)).status).toBe(403);
		expect((await send('GET', '/api/settings?draft=1', undefined, token)).status).toBe(403);
		expect((await send('GET', '/api/settings', undefined, token)).status).toBe(403);

		// Access introspection is refused for preview tokens
		expect((await send('GET', '/api/posts/access', undefined, token)).status).toBe(403);
		expect((await send('GET', `/api/posts/${p1.id}/access`, undefined, token)).status).toBe(403);

		// Private non-singleton collection draft token works ONLY for that exact entry
		const note2 = await (await send('POST', '/api/notes', { text: 'Other private note' }, admin)).json();
		const { token: noteToken } = await (await send('POST', `/api/notes/${note.id}/preview`, undefined, admin)).json();
		expect((await send('GET', `/api/notes/${note.id}?draft=1`, undefined, noteToken)).status).toBe(200);
		expect((await send('GET', `/api/notes/${note2.id}?draft=1`, undefined, noteToken)).status).toBe(403);
		expect((await send('GET', `/api/notes/${note2.id}`, undefined, noteToken)).status).toBe(403);
		expect((await send('GET', '/api/notes?draft=1', undefined, noteToken)).status).toBe(403);
		expect((await send('GET', '/api/notes', undefined, noteToken)).status).toBe(403);
		expect((await send('GET', '/api/notes/events?draft=1', undefined, noteToken)).status).toBe(403);
		expect((await send('GET', `/api/notes/${note2.id}/events?draft=1`, undefined, noteToken)).status).toBe(403);

		// Metadata endpoints do not expose private collections to the post preview token
		const listed = (await (await send('GET', '/api/collections', undefined, token)).json()) as { slug: string }[];
		expect(listed.map((c) => c.slug).sort()).toEqual(['authors', 'orgs', 'posts']);

		// Singleton preview token works ONLY for that singleton
		const { token: settingsToken } = await (await send('POST', '/api/settings/preview', undefined, admin)).json();
		const sRes = await send('GET', '/api/settings?draft=1', undefined, settingsToken);
		expect(sRes.status).toBe(200);
		expect(await sRes.json()).toMatchObject({ siteName: 'Draft Site' });
		expect((await send('GET', `/api/posts/${p1.id}?draft=1`, undefined, settingsToken)).status).toBe(403);
		expect((await send('GET', `/api/notes/${note.id}?draft=1`, undefined, settingsToken)).status).toBe(403);
	});

	it('enforces site scope across per-site, singleton, and shared collections', async () => {
		const multiConfig = defineConfig({
			sites: [
				{ name: 'main', domains: ['main.example.test'] },
				{ name: 'shop', domains: ['shop.example.test'] },
			],
			collections: [
				{
					slug: 'settings',
					single: true,
					preview: (_doc, { site }) => `https://${site}.example.test/settings`,
					fields: [{ name: 'tagline', type: 'text', required: true }],
				},
				{
					slug: 'shared-pages',
					shared: true,
					preview: (doc, { site }) => `https://${site}.example.test/shared/${doc.id}`,
					fields: [{ name: 'title', type: 'text', required: true }],
				},
				{
					slug: 'posts',
					useAsTitle: 'title',
					access: { read: 'public' },
					preview: (doc, { site }) => `https://${site}.example.test/posts/${doc.slug}`,
					fields: [
						{ name: 'title', type: 'text', required: true },
						{ name: 'slug', type: 'slug' },
					],
				},
			],
		});
		const { app, send, initAdmin } = await setup(multiConfig);
		const admin = await initAdmin();

		const shopPost = await (await send('POST', '/api/posts?site=shop', { title: 'Shop Draft' }, admin)).json();
		const mainPost = await (await send('POST', '/api/posts?site=main', { title: 'Main Draft' }, admin)).json();
		await send('PATCH', '/api/settings?site=shop', { tagline: 'Shop Tag' }, admin);
		await send('PATCH', '/api/settings?site=main', { tagline: 'Main Tag' }, admin);
		const shared = await (await send('POST', '/api/shared-pages?site=shop', { title: 'Shared Draft' }, admin)).json();

		const { token: shopToken } = await (
			await send('POST', `/api/posts/${shopPost.id}/preview?site=shop`, undefined, admin)
		).json();
		expect((await send('GET', `/api/posts/${shopPost.id}?draft=1&site=shop`, undefined, shopToken)).status).toBe(200);
		// Refused on another site (?site=main or default site without ?site=)
		expect((await send('GET', `/api/posts/${shopPost.id}?draft=1&site=main`, undefined, shopToken)).status).toBe(403);
		expect((await send('GET', `/api/posts/${shopPost.id}?draft=1`, undefined, shopToken)).status).toBe(403);
		expect((await send('GET', `/api/posts/${mainPost.id}?draft=1&site=main`, undefined, shopToken)).status).toBe(403);
		expect((await send('GET', `/api/posts/${mainPost.id}?draft=1&site=shop`, undefined, shopToken)).status).toBe(403);

		// Host header matching site works, wrong Host is refused
		const hostOk = await app.request(`/api/posts/${shopPost.id}?draft=1`, {
			headers: { host: 'shop.example.test', authorization: `Bearer ${shopToken}` },
		});
		expect(hostOk.status).toBe(200);
		const hostWrong = await app.request(`/api/posts/${shopPost.id}?draft=1`, {
			headers: { host: 'main.example.test', authorization: `Bearer ${shopToken}` },
		});
		expect(hostWrong.status).toBe(403);

		// Per-site singleton
		const { token: shopSettingsToken } = await (
			await send('POST', '/api/settings/preview?site=shop', undefined, admin)
		).json();
		expect((await send('GET', '/api/settings?draft=1&site=shop', undefined, shopSettingsToken)).status).toBe(200);
		expect((await send('GET', '/api/settings?draft=1&site=main', undefined, shopSettingsToken)).status).toBe(403);

		// Shared collection issued for shop still refuses main
		const { token: sharedToken } = await (
			await send('POST', `/api/shared-pages/${shared.id}/preview?site=shop`, undefined, admin)
		).json();
		expect((await send('GET', `/api/shared-pages/${shared.id}?draft=1&site=shop`, undefined, sharedToken)).status).toBe(
			200,
		);
		expect((await send('GET', `/api/shared-pages/${shared.id}?draft=1&site=main`, undefined, sharedToken)).status).toBe(
			403,
		);
	});

	it('populate returns only published data for relations and respects normal published visibility', async () => {
		const { send, initAdmin } = await setup();
		const admin = await initAdmin();

		const pubOrg = await (await send('POST', '/api/orgs?publish=1', { name: 'Published Org' }, admin)).json();
		await send('PATCH', `/api/orgs/${pubOrg.id}`, { name: 'Draft Org' }, admin);
		const draftOrg = await (await send('POST', '/api/orgs', { name: 'Unpublished Org' }, admin)).json();

		// Author published pointing to pubOrg, then edited in draft to change name and point to draftOrg
		const author = await (
			await send(
				'POST',
				'/api/authors?publish=1',
				{ name: 'Published Author', secretEmail: 'a@example.test', org: pubOrg.id },
				admin,
			)
		).json();
		await send('PATCH', `/api/authors/${author.id}`, { name: 'Draft Author', org: draftOrg.id }, admin);

		const draftAuthor = await (await send('POST', '/api/authors', { name: 'Never Published Author' }, admin)).json();
		const privNote = await (await send('POST', '/api/notes?publish=1', { text: 'Private Note' }, admin)).json();
		const gated = await (await send('POST', '/api/gated?publish=1', { secret: 'Top Secret' }, admin)).json();
		const relatedPost = await (
			await send('POST', '/api/posts?publish=1', { title: 'Related Published' }, admin)
		).json();
		await send('PATCH', `/api/posts/${relatedPost.id}`, { title: 'Related Draft' }, admin);

		// Post draft points to published author (edited in draft), private note, gated entry, and published related post (edited in draft)
		const post = await (
			await send(
				'POST',
				'/api/posts',
				{
					title: 'Preview Post Draft',
					author: author.id,
					note: privNote.id,
					gated: gated.id,
					related: relatedPost.id,
				},
				admin,
			)
		).json();

		const { token } = await (await send('POST', `/api/posts/${post.id}/preview`, undefined, admin)).json();
		const res = await send('GET', `/api/posts/${post.id}?draft=1&depth=2`, undefined, token);
		expect(res.status).toBe(200);
		const body = await res.json();

		expect(body.title).toBe('Preview Post Draft');
		// Public author relation populated with PUBLISHED data only (and field access applied)
		expect(body.author).toMatchObject({ id: author.id, name: 'Published Author' });
		expect(body.author).not.toHaveProperty('secretEmail');
		// Depth-2 org follows author's PUBLISHED org (pubOrg), with PUBLISHED org name (not Draft Org)
		expect(body.author.org).toMatchObject({ id: pubOrg.id, name: 'Published Org' });
		// Self-relation in same public collection returns PUBLISHED copy, never draft
		expect(body.related).toMatchObject({ id: relatedPost.id, title: 'Related Published' });
		// Private and access-ruled collections are NOT populated (kept as raw IDs)
		expect(body.note).toBe(privNote.id);
		expect(body.gated).toBe(gated.id);

		// Unpublished public relation evaluates to null (never exposes draft)
		await send('PATCH', `/api/posts/${post.id}`, { author: draftAuthor.id }, admin);
		const res2 = await send('GET', `/api/posts/${post.id}?draft=1&depth=1`, undefined, token);
		expect((await res2.json()).author).toBeNull();
	});

	it('previewLink checks entry-level read and update permissions, API key scope, and sites', async () => {
		const { send, initAdmin, joinAs } = await setup();
		const admin = await initAdmin();
		const editor = await joinAs(admin, 'ed@example.test', 'editor');
		const authorA = await joinAs(admin, 'a@example.test', 'author');
		const authorB = await joinAs(admin, 'b@example.test', 'author');
		const viewer = await joinAs(admin, 'v@example.test', 'viewer');

		const postA = await (await send('POST', '/api/posts', { title: 'By A' }, authorA)).json();
		const lockedPost = await (await send('POST', '/api/posts', { title: 'Locked', locked: true }, admin)).json();
		const note = await (await send('POST', '/api/notes', { text: 'Note' }, admin)).json();
		await send('PATCH', '/api/settings', { siteName: 'Site' }, admin);

		// Unauthenticated / preview token refused
		expect((await send('POST', `/api/posts/${postA.id}/preview`)).status).toBe(401);
		const { token: pToken } = await (await send('POST', `/api/posts/${postA.id}/preview`, undefined, admin)).json();
		expect((await send('POST', `/api/posts/${postA.id}/preview`, undefined, pToken)).status).toBe(403);

		// Read-only viewer role cannot mint preview links
		expect((await send('POST', `/api/posts/${postA.id}/preview`, undefined, viewer)).status).toBe(403);
		expect((await send('POST', `/api/notes/${note.id}/preview`, undefined, viewer)).status).toBe(403);
		expect((await send('POST', '/api/settings/preview', undefined, viewer)).status).toBe(403);

		// Author can mint preview for own entry, not another author's entry
		expect((await send('POST', `/api/posts/${postA.id}/preview`, undefined, authorA)).status).toBe(200);
		expect((await send('POST', `/api/posts/${postA.id}/preview`, undefined, authorB)).status).toBe(403);

		// Collection access.update rule enforced on entry (editor blocked when locked === true)
		expect((await send('POST', `/api/posts/${lockedPost.id}/preview`, undefined, editor)).status).toBe(403);
		expect((await send('POST', `/api/posts/${postA.id}/preview`, undefined, editor)).status).toBe(200);

		// Collection access.read rule enforced (editor cannot read settings)
		expect((await send('POST', '/api/settings/preview', undefined, editor)).status).toBe(403);
		expect((await send('POST', '/api/settings/preview', undefined, admin)).status).toBe(200);

		// API key permissions: read key & wrongly-scoped write key refused; rightly-scoped write key allowed
		const readKey = (await (await send('POST', '/api/keys', { name: 'r', access: 'read' }, admin)).json()).key;
		const notesKey = (
			await (await send('POST', '/api/keys', { name: 'wn', access: 'write', collections: ['notes'] }, admin)).json()
		).key;
		const postsKey = (
			await (await send('POST', '/api/keys', { name: 'wp', access: 'write', collections: ['posts'] }, admin)).json()
		).key;

		expect((await send('POST', `/api/posts/${postA.id}/preview`, undefined, readKey)).status).toBe(403);
		expect((await send('POST', `/api/posts/${postA.id}/preview`, undefined, notesKey)).status).toBe(403);
		expect((await send('POST', `/api/posts/${postA.id}/preview`, undefined, postsKey)).status).toBe(200);

		// Site-restricted role cannot mint preview links for disallowed sites
		const siteCfg = defineConfig({
			sites: [{ name: 'main' }, { name: 'shop' }],
			roles: {
				'shop-only': {
					label: 'Shop',
					sites: ['shop'],
					collections: { posts: ['read', 'update'], settings: ['read', 'update'] },
				},
			},
			collections: [
				{
					slug: 'settings',
					single: true,
					preview: (_d, { site }) => `https://${site}.test/settings`,
					fields: [{ name: 'title', type: 'text' }],
				},
				{
					slug: 'posts',
					preview: (d, { site }) => `https://${site}.test/${d.id}`,
					fields: [{ name: 'title', type: 'text' }],
				},
			],
		});
		const multi = await setup(siteCfg);
		const mAdmin = await multi.initAdmin();
		const shopUser = await multi.joinAs(mAdmin, 'shop@example.test', 'shop-only');
		const mPost = await (await multi.send('POST', '/api/posts?site=main', { title: 'M' }, mAdmin)).json();
		const sPost = await (await multi.send('POST', '/api/posts?site=shop', { title: 'S' }, mAdmin)).json();
		await multi.send('PATCH', '/api/settings?site=main', { title: 'MS' }, mAdmin);
		await multi.send('PATCH', '/api/settings?site=shop', { title: 'SS' }, mAdmin);

		expect((await multi.send('POST', `/api/posts/${mPost.id}/preview?site=main`, undefined, shopUser)).status).toBe(
			403,
		);
		expect((await multi.send('POST', `/api/posts/${mPost.id}/preview?site=shop`, undefined, shopUser)).status).toBe(
			404,
		);
		expect((await multi.send('POST', `/api/posts/${sPost.id}/preview?site=shop`, undefined, shopUser)).status).toBe(
			200,
		);
		expect((await multi.send('POST', '/api/settings/preview?site=main', undefined, shopUser)).status).toBe(403);
		expect((await multi.send('POST', '/api/settings/preview?site=shop', undefined, shopUser)).status).toBe(200);
	});

	it('rotates preview secret via admin-only endpoint, invalidates old tokens, and writes an audit note', async () => {
		const { send, initAdmin, joinAs } = await setup();
		const admin = await initAdmin();
		const editor = await joinAs(admin, 'ed@example.test', 'editor');
		const writeKey = (await (await send('POST', '/api/keys', { name: 'w', access: 'write' }, admin)).json()).key;

		const post = await (await send('POST', '/api/posts', { title: 'Draft' }, admin)).json();
		await send('PATCH', '/api/settings', { siteName: 'Draft Site' }, admin);
		const { token: postToken } = await (await send('POST', `/api/posts/${post.id}/preview`, undefined, admin)).json();
		const { token: settingsToken } = await (await send('POST', '/api/settings/preview', undefined, admin)).json();

		// Non-admins cannot rotate
		expect((await send('POST', '/api/preview/rotate')).status).toBe(401);
		expect((await send('POST', '/api/preview/rotate', undefined, editor)).status).toBe(403);
		expect((await send('POST', '/api/preview/rotate', undefined, writeKey)).status).toBe(403);
		expect((await send('POST', '/api/preview/rotate', undefined, postToken)).status).toBe(403);

		// Old tokens still work before rotation
		expect((await send('GET', `/api/posts/${post.id}?draft=1`, undefined, postToken)).status).toBe(200);
		expect((await send('GET', '/api/settings?draft=1', undefined, settingsToken)).status).toBe(200);

		// Admin rotates secret
		const rotateRes = await send('POST', '/api/preview/rotate', undefined, admin);
		expect(rotateRes.status).toBe(200);
		expect(await rotateRes.json()).toEqual({ ok: true });

		// Previously issued tokens fail immediately
		expect((await send('GET', `/api/posts/${post.id}?draft=1`, undefined, postToken)).status).toBe(401);
		expect((await send('GET', '/api/settings?draft=1', undefined, settingsToken)).status).toBe(401);

		// Newly issued tokens work
		const { token: freshToken } = await (await send('POST', `/api/posts/${post.id}/preview`, undefined, admin)).json();
		expect((await send('GET', `/api/posts/${post.id}?draft=1`, undefined, freshToken)).status).toBe(200);

		// Audit log recorded the rotation
		const auditRes = await (await send('GET', '/api/audit?action=preview.rotate', undefined, admin)).json();
		expect(auditRes.total).toBe(1);
		expect(auditRes.docs[0]).toMatchObject({
			action: 'preview.rotate',
			collection: 'preview',
			actor: { type: 'user', name: adminCreds.email },
		});
	});

	it('keeps rotated secret across app restarts on the same database', async () => {
		const db = openDb(':memory:');
		const cfg = baseConfig();
		const app1 = await createApp({ config: cfg, db });
		const setupRes = await app1.request('/api/auth/setup', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(adminCreds),
		});
		const admin = ((await setupRes.json()) as { token: string }).token;
		const post = await (
			await app1.request('/api/posts', {
				method: 'POST',
				headers: { 'content-type': 'application/json', authorization: `Bearer ${admin}` },
				body: JSON.stringify({ title: 'Restart Draft' }),
			})
		).json();
		const oldPreview = (
			await (
				await app1.request(`/api/posts/${post.id}/preview`, {
					method: 'POST',
					headers: { authorization: `Bearer ${admin}` },
				})
			).json()
		).token as string;
		expect(
			(await app1.request('/api/preview/rotate', { method: 'POST', headers: { authorization: `Bearer ${admin}` } }))
				.status,
		).toBe(200);
		const newPreview = (
			await (
				await app1.request(`/api/posts/${post.id}/preview`, {
					method: 'POST',
					headers: { authorization: `Bearer ${admin}` },
				})
			).json()
		).token as string;

		// New app instance on the same DB preserves the rotated secret
		const app2 = await createApp({ config: cfg, db });
		expect(
			(await app2.request(`/api/posts/${post.id}?draft=1`, { headers: { authorization: `Bearer ${oldPreview}` } }))
				.status,
		).toBe(401);
		expect(
			(await app2.request(`/api/posts/${post.id}?draft=1`, { headers: { authorization: `Bearer ${newPreview}` } }))
				.status,
		).toBe(200);
	});

	it('does not leak ancestor draft slugs through treePath to scoped preview tokens', async () => {
		const db = openDb(':memory:');
		const cfg = defineConfig({
			collections: [
				{
					slug: 'pages',
					tree: true,
					access: { read: 'public' },
					preview: (doc) => `https://site.example.test/${doc.slug}`,
					fields: [
						{ name: 'title', type: 'text', required: true },
						{ name: 'slug', type: 'slug', from: 'title' },
					],
				},
				{
					slug: 'private-pages',
					tree: true,
					preview: (doc) => `https://site.example.test/private/${doc.slug}`,
					fields: [
						{ name: 'title', type: 'text', required: true },
						{ name: 'slug', type: 'slug', from: 'title' },
					],
				},
			],
		});
		const app = await createApp({ config: cfg, db });
		const setupRes = await app.request('/api/auth/setup', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(adminCreds),
		});
		const admin = ((await setupRes.json()) as { token: string }).token;
		const auth = { 'content-type': 'application/json', authorization: `Bearer ${admin}` };

		// Public tree: parent is published with slug "about", then draft-edited to "secret-parent"
		const parent = await (
			await app.request('/api/pages?publish=1', {
				method: 'POST',
				headers: auth,
				body: JSON.stringify({ title: 'About', slug: 'about' }),
			})
		).json();
		await app.request(`/api/pages/${parent.id}`, {
			method: 'PATCH',
			headers: auth,
			body: JSON.stringify({ slug: 'secret-parent' }),
		});
		const child = await (
			await app.request('/api/pages', {
				method: 'POST',
				headers: auth,
				body: JSON.stringify({ title: 'Team', slug: 'team-draft', parent: parent.id }),
			})
		).json();
		const childPreview = (
			await (
				await app.request(`/api/pages/${child.id}/preview`, {
					method: 'POST',
					headers: { authorization: `Bearer ${admin}` },
				})
			).json()
		).token as string;
		const childDoc = await (
			await app.request(`/api/pages/${child.id}?draft=1`, { headers: { authorization: `Bearer ${childPreview}` } })
		).json();
		expect(childDoc.path).toBe('/about/team-draft');

		// Private tree: preview token cannot read other entries at all, so ancestor path is null (no slug leak)
		const privParent = await (
			await app.request('/api/private-pages?publish=1', {
				method: 'POST',
				headers: auth,
				body: JSON.stringify({ title: 'Secret Root', slug: 'secret-root' }),
			})
		).json();
		const privChild = await (
			await app.request('/api/private-pages', {
				method: 'POST',
				headers: auth,
				body: JSON.stringify({ title: 'Leaf', slug: 'leaf', parent: privParent.id }),
			})
		).json();
		const privPreview = (
			await (
				await app.request(`/api/private-pages/${privChild.id}/preview`, {
					method: 'POST',
					headers: { authorization: `Bearer ${admin}` },
				})
			).json()
		).token as string;
		const privChildDoc = await (
			await app.request(`/api/private-pages/${privChild.id}?draft=1`, {
				headers: { authorization: `Bearer ${privPreview}` },
			})
		).json();
		expect(privChildDoc.path).toBeNull();
	});
});
