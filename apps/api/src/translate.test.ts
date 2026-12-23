import { expect, test } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const paragraph = (...content: unknown[]) => ({ type: 'doc', content: [{ type: 'paragraph', content }] });

/** A fake DeepL that answers `[BG] text`, and remembers what it was asked. */
async function setup({ key = 'k:fx', status = 200 } = {}) {
	const asked: {
		url: string;
		authorization: string;
		body: { text: string[]; source_lang: string; target_lang: string };
	}[] = [];
	const config = defineConfig({
		localization: { locales: ['en', 'bg'], defaultLocale: 'en' },
		translation: { deepl: { key } },
		collections: [
			{
				slug: 'posts',
				fields: [
					{ name: 'title', type: 'text', localized: true },
					{ name: 'body', type: 'richText', localized: true },
					{
						name: 'rows',
						type: 'array',
						localized: true,
						fields: [
							{ name: 'label', type: 'text' },
							{ name: 'count', type: 'number' },
						],
					},
					{ name: 'note', type: 'text' },
				],
			},
		],
	});
	const translateFetch = (async (url: string, init: RequestInit) => {
		const body = JSON.parse(String(init.body));
		asked.push({ url, authorization: (init.headers as Record<string, string>).authorization, body });
		if (status !== 200) return new Response('{}', { status });
		return Response.json({
			translations: body.text.map((text: string) => ({ text: `[${body.target_lang}] ${text}` })),
		});
	}) as unknown as typeof fetch;
	const app = await createApp({ config, db: openDb(':memory:'), translateFetch });
	return { app, asked };
}

async function signedIn(app: Awaited<ReturnType<typeof setup>>['app']) {
	const res = await app.request('/api/auth/setup', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ email: 'a@example.test', password: 'password123' }),
	});
	const { token } = (await res.json()) as { token: string };
	return async (method: string, path: string, body?: unknown) => {
		const res = await app.request(path, {
			method,
			headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const text = await res.text();
		return { status: res.status, body: text ? JSON.parse(text) : null };
	};
}

const english = {
	title: { en: 'Hello' },
	body: {
		en: paragraph(
			{ type: 'text', text: 'Read ' },
			{ type: 'text', text: 'this', marks: [{ type: 'bold' }] },
			{ type: 'text', text: 'npm i', marks: [{ type: 'code' }] },
		),
	},
	rows: { en: [{ id: 'r1', label: 'One', count: 2 }] },
	note: 'stays',
};

test('translates the empty values of a locale and marks them for review', async () => {
	const { app, asked } = await setup();
	const call = await signedIn(app);
	const { body: created } = await call('POST', '/api/posts?locale=all', english);
	const entry = `/api/posts/${created.id}`;

	const res = await call('POST', `${entry}/translate`, { from: 'en', to: 'bg' });
	expect(res.status).toBe(200);
	expect(res.body).toEqual({ translated: ['title', 'body', 'rows'] });
	expect(asked.length).toBe(1);
	expect(asked[0].url).toBe('https://api-free.deepl.com/v2/translate');
	expect(asked[0].authorization).toBe('DeepL-Auth-Key k:fx');
	expect(asked[0].body).toEqual({ text: ['Hello', 'Read ', 'this', 'One'], source_lang: 'EN', target_lang: 'BG' });

	const { body: doc } = await call('GET', `${entry}?draft=1&locale=all`);
	expect(doc.title).toEqual({ en: 'Hello', bg: '[BG] Hello' });
	const nodes = doc.body.bg.content[0].content;
	expect(nodes.map((n: { text: string }) => n.text)).toEqual(['[BG] Read ', '[BG] this', 'npm i']);
	expect(nodes[1].marks).toEqual([{ type: 'bold' }]);
	expect(doc.rows.bg[0].label).toBe('[BG] One');
	expect(doc.rows.bg[0].count).toBe(2);
	expect(doc.rows.en[0].label).toBe('One');

	const { body: states } = await call('GET', `${entry}/translations`);
	expect(states.bg).toEqual({ status: 'review', fields: { title: 'review', body: 'review', rows: 'review' } });
	// a version, like any other update
	expect((await call('GET', `${entry}/versions`)).body.length).toBe(2);

	// a person's change clears the mark of what they changed, and only that
	await call('PATCH', `${entry}?locale=bg`, { title: 'Здравей' });
	expect((await call('GET', `${entry}/translations`)).body.bg.fields).toEqual({
		title: 'ok',
		body: 'review',
		rows: 'review',
	});

	// nothing is empty any more, so DeepL isn't asked again
	expect((await call('POST', `${entry}/translate`, { from: 'en', to: 'bg' })).body).toEqual({ translated: [] });
	expect(asked.length).toBe(1);

	// the trash keeps the marks
	await call('DELETE', entry);
	await call('POST', `/api/trash/posts/${created.id}/restore`);
	expect((await call('GET', `${entry}/translations`)).body.bg.fields.body).toBe('review');
});

test('uses the paid API and the target codes DeepL wants', async () => {
	const { app, asked } = await setup({ key: 'paid' });
	const call = await signedIn(app);
	const { body: created } = await call('POST', '/api/posts?locale=all', { title: { bg: 'Здравей' } });
	await call('POST', `/api/posts/${created.id}/translate`, { from: 'bg', to: 'en' });
	expect(asked[0].url).toBe('https://api.deepl.com/v2/translate');
	expect([asked[0].body.source_lang, asked[0].body.target_lang]).toEqual(['BG', 'EN-US']);
});

test('refuses bad locales, strangers and entries that are not there', async () => {
	const { app, asked } = await setup();
	const call = await signedIn(app);
	const { body: created } = await call('POST', '/api/posts?locale=all', english);
	const path = `/api/posts/${created.id}/translate`;
	expect((await call('POST', path, { from: 'en', to: 'en' })).status).toBe(400);
	expect((await call('POST', path, { from: 'de', to: 'bg' })).status).toBe(400);
	expect((await call('POST', '/api/posts/none/translate', { from: 'en', to: 'bg' })).status).toBe(404);
	const anonymous = await app.request(path, { method: 'POST', body: JSON.stringify({ from: 'en', to: 'bg' }) });
	expect(anonymous.status).toBe(401);
	expect(asked.length).toBe(0);
});

test('says what DeepL refused, and changes nothing', async () => {
	const { app } = await setup({ status: 456 });
	const call = await signedIn(app);
	const { body: created } = await call('POST', '/api/posts?locale=all', english);
	const res = await call('POST', `/api/posts/${created.id}/translate`, { from: 'en', to: 'bg' });
	expect(res.status).toBe(502);
	expect(res.body).toEqual({
		error: 'translation_failed',
		message: 'DeepL answered 456: the character limit is used up',
	});
	expect((await call('GET', `/api/posts/${created.id}?draft=1&locale=all`)).body.title.bg).toBe(undefined);
});
