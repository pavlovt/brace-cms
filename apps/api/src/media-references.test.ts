import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

// A file that an entry still points to can't be deleted: the entry would be left with a broken image.

const config = defineConfig({
	localization: { locales: ['en', 'bg'] },
	collections: [
		{
			slug: 'posts',
			useAsTitle: 'title',
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'cover', type: 'upload' },
				{ name: 'gallery', type: 'upload', many: true },
				{ name: 'banner', type: 'upload', localized: true },
				{ name: 'meta', type: 'group', fields: [{ name: 'image', type: 'upload' }] },
				{
					name: 'sections',
					type: 'blocks',
					blocks: [{ slug: 'picture', fields: [{ name: 'file', type: 'upload' }] }],
				},
			],
		},
	],
});

/** The first bytes of a PNG: enough for imageInfo. */
const png = () => {
	const bytes = Buffer.alloc(33);
	bytes.writeUInt32BE(0x89504e47, 0);
	bytes.writeUInt32BE(0x0d0a1a0a, 4);
	bytes.writeUInt32BE(13, 8);
	bytes.write('IHDR', 12, 'ascii');
	bytes.writeUInt32BE(4, 16);
	bytes.writeUInt32BE(4, 20);
	return bytes;
};

let dir: string;
let db: ReturnType<typeof openDb>;
let app: Awaited<ReturnType<typeof createApp>>;
let token: string;

const send = (method: string, path: string, body?: unknown) =>
	app.request(path, {
		method,
		headers: {
			authorization: `Bearer ${token}`,
			...(body === undefined ? {} : { 'content-type': 'application/json' }),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});

const upload = async (name = 'a.png') => {
	const form = new FormData();
	form.set('file', new File([new Uint8Array(png())], name, { type: 'image/png' }));
	form.set('alt', 'A picture');
	const res = await app.request('/api/media', {
		method: 'POST',
		body: form,
		headers: { authorization: `Bearer ${token}` },
	});
	return (await res.json()) as { id: string; url: string };
};

const post = async (body: Record<string, unknown>) => {
	const res = await send('POST', '/api/posts', { title: 'A post', ...body });
	expect(res.status, await res.clone().text()).toBe(201);
	return ((await res.json()) as { id: string }).id;
};

beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), 'brace-cms-'));
	db = openDb(':memory:');
	app = await createApp({ config, db, uploadsDir: dir });
	const setup = await app.request('/api/auth/setup', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ email: 'a@example.test', password: 'correct horse' }),
	});
	token = ((await setup.json()) as { token: string }).token;
	return () => rmSync(dir, { recursive: true, force: true });
});

describe('deleting a file that entries use', () => {
	it('is refused with the entries that use it, and the file stays', async () => {
		const file = await upload();
		const id = await post({ title: 'Hello', cover: file.id });
		const res = await send('DELETE', `/api/media/${file.id}`);
		expect(res.status).toBe(409);
		expect(await res.json()).toMatchObject({
			error: 'referenced',
			total: 1,
			docs: [{ collection: 'posts', id, title: 'Hello', status: 'draft', fields: ['cover'] }],
		});
		expect((await app.request(file.url)).status).toBe(200);
		expect((await send('GET', `/api/media/${file.id}`)).status).toBe(200);
	});

	it('finds files in lists, groups, blocks and locales, in a draft or a published copy', async () => {
		const [a, b, c, d, e] = [
			await upload('a.png'),
			await upload('b.png'),
			await upload('c.png'),
			await upload('d.png'),
			await upload('e.png'),
		];
		const id = await post({
			gallery: [a.id, b.id],
			banner: c.id,
			meta: { image: d.id },
			sections: [{ blockType: 'picture', file: e.id }],
		});
		for (const [file, field] of [
			[a, 'gallery'],
			[b, 'gallery'],
			[c, 'banner.en'],
			[d, 'meta.image'],
			[e, 'sections.0.file'],
		] as const) {
			const res = await send('DELETE', `/api/media/${file.id}`);
			expect(res.status, field).toBe(409);
			expect(((await res.json()) as { docs: { id: string; fields: string[] }[] }).docs).toEqual([
				expect.objectContaining({ id, fields: [field] }),
			]);
		}
		// the published copy keeps the file even when the draft no longer has it
		expect((await send('POST', `/api/posts/${id}/publish`)).status).toBe(200);
		expect((await send('PATCH', `/api/posts/${id}`, { gallery: [b.id] })).status).toBe(200);
		expect((await send('DELETE', `/api/media/${a.id}`)).status).toBe(409);
		expect((await send('POST', `/api/posts/${id}/unpublish`)).status).toBe(200);
		expect((await send('DELETE', `/api/media/${a.id}`)).status).toBe(204);
	});

	it('works again once the entry lets go of the file or is removed for good', async () => {
		const file = await upload();
		const other = await upload('other.png');
		const id = await post({ cover: file.id });
		expect((await send('DELETE', `/api/media/${file.id}`)).status).toBe(409);
		expect((await send('PATCH', `/api/posts/${id}`, { cover: other.id })).status).toBe(200);
		expect((await send('DELETE', `/api/media/${file.id}`)).status).toBe(204);

		// an entry in the trash comes back when restored, so it still holds the file
		expect((await send('DELETE', `/api/posts/${id}`)).status).toBe(204);
		const held = await send('DELETE', `/api/media/${other.id}`);
		expect(held.status).toBe(409);
		expect(await held.json()).toMatchObject({
			total: 1,
			docs: [{ collection: 'posts', id, title: 'A post', status: 'trashed', fields: ['cover'] }],
		});
		expect((await send('DELETE', `/api/trash/posts/${id}`)).status).toBeLessThan(300);
		expect((await send('DELETE', `/api/media/${other.id}`)).status).toBe(204);
	});

	it('is refused again after an entry is restored from the trash', async () => {
		const file = await upload();
		const id = await post({ cover: file.id });
		await send('DELETE', `/api/posts/${id}`);
		expect((await send('POST', `/api/trash/posts/${id}/restore`)).status).toBeLessThan(300);
		const res = await send('DELETE', `/api/media/${file.id}`);
		expect(res.status).toBe(409);
		expect(await res.json()).toMatchObject({ docs: [{ id, status: 'draft' }] });
	});

	it('deletes a file nobody uses, and a file whose id only appears in text', async () => {
		const file = await upload();
		await post({ title: file.id });
		expect((await send('DELETE', `/api/media/${file.id}`)).status).toBe(204);
	});
});

describe('the table of references to files', () => {
	it('is filled in for entries that were there before the app started', async () => {
		const file = await upload();
		const id = await post({ cover: file.id });
		db.exec(`DELETE FROM entry_refs; DELETE FROM settings WHERE key = 'references_index'`);
		// the old rows are gone: without the rebuild nothing would stop this delete
		const again = await createApp({ config, db, uploadsDir: dir });
		const res = await again.request(`/api/media/${file.id}`, {
			method: 'DELETE',
			headers: { authorization: `Bearer ${token}` },
		});
		expect(res.status).toBe(409);
		expect(await res.json()).toMatchObject({ docs: [{ id }] });
	});

	it('is rebuilt once for a database made by a version that did not track files', async () => {
		db.exec(`UPDATE settings SET value = replace(value, '"version":3', '"version":1') WHERE key = 'references_index'`);
		db.prepare('INSERT INTO entries (id, collection, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(
			'old1',
			'posts',
			JSON.stringify({ title: 'Old', cover: 'f1' }),
			'x',
			'x',
		);
		db.exec('DELETE FROM entry_refs');
		await createApp({ config, db, uploadsDir: dir });
		expect(db.prepare('SELECT to_collection AS c, to_id AS t, from_id AS f FROM entry_refs').all()).toEqual([
			{ c: '@upload', t: 'f1', f: 'old1' },
		]);
	});
});
