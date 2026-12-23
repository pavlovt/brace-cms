// Images and links to files in rich text: an image must be a public image of the media library that the site may
// see, and a file shown or linked in a text can't be deleted while the text holds it.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const config = defineConfig({
	sites: [{ name: 'main' }, { name: 'shop' }],
	localization: { locales: ['en', 'bg'] },
	collections: [
		{
			slug: 'posts',
			useAsTitle: 'title',
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'body', type: 'richText' },
				{ name: 'intro', type: 'richText', localized: true },
				{ name: 'parts', type: 'array', fields: [{ name: 'text', type: 'richText' }] },
				{ name: 'notes', type: 'richText', access: { read: ({ user }) => user?.role === 'admin' } },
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
let app: Awaited<ReturnType<typeof createApp>>;
let token: string;

const send = (method: string, path: string, body?: unknown, as = token) =>
	app.request(path, {
		method,
		headers: {
			authorization: `Bearer ${as}`,
			...(body === undefined ? {} : { 'content-type': 'application/json' }),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});

type File = { id: string; url: string; filename: string };
const upload = async (name: string, fields: Record<string, string> = {}, query = '') => {
	const form = new FormData();
	const isImage = name.endsWith('.png');
	form.set(
		'file',
		new File([isImage ? new Uint8Array(png()) : 'text'], name, { type: isImage ? 'image/png' : 'text/plain' }),
	);
	if (isImage) form.set('alt', 'A picture');
	for (const [key, value] of Object.entries(fields)) form.set(key, value);
	const res = await app.request(`/api/media${query}`, {
		method: 'POST',
		body: form,
		headers: { authorization: `Bearer ${token}` },
	});
	expect(res.status).toBe(201);
	return (await res.json()) as File;
};

const doc = (...content: unknown[]) => ({ type: 'doc', content });
const image = (file: { id: string; url: string }, alt = 'A picture') => ({
	type: 'image',
	attrs: { media: file.id, src: file.url, alt },
});
const linkTo = (href: string) => ({
	type: 'paragraph',
	content: [{ type: 'text', text: 'the file', marks: [{ type: 'link', attrs: { href } }] }],
});

beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), 'brace-cms-'));
	app = await createApp({ config, db: openDb(':memory:'), uploadsDir: dir });
	const setup = await app.request('/api/auth/setup', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ email: 'a@example.test', password: 'correct horse' }),
	});
	token = ((await setup.json()) as { token: string }).token;
	return () => {
		app.close();
		rmSync(dir, { recursive: true, force: true });
	};
});

describe('an image in rich text', () => {
	it('is a public image of the media library that the site may see', async () => {
		const picture = await upload('sea.png');
		const text = await upload('notes.txt');
		const secret = await upload('secret.png', { private: '1' });
		const ofShop = await upload('shop.png', {}, '?site=shop');
		const shared = await upload('shared.png', { shared: '1' }, '?site=shop');
		const problem = async (body: unknown) => {
			const res = await send('POST', '/api/posts', { title: 'A post', body });
			if (res.status === 201) return undefined;
			expect(res.status).toBe(400);
			return ((await res.json()) as { details: { body: { code: string }[] } }).details.body[0].code;
		};
		expect(await problem(doc(image(picture), image(shared)))).toBeUndefined();
		expect(await problem(doc(image({ id: 'nope', url: '/uploads/nope/sea.png' })))).toBe('no_file');
		// the address is the file's own: its id with another name is not
		expect(await problem(doc(image({ id: picture.id, url: `/uploads/${picture.id}/other.png` })))).toBe('no_file');
		expect(await problem(doc(image(ofShop)))).toBe('no_file');
		expect(await problem(doc(image(text)))).toBe('file_type');
		// a private file opens only through links that expire, which a text can't hold
		expect(await problem(doc(image({ id: secret.id, url: `/uploads/${secret.id}/secret.png` })))).toBe('private_file');
		for (const id of ['constructor', '__proto__'])
			expect(await problem(doc(image({ id, url: `/uploads/${id}/sea.png` })))).toBe('no_file');
		// in a localized field and in a list, too
		const inLocale = await send('POST', '/api/posts?locale=all', {
			title: 'A post',
			intro: { bg: doc(image(text)) },
			parts: [{ text: doc(image(text)) }],
		});
		expect(Object.keys(((await inLocale.json()) as { details: object }).details).sort()).toEqual([
			'intro.bg',
			'parts.0.text',
		]);
	});
});

describe('a file that a text shows or links to', () => {
	it('is not deleted while the text holds it, and the field is named', async () => {
		const picture = await upload('sea.png');
		const report = await upload('report.txt');
		const made = await send('POST', '/api/posts?locale=all', {
			title: 'A post',
			body: doc(image(picture)),
			intro: { bg: doc(linkTo(report.url)) },
			parts: [{ text: doc(image(picture)) }],
		});
		expect(made.status).toBe(201);
		const { id } = (await made.json()) as { id: string };

		const kept = await send('DELETE', `/api/media/${picture.id}`);
		expect(kept.status).toBe(409);
		expect(await kept.json()).toMatchObject({
			error: 'referenced',
			total: 1,
			docs: [{ collection: 'posts', id, fields: ['body', 'parts.0.text'] }],
		});
		const linked = await send('DELETE', `/api/media/${report.id}`);
		expect(linked.status).toBe(409);
		expect(await linked.json()).toMatchObject({ total: 1, docs: [{ id, fields: ['intro.bg'] }] });

		// once the texts let go of them, they can be deleted
		const cleared = await send('PATCH', `/api/posts/${id}?locale=all`, { body: null, intro: null, parts: [] });
		expect(cleared.status).toBe(200);
		expect((await send('DELETE', `/api/media/${picture.id}`)).status).toBe(204);
		expect((await send('DELETE', `/api/media/${report.id}`)).status).toBe(204);
	});

	it('names no field the caller may not read', async () => {
		const picture = await upload('sea.png');
		const made = await send('POST', '/api/posts', { title: 'Hidden notes', notes: doc(image(picture)) });
		expect(made.status).toBe(201);
		const invite = (await (
			await send('POST', '/api/users/invites', { email: 'editor@example.test', role: 'editor' })
		).json()) as { token: string };
		const editor = (
			(await (await send('POST', `/api/auth/invite/${invite.token}`, { password: 'correct horse' }, '')).json()) as {
				token: string;
			}
		).token;
		const refused = await send('DELETE', `/api/media/${picture.id}`, undefined, editor);
		expect(refused.status).toBe(409);
		const body = await refused.text();
		expect(JSON.parse(body)).toMatchObject({ total: 1, docs: [] });
		expect(body).not.toContain('Hidden notes');
		expect(body).not.toContain('notes');
	});
});
