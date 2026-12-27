// Private files: served only through a signed link for that one file, which expires, and listed only for those who
// may change media.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const config = defineConfig({ collections: [] });
const dirs: string[] = [];
const apps: Awaited<ReturnType<typeof createApp>>[] = [];
afterEach(() => {
	for (const one of apps.splice(0)) one.close();
});
afterAll(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const HOUR = 3_600_000;

async function start() {
	const dir = mkdtempSync(join(tmpdir(), 'brace-cms-'));
	dirs.push(dir);
	const db = openDb(':memory:');
	const clock = { now: Date.UTC(2026, 11, 19, 12, 30) };
	const app = await createApp({ config, db, uploadsDir: dir, now: () => clock.now });
	apps.push(app);
	const send = async (method: string, path: string, body?: unknown, as = '') => {
		const res = await app.request(path, {
			method,
			headers: { 'content-type': 'application/json', ...(as ? { authorization: `Bearer ${as}` } : {}) },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		return { status: res.status, headers: res.headers, body: (await res.json().catch(() => null)) as any };
	};
	const admin = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body
		.token as string;
	const readKey = (await send('POST', '/api/keys', { name: 'site', access: 'read' }, admin)).body.key as string;
	const upload = async (name: string, fields: Record<string, string> = {}) => {
		const form = new FormData();
		form.set('file', new File([`the text of ${name}`], name, { type: 'text/plain' }));
		for (const [key, value] of Object.entries(fields)) form.set(key, value);
		const res = await app.request('/api/media', {
			method: 'POST',
			body: form,
			headers: { authorization: `Bearer ${admin}` },
		});
		expect(res.status, name).toBe(201);
		return (await res.json()) as { id: string; filename: string; url: string; private: boolean };
	};
	const open = (path: string, method = 'GET') => app.request(path, { method });
	return { app, db, clock, send, admin, readKey, upload, open };
}

describe('a private file', () => {
	it('is served only with a signature of this file that has not expired', async () => {
		const { upload, open, clock } = await start();
		const secret = await upload('secret.txt', { private: '1' });
		const other = await upload('other.txt', { private: 'true' });
		expect(secret.private).toBe(true);
		expect(secret.url).toMatch(new RegExp(`^/uploads/${secret.id}/secret\\.txt\\?expires=\\d+&sig=[\\w-]{43}$`));
		const plain = `/uploads/${secret.id}/secret.txt`;
		const query = new URLSearchParams(secret.url.split('?')[1]);
		const expires = query.get('expires')!;
		const sig = query.get('sig')!;

		const served = await open(secret.url);
		expect(served.status).toBe(200);
		expect(await served.text()).toBe('the text of secret.txt');
		expect(served.headers.get('cache-control')).toBe('private, no-store');
		// the link is in the address: a page it opens tells it to no other site
		expect(served.headers.get('referrer-policy')).toBe('same-origin');
		expect(served.headers.get('x-robots-tag')).toBe('noindex');
		expect((await open(secret.url, 'HEAD')).status).toBe(200);
		// a variant asked of a file that can't be resized is the file itself, and needs the signature too
		expect((await open(`${secret.url}&w=200`)).status).toBe(200);

		const otherSig = new URLSearchParams(other.url.split('?')[1]).get('sig')!;
		for (const refused of [
			plain,
			`${plain}?w=200`,
			`${plain}?expires=${expires}`,
			`${plain}?sig=${sig}`,
			`${plain}?expires=${expires}&sig=${otherSig}`,
			`${plain}?expires=${expires}&sig=${sig.slice(0, -1)}`,
			`${plain}?expires=${expires}&sig=${'a'.repeat(43)}`,
			`${plain}?expires=${Number(expires) + 3600}&sig=${sig}`,
			`${plain}?expires=${expires}.0&sig=${sig}`,
			`${plain}?expires=constructor&sig=constructor`,
			`${plain}?expires=__proto__&sig=__proto__`,
			`${plain}?expires=${expires}&sig=${'a'.repeat(5000)}`,
			// a link for an order is only good where orders give files out
			`${secret.url}&order=constructor`,
			`${secret.url}&order=__proto__`,
			`${secret.url}&order=`,
		]) {
			const res = await open(refused);
			expect(res.status, refused).toBe(404);
			expect(await res.text(), refused).not.toContain('the text of');
		}

		// the link of a file made within the hour is the same one, and stops working between one and two hours later
		expect(Number(expires) * 1000 - clock.now).toBeGreaterThan(HOUR);
		expect(Number(expires) * 1000 - clock.now).toBeLessThanOrEqual(2 * HOUR);
		clock.now += 2 * HOUR;
		expect((await open(secret.url)).status).toBe(404);
	});

	it('is listed only for those who may change media', async () => {
		const { upload, send, admin, readKey } = await start();
		const open = await upload('open.txt', { folder: 'docs' });
		const secret = await upload('secret.txt', { private: '1', folder: 'docs' });
		await send('PATCH', `/api/media/${secret.id}`, { tags: ['hidden'] }, admin);
		await send('PATCH', `/api/media/${open.id}`, { tags: ['shown'] }, admin);

		for (const as of ['', readKey]) {
			for (const query of ['', '?private=1', `?ids=${secret.id},${open.id}`, '?q=secret', '?tag=hidden']) {
				const list = await send('GET', `/api/media${query}`, undefined, as);
				expect(list.status).toBe(200);
				expect(JSON.stringify(list.body), query).not.toContain(secret.id);
				expect(JSON.stringify(list.body), query).not.toContain('sig=');
			}
			expect((await send('GET', '/api/media', undefined, as)).body.total).toBe(1);
			expect((await send('GET', `/api/media/${secret.id}`, undefined, as)).status).toBe(404);
			expect((await send('GET', `/api/media/${open.id}`, undefined, as)).status).toBe(200);
			expect((await send('GET', '/api/media/folders', undefined, as)).body).toEqual([{ name: 'docs', count: 1 }]);
			expect((await send('GET', '/api/media/tags', undefined, as)).body).toEqual([{ name: 'shown', count: 1 }]);
		}

		const all = (await send('GET', '/api/media', undefined, admin)).body;
		expect(all.total).toBe(2);
		const listed = all.docs.find((d: any) => d.id === secret.id);
		expect(listed).toMatchObject({ private: true, url: secret.url });
		expect(all.docs.find((d: any) => d.id === open.id)).toMatchObject({ private: false, url: open.url });
		expect(open.url).toBe(`/uploads/${open.id}/open.txt`);
		expect((await send('GET', `/api/media/${secret.id}`, undefined, admin)).body.url).toBe(secret.url);
		const only = async (query: string) =>
			(await send('GET', `/api/media?${query}`, undefined, admin)).body.docs.map((d: any) => d.filename);
		expect(await only('private=1')).toEqual(['secret.txt']);
		expect(await only('private=0')).toEqual(['open.txt']);
		expect((await only('private=constructor')).sort()).toEqual(['open.txt', 'secret.txt']);
		expect((await send('GET', '/api/media/folders', undefined, admin)).body).toEqual([{ name: 'docs', count: 2 }]);
	});

	it('is made public and private again by those who may change media, and the change is recorded', async () => {
		const { upload, send, admin, readKey, open, db } = await start();
		const file = await upload('report.txt');
		const plain = `/uploads/${file.id}/report.txt`;
		expect(file).toMatchObject({ private: false, url: plain });
		const served = await open(plain);
		expect(served.status).toBe(200);
		expect(served.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
		expect(served.headers.get('x-robots-tag')).toBeNull();
		// both sizes and no fit is a cover copy, which a moved focal point changes
		expect((await open(`${plain}?w=10&h=10`)).headers.get('cache-control')).toBe('public, max-age=86400');
		expect((await open(`${plain}?w=10`)).headers.get('cache-control')).toContain('immutable');

		expect((await send('PATCH', `/api/media/${file.id}`, { private: true }, readKey)).status).toBe(403);
		expect((await send('PATCH', `/api/media/${file.id}`, { private: 'yes' }, admin)).status).toBe(400);
		const hidden = await send('PATCH', `/api/media/${file.id}`, { private: true }, admin);
		expect(hidden.body.private).toBe(true);
		expect(hidden.body.url).toMatch(/\?expires=\d+&sig=/);
		expect((await open(plain)).status).toBe(404);
		expect((await open(hidden.body.url)).status).toBe(200);
		// changing something else leaves it private
		expect((await send('PATCH', `/api/media/${file.id}`, { alt: 'A report' }, admin)).body.private).toBe(true);

		const shown = await send('PATCH', `/api/media/${file.id}`, { private: false }, admin);
		expect(shown.body).toMatchObject({ private: false, url: plain });
		expect((await open(plain)).status).toBe(200);

		const noted = db
			.prepare("SELECT details FROM audit_log WHERE action = 'media.update' ORDER BY id")
			.all()
			.map((row) => JSON.parse((row as { details: string }).details).fields);
		expect(noted).toEqual([['private'], ['alt'], ['private']]);
	});
});
