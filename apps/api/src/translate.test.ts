import { expect, test } from 'vitest';
import { defineConfig, type TranslationConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const paragraph = (...content: unknown[]) => ({ type: 'doc', content: [{ type: 'paragraph', content }] });

/** A fake DeepL that answers `[BG] text`, and remembers what it was asked. */
async function setup({
	key = 'k:fx',
	status = 200,
	translation = { deepl: { key } } as TranslationConfig,
	during = undefined as (() => Promise<unknown>) | undefined,
} = {}) {
	const hook = { during };
	const asked: {
		url: string;
		authorization: string;
		body: { text: string[]; source_lang: string; target_lang: string };
	}[] = [];
	const config = defineConfig({
		localization: { locales: ['en', 'bg'], defaultLocale: 'en' },
		translation,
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
		await hook.during?.();
		if (status !== 200) return new Response('{}', { status });
		return Response.json({
			translations: body.text.map((text: string) => ({ text: `[${body.target_lang}] ${text}` })),
		});
	}) as unknown as typeof fetch;
	const app = await createApp({ config, db: openDb(':memory:'), translateFetch });
	return { app, asked, hook };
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
	// plain text, and the paragraph with bold in it as one sentence with tags
	expect(asked.length).toBe(2);
	expect(asked[0].url).toBe('https://api-free.deepl.com/v2/translate');
	expect(asked[0].authorization).toBe('DeepL-Auth-Key k:fx');
	expect(asked[0].body).toEqual({ text: ['Hello', 'One'], source_lang: 'EN', target_lang: 'BG' });
	expect(asked[1].body).toEqual({
		text: ['Read <x2>this</x2><x3/>'],
		source_lang: 'EN',
		target_lang: 'BG',
		tag_handling: 'xml',
	});

	const { body: doc } = await call('GET', `${entry}?draft=1&locale=all`);
	expect(doc.title).toEqual({ en: 'Hello', bg: '[BG] Hello' });
	const nodes = doc.body.bg.content[0].content;
	expect(nodes.map((n: { text: string }) => n.text)).toEqual(['[BG] Read ', 'this', 'npm i']);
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
	expect(asked.length).toBe(2);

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

const status = async (call: Awaited<ReturnType<typeof signedIn>>, id: string) =>
	(await call('GET', `/api/posts/${id}/translations`)).body.bg;
/** A later moment, so `outdated` can be told from `ok`. */
const later = () => new Promise((resolve) => setTimeout(resolve, 5));

test('a person approves a machine translation as it is', async () => {
	const { app } = await setup();
	const call = await signedIn(app);
	const { body: created } = await call('POST', '/api/posts?locale=all', english);
	const entry = `/api/posts/${created.id}`;
	await call('POST', `${entry}/translate`, { from: 'en', to: 'bg' });
	const before = (await call('GET', `${entry}?draft=1&locale=all`)).body;

	const one = await call('POST', `${entry}/translations`, { locale: 'bg', fields: ['title'] });
	expect(one).toEqual({ status: 200, body: { approved: ['title'] } });
	expect((await status(call, created.id)).fields).toEqual({ title: 'ok', body: 'review', rows: 'review' });
	expect((await call('POST', `${entry}/translations`, { locale: 'bg' })).body).toEqual({ approved: ['body', 'rows'] });
	expect((await status(call, created.id)).status).toBe('ok');
	expect((await call('POST', `${entry}/translations`, { locale: 'bg' })).body).toEqual({ approved: [] });

	// the text, its revision and the history are as they were; the audit log says who approved
	expect((await call('GET', `${entry}?draft=1&locale=all`)).body).toEqual(before);
	expect((await call('GET', `${entry}/versions`)).body.length).toBe(2);
	const audit = JSON.stringify((await call('GET', '/api/audit')).body);
	expect(audit).toContain('entry.approve_translation');
	expect(audit).toContain('title.bg');
});

test('an outdated translation is approved, or translated again when asked', async () => {
	const { app, asked } = await setup();
	const call = await signedIn(app);
	const { body: created } = await call('POST', '/api/posts?locale=all', { title: { en: 'Hello', bg: 'Здравей' } });
	const entry = `/api/posts/${created.id}`;
	await later();
	await call('PATCH', entry, { title: 'Hello!' });
	expect((await status(call, created.id)).fields.title).toBe('outdated');
	// a plain translate never replaces a value
	expect((await call('POST', `${entry}/translate`, { from: 'en', to: 'bg' })).body.translated).toEqual([]);
	expect(asked.length).toBe(0);
	await later();
	expect((await call('POST', `${entry}/translations`, { locale: 'bg' })).body.approved).toEqual(['title']);
	expect((await status(call, created.id)).fields.title).toBe('ok');

	await later();
	await call('PATCH', entry, { title: 'Hello again' });
	await later();
	const again = await call('POST', `${entry}/translate`, { from: 'en', to: 'bg', outdated: true });
	expect(again.body.translated).toEqual(['title']);
	expect((await call('GET', `${entry}?draft=1&locale=bg`)).body.title).toBe('[BG] Hello again');
	expect((await status(call, created.id)).fields.title).toBe('review');

	// a named field is translated again whatever its status
	await call('PATCH', `${entry}?locale=bg`, { title: 'Мое' });
	await call('POST', `${entry}/translate`, { from: 'en', to: 'bg', fields: ['title'] });
	expect((await call('GET', `${entry}?draft=1&locale=bg`)).body.title).toBe('[BG] Hello again');
});

test("a person's edit made while the provider works is kept, also when translating again", async () => {
	const { app, hook } = await setup();
	const call = await signedIn(app);
	const { body: created } = await call('POST', '/api/posts?locale=all', { title: { en: 'Hello', bg: 'Старо' } });
	const entry = `/api/posts/${created.id}`;
	hook.during = () => call('PATCH', `${entry}?locale=bg`, { title: 'Ръчно' });
	const res = await call('POST', `${entry}/translate`, { from: 'en', to: 'bg', fields: ['title'] });
	expect(res.body).toEqual({ translated: [] });
	expect((await call('GET', `${entry}?draft=1&locale=bg`)).body.title).toBe('Ръчно');
});

test('approving refuses strangers, bad input and a draft that changed', async () => {
	const { app } = await setup();
	const call = await signedIn(app);
	const { body: created } = await call('POST', '/api/posts?locale=all', english);
	const path = `/api/posts/${created.id}/translations`;
	for (const body of [
		{},
		{ locale: 'en' },
		{ locale: 'de' },
		{ locale: '__proto__' },
		{ locale: 'bg', fields: [] },
		{ locale: 'bg', fields: ['note'] },
		{ locale: 'bg', fields: ['constructor'] },
		{ locale: 'bg', fields: 'title' },
	])
		expect((await call('POST', path, body)).status).toBe(400);
	expect((await call('POST', '/api/posts/none/translations', { locale: 'bg' })).status).toBe(404);
	expect((await app.request(path, { method: 'POST', body: '{"locale":"bg"}' })).status).toBe(401);
	const { body: key } = await call('POST', '/api/keys', { name: 'reader', access: 'read' });
	const send = (headers: Record<string, string>) =>
		app.request(path, { method: 'POST', headers, body: JSON.stringify({ locale: 'bg' }) });
	expect((await send({ authorization: `Bearer ${key.token ?? key.key}` })).status).toBe(403);
	const { body: writer } = await call('POST', '/api/keys', { name: 'writer', access: 'write' });
	const authorization = `Bearer ${writer.token ?? writer.key}`;
	expect((await send({ authorization, 'if-match': '"999"' })).status).toBe(412);
	expect((await send({ authorization })).status).toBe(200);
});

test('a collection is counted, filtered, translated and approved by status', async () => {
	const { app } = await setup();
	const call = await signedIn(app);
	const ids: string[] = [];
	for (const title of [{ en: 'One' }, { en: 'Two' }, { en: 'Three', bg: 'Три' }])
		ids.push((await call('POST', '/api/posts?locale=all', { title })).body.id);
	const counts = async () => (await call('GET', '/api/posts/translations')).body;
	const listed = async (filter: string) =>
		(await call('GET', `/api/posts?draft=1&translation=${filter}`)).body.docs.map((d: { id: string }) => d.id).sort();
	expect(await counts()).toEqual({ bg: { missing: 2, outdated: 0, review: 0, ok: 1 } });
	expect(await listed('bg:missing')).toEqual([ids[0], ids[1]].sort());
	expect(await listed('bg:ok')).toEqual([ids[2]]);

	const bulk = await call('POST', '/api/posts/bulk', { ids: [ids[0], ids[1]], action: 'translate', locale: 'bg' });
	expect(bulk.body.results.map((r: { ok: boolean }) => r.ok)).toEqual([true, true]);
	expect(await listed('bg:review')).toEqual([ids[0], ids[1]].sort());
	await call('POST', '/api/posts/bulk', { ids: [ids[0]], action: 'approve', locale: 'bg' });
	expect(await counts()).toEqual({ bg: { missing: 0, outdated: 0, review: 1, ok: 2 } });

	// what went out of date is translated again only when asked
	await later();
	await call('PATCH', `/api/posts/${ids[2]}`, { title: 'Three!' });
	const redo = { ids: [ids[2]], action: 'translate', locale: 'bg' };
	await call('POST', '/api/posts/bulk', redo);
	expect(await listed('bg:outdated')).toEqual([ids[2]]);
	await call('POST', '/api/posts/bulk', { ...redo, outdated: true });
	expect((await call('GET', `/api/posts/${ids[2]}?draft=1&locale=bg`)).body.title).toBe('[BG] Three!');
	expect((await call('POST', '/api/posts/bulk', { ...redo, outdated: 'yes' })).status).toBe(400);

	// what the admin offers the bulk translation by
	expect((await call('GET', '/api/posts/access')).body.translate).toBe(true);

	for (const bad of ['bg', 'bg:nope', 'en:missing', 'constructor:missing', 'bg:missing:x'])
		expect((await call('GET', `/api/posts?draft=1&translation=${bad}`)).status).toBe(400);
	for (const locale of [undefined, 'en', 'de'])
		expect((await call('POST', '/api/posts/bulk', { ids, action: 'translate', locale })).status).toBe(400);
	expect((await app.request('/api/posts/translations')).status).toBe(401);
});

test('translates with a function of the config, with the glossary and context', async () => {
	const requests: unknown[] = [];
	const translation: TranslationConfig = {
		translate: (request) => {
			requests.push(request);
			return request.texts.map((text) => (text === 'Checkout' ? 'Плащане' : `(${request.to}) ${text}`));
		},
		glossary: [{ en: 'checkout', bg: 'каса' }, { keep: 'Brace' }],
		context: 'A bakery',
	};
	const { app } = await setup({ translation });
	const call = await signedIn(app);
	const { body: created } = await call('POST', '/api/posts?locale=all', { title: { en: 'Checkout' } });
	const res = await call('POST', `/api/posts/${created.id}/translate`, { from: 'en', to: 'bg' });
	expect(res.body).toEqual({ translated: ['title'], warnings: [{ source: 'checkout', expected: 'каса' }] });
	expect(requests).toMatchObject([
		{ texts: ['Checkout'], context: 'A bakery', terms: [{ source: 'checkout', target: 'каса' }] },
	]);

	const failing = await setup({
		translation: {
			translate: () => {
				throw new Error('out of order');
			},
		},
	});
	const other = await signedIn(failing.app);
	const { body: post } = await other('POST', '/api/posts?locale=all', { title: { en: 'Hi' } });
	const failed = await other('POST', `/api/posts/${post.id}/translate`, { from: 'en', to: 'bg' });
	expect(failed).toMatchObject({ status: 502, body: { message: 'The translator failed: out of order' } });
});

test('translates with Claude and with an OpenAI-compatible server', async () => {
	const providers: [TranslationConfig, string, (text: string) => unknown][] = [
		[
			{ claude: { key: 'sk-test' } },
			'https://api.anthropic.com/v1/messages',
			(text) => ({
				id: 'msg_1',
				type: 'message',
				role: 'assistant',
				model: 'claude-opus-5-6',
				content: [{ type: 'text', text }],
				stop_reason: 'end_turn',
				stop_sequence: null,
				usage: { input_tokens: 1, output_tokens: 1 },
			}),
		],
		[
			{ openai: { model: 'm', baseUrl: 'http://localhost:11434/v1' } },
			'http://localhost:11434/v1/chat/completions',
			(text) => ({ choices: [{ message: { content: text } }] }),
		],
	];
	for (const [translation, address, answer] of providers) {
		const urls: string[] = [];
		const translateFetch = (async (url: string) => {
			urls.push(String(url));
			return Response.json(answer('{"translations":["Здравей"]}'));
		}) as unknown as typeof fetch;
		const config = defineConfig({
			localization: { locales: ['en', 'bg'] },
			translation,
			collections: [{ slug: 'posts', fields: [{ name: 'title', type: 'text', localized: true }] }],
		});
		const app = await createApp({ config, db: openDb(':memory:'), translateFetch });
		const call = await signedIn(app);
		const { body: created } = await call('POST', '/api/posts', { title: 'Hello' });
		await call('POST', `/api/posts/${created.id}/translate`, { from: 'en', to: 'bg' });
		expect((await call('GET', `/api/posts/${created.id}?draft=1&locale=bg`)).body.title).toBe('Здравей');
		expect(urls[0].split('?')[0]).toBe(address);
	}
});

test('a translation config names one provider, and a glossary in the languages of the content', () => {
	const make = (translation: unknown) => () =>
		defineConfig({
			localization: { locales: ['en', 'pt-BR'] },
			translation: translation as TranslationConfig,
			collections: [],
		});
	const deepl = { key: 'k' };
	expect(make({})).toThrow('translation needs one provider');
	expect(make({ deepl, claude: { key: 'k' } })).toThrow('it has deepl and claude');
	expect(make({ deepl: { key: '' } })).toThrow('translation.deepl.key is missing');
	expect(make({ claude: {} })).toThrow('translation.claude.key is missing');
	expect(make({ openai: {} })).toThrow('translation.openai.model is missing');
	expect(make({ openai: { model: 'm', baseUrl: 'localhost' } })).toThrow('must be a URL');
	expect(make({ deepl, glossary: [{ en: 'a', de: 'b' }] })).toThrow('"de" is not one of localization.locales');
	expect(make({ deepl, glossary: [{ en: ' ' }] })).toThrow('is empty');
	expect(make({ deepl, glossary: [{ en: 'a', pt: 'b' }, { keep: 'Brace' }] })).not.toThrow();
});

test('saves no field whose translation was unusable, rather than the source text in its place', async () => {
	const translation: TranslationConfig = {
		translate: ({ texts, to }) => texts.map((text) => (text === 'Skip' ? '' : `[${to}] ${text}`)),
	};
	const { app } = await setup({ translation });
	const call = await signedIn(app);
	const { body: created } = await call('POST', '/api/posts?locale=all', {
		title: { en: 'Hello' },
		rows: { en: [{ label: 'One' }, { label: 'Skip' }] },
	});
	const path = `/api/posts/${created.id}`;
	expect((await call('POST', `${path}/translate`, { from: 'en', to: 'bg' })).body).toEqual({ translated: ['title'] });
	const doc = (await call('GET', `${path}?draft=1&locale=all`)).body;
	expect(doc.title.bg).toBe('[bg] Hello');
	expect(doc.rows.bg).toBeUndefined();
	// nothing usable at all is a failure, not a success with nothing in it
	await call('PATCH', `${path}?locale=all`, { title: { en: 'Skip', bg: null } });
	const failed = await call('POST', `${path}/translate`, { from: 'en', to: 'bg' });
	expect(failed).toMatchObject({ status: 502, body: { error: 'translation_failed' } });
});

test('says that a text is too long to translate, and does not send it', async () => {
	const sent: string[] = [];
	const translation: TranslationConfig = {
		translate: ({ texts, to }) => {
			sent.push(...texts);
			return texts.map((text) => `[${to}] ${text}`);
		},
	};
	const { app } = await setup({ translation });
	const call = await signedIn(app);
	const { body: created } = await call('POST', '/api/posts?locale=all', { title: { en: 'word '.repeat(10_001) } });
	const answer = await call('POST', `/api/posts/${created.id}/translate`, { from: 'en', to: 'bg' });
	expect(answer).toMatchObject({ status: 502, body: { error: 'translation_failed' } });
	expect(JSON.stringify(answer.body)).toContain('too long');
	expect(sent).toEqual([]);
});
