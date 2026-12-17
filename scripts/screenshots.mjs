// Makes the admin screenshots for the documentation site's tour, in apps/site/static/tour.
//
//   pnpm build && pnpm screenshots
//
// Starts the built brace-cms with the repository's cms.config.ts on a fresh database, fills it
// with demo content through the API, and photographs the admin with headless Chrome over the
// DevTools protocol (Node's own WebSocket; no browser library). Set CHROME to Chrome's path if it
// isn't in the usual place.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = join(root, 'apps/site/static/tour');
const port = 4400;
const cms = `http://localhost:${port}`;
const chrome =
	process.env.CHROME ??
	(process.platform === 'win32'
		? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
		: process.platform === 'darwin'
			? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
			: 'google-chrome');
const debugPort = 9333;
const width = 1440;
const height = 900;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const work = mkdtempSync(join(tmpdir(), 'brace-cms-shots-'));

/** Waits until a URL answers. */
async function ready(url) {
	for (let i = 0; i < 60; i++) {
		try {
			if ((await fetch(url)).ok) return;
		} catch {}
		await sleep(250);
	}
	throw new Error(`${url} didn't start`);
}

// ---- the CMS, on a fresh database

const server = spawn(
	process.execPath,
	['packages/brace-cms/dist/cli.js', '--config', 'cms.config.ts', '--db', join(work, 'cms.db'), '-p', String(port)],
	{
		cwd: root,
		stdio: 'inherit',
	},
);
// Chrome, headless, with its own profile
const browser = spawn(chrome, [
	'--headless=new',
	`--remote-debugging-port=${debugPort}`,
	`--user-data-dir=${join(work, 'chrome')}`,
	'--hide-scrollbars',
	'--no-first-run',
	'--lang=en-GB',
	'about:blank',
]);
const stop = () => {
	server.kill();
	browser.kill();
};
process.on('exit', stop);

try {
	await ready(`${cms}/api/auth/status`);
	await ready(`http://127.0.0.1:${debugPort}/json/version`);

	// ---- the Chrome DevTools protocol

	const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: 'PUT' })).json();
	const socket = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.onopen = resolve;
		socket.onerror = reject;
	});
	let nextId = 1;
	const pending = new Map();
	const waiting = [];
	socket.onmessage = (message) => {
		const data = JSON.parse(String(message.data));
		if (data.id && pending.has(data.id)) {
			const { resolve, reject } = pending.get(data.id);
			pending.delete(data.id);
			if (data.error) reject(new Error(data.error.message));
			else resolve(data.result);
		} else if (data.method) {
			for (const w of waiting.filter((w) => w.method === data.method)) {
				waiting.splice(waiting.indexOf(w), 1);
				w.resolve(data.params);
			}
		}
	};
	/** Sends a DevTools command and waits for its answer. */
	const send = (method, params = {}) =>
		new Promise((resolve, reject) => {
			const id = nextId++;
			pending.set(id, { resolve, reject });
			socket.send(JSON.stringify({ id, method, params }));
		});
	const once = (method) => new Promise((resolve) => waiting.push({ method, resolve }));
	/** Runs JavaScript in the page and returns its value. */
	const evaluate = async (expression) =>
		(await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.value;

	await send('Page.enable');
	await send('Network.enable');
	await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });

	// ---- demo content

	const admin = { email: 'editor@example.com', password: `demo-${Math.random().toString(36).slice(2)}` };
	const { token } = await (
		await fetch(`${cms}/api/auth/setup`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(admin),
		})
	).json();
	const api = async (method, path, body) => {
		const res = await fetch(`${cms}${path}`, {
			method,
			headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
			body: body ? JSON.stringify(body) : undefined,
		});
		const data = res.status === 204 ? null : await res.json();
		if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(data)}`);
		return data;
	};

	/** A picture drawn by Chrome: a gradient with a sun, as a JPEG. */
	async function picture(hueA, hueB, sunX, sunY) {
		await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
		const html = `<body style="margin:0"><svg width="1200" height="800" xmlns="http://www.w3.org/2000/svg">
			<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hueA},70%,62%)"/><stop offset="1" stop-color="hsl(${hueB},65%,30%)"/></linearGradient></defs>
			<rect width="1200" height="800" fill="url(#g)"/>
			<circle cx="${sunX}" cy="${sunY}" r="90" fill="hsl(${hueA + 30},90%,85%)"/>
			<path d="M0 620 Q300 520 600 600 T1200 560 V800 H0Z" fill="hsl(${hueB},60%,22%)" opacity=".8"/>
		</svg></body>`;
		const loaded = once('Page.loadEventFired');
		await send('Page.navigate', { url: `data:text/html,${encodeURIComponent(html)}` });
		await loaded;
		const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 85 });
		await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
		return Buffer.from(data, 'base64');
	}

	async function upload(name, bytes, alt, focalX, focalY) {
		const form = new FormData();
		form.set('file', new File([bytes], name, { type: 'image/jpeg' }));
		form.set('alt', alt);
		const res = await fetch(`${cms}/api/media`, {
			method: 'POST',
			headers: { authorization: `Bearer ${token}` },
			body: form,
		});
		const file = await res.json();
		await api('PATCH', `/api/media/${file.id}`, { focalX, focalY });
		return file;
	}

	const harbour = await upload(
		'harbour-at-dawn.jpg',
		await picture(28, 230, 880, 230),
		'A harbour at dawn, the sun low over the water',
		0.73,
		0.29,
	);
	const valley = await upload(
		'green-valley.jpg',
		await picture(110, 170, 300, 200),
		'A green valley under a pale sun',
		0.25,
		0.25,
	);
	await upload('city-at-night.jpg', await picture(260, 300, 600, 160), '', 0.5, 0.2);
	await upload('autumn-forest.jpg', await picture(18, 350, 960, 300), 'An autumn forest in warm light', 0.8, 0.38);

	const text = (t, marks) => (marks ? { type: 'text', text: t, marks } : { type: 'text', text: t });
	const paragraph = (...content) => ({ type: 'paragraph', content });
	const doc = (...content) => ({ type: 'doc', content });

	await api('PATCH', '/api/settings?publish=1', { siteName: 'Harbour Notes', tagline: 'Stories from the coast' });
	const mara = await api('POST', '/api/authors?publish=1', {
		name: 'Mara Petrova',
		email: 'mara@example.com',
		website: 'https://example.com/mara',
		bio: 'Writes about small towns by the sea.',
	});
	const jon = await api('POST', '/api/authors?publish=1', { name: 'Jon Ellis', email: 'jon@example.com' });

	const morning = await api('POST', '/api/posts?publish=1', {
		title: 'A morning at the old harbour',
		cover: harbour.id,
		category: 'news',
		publishedOn: '2026-11-20',
		readingTime: 6,
		featured: true,
		author: mara.id,
		body: doc(
			{ type: 'heading', attrs: { level: 2 }, content: [text('Before the boats go out')] },
			paragraph(
				text('The harbour wakes slowly. Nets are folded, coffee is poured, and the '),
				text('first light', [{ type: 'bold' }]),
				text(' turns the water copper.'),
			),
			{
				type: 'bulletList',
				content: [
					{ type: 'listItem', content: [paragraph(text('Fish market from six'))] },
					{ type: 'listItem', content: [paragraph(text('Ferry to the islands at eight'))] },
				],
			},
			paragraph(
				text('Read more about the '),
				text('ferry timetable', [{ type: 'link', attrs: { href: '/ferries' } }]),
				text('.'),
			),
		),
		content: [
			{ blockType: 'hero', heading: 'Where the day starts early', image: harbour.id },
			{ blockType: 'quote', text: 'You learn the tides before you learn to read.', by: mara.id },
			{ blockType: 'text', body: doc(paragraph(text('A short walk along the pier ends at the lighthouse.'))) },
		],
		seo: { title: 'A morning at the old harbour', description: 'Nets, coffee and copper light.' },
		credits: [
			{ role: 'Words', person: mara.id },
			{ role: 'Photos', person: jon.id },
		],
	});
	// a few edits, for the history
	await api('PATCH', `/api/posts/${morning.id}?publish=1`, { readingTime: 5 });
	await api('PATCH', `/api/posts/${morning.id}`, {
		title: 'A morning at the old harbour, before the boats go out',
		seo: { title: 'Morning at the harbour', description: 'Nets, coffee and copper light over the water.' },
	});

	const valleyPost = await api('POST', '/api/posts?publish=1', {
		title: 'Walking the green valley',
		cover: valley.id,
		category: 'guide',
		video: 'https://example.com/videos/valley',
		publishedOn: '2026-11-12',
		readingTime: 9,
		author: jon.id,
		body: doc(paragraph(text('Three days, two villages and one very old bridge.'))),
	});
	const winter = await api('POST', '/api/posts', {
		title: 'Winter timetable for the island ferries',
		category: 'news',
		author: mara.id,
	});
	await api('POST', '/api/posts', {
		title: 'Ten places to eat by the water',
		category: 'guide',
		video: 'https://example.com/v/food',
		author: jon.id,
	});

	const release = await api('POST', '/api/releases', { name: 'Winter season' });
	await api('POST', `/api/releases/${release.id}/items`, { collection: 'posts', id: winter.id, action: 'publish' });
	await api('POST', `/api/releases/${release.id}/items`, {
		collection: 'posts',
		id: valleyPost.id,
		action: 'unpublish',
	});
	await api('POST', `/api/releases/${release.id}/schedule`, {
		at: new Date(Date.now() + 7 * 86_400_000).toISOString(),
	});
	await api('POST', `/api/posts/${morning.id}/schedule`, {
		action: 'publish',
		at: new Date(Date.now() + 2 * 86_400_000).toISOString(),
	});

	// ---- the screenshots

	await send('Network.setCookie', { name: 'brace_session', value: token, url: cms, httpOnly: true });
	mkdirSync(out, { recursive: true });

	/** Opens a page in a colour scheme, runs `act` in it, and saves a screenshot. */
	async function shoot(name, path, scheme, act) {
		await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
		const loaded = once('Page.loadEventFired');
		await send('Page.navigate', { url: `${cms}${path}` });
		await loaded;
		await evaluate('document.fonts.ready.then(() => true)');
		// the browser keeps the scroll position when the same page is opened again
		await evaluate('window.scrollTo(0, 0)');
		await sleep(600);
		if (act) {
			await evaluate(act);
			await sleep(900);
		}
		const { data } = await send('Page.captureScreenshot', { format: 'webp', quality: 82 });
		const file = join(out, `${name}-${scheme}.webp`);
		writeFileSync(file, Buffer.from(data, 'base64'));
		console.log(`  ${file}`);
	}

	const click = (label) =>
		`[...document.querySelectorAll('button')].find((b) => b.innerText.trim() === ${JSON.stringify(label)})?.click()`;
	const scrollTo = (text) =>
		`[...document.querySelectorAll('legend, label, h2')].find((e) => e.innerText.trim().startsWith(${JSON.stringify(text)}))?.scrollIntoView({ block: 'start' })`;

	const screens = [
		['dashboard', '/'],
		['posts', '/posts'],
		['editor', `/posts/${morning.id}`],
		['blocks', `/posts/${morning.id}`, scrollTo('Page content')],
		[
			'history',
			`/posts/${morning.id}`,
			`${click('History')}; setTimeout(() => [...document.querySelectorAll('[data-slot=sheet-content] ol button')].pop()?.click(), 400)`,
		],
		['media', '/media'],
		[
			'image',
			'/media',
			`[...document.querySelectorAll('main li button')].find((b) => b.innerText.includes('harbour'))?.click()`,
		],
		['releases', `/releases/${release.id}`],
	];
	for (const [name, path, act] of screens) {
		for (const scheme of ['light', 'dark']) await shoot(name, path, scheme, act);
	}
	// right to left
	await shoot('editor-arabic', `/ar/posts/${morning.id}`, 'light');

	socket.close();
} finally {
	stop();
	await sleep(500);
	rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
