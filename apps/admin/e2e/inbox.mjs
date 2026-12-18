// What brace-cms sends out during the end-to-end tests, kept in memory for the tests to read: email
// over SMTP, answered as JSON at GET /, and webhooks posted to /hook, answered at GET /hooks. A
// webhook to /hook/fail gets a 500. It is also the AI provider of the config (ai.spec.ts): an
// OpenAI-compatible POST /ai/chat/completions with answers that depend only on the question, and the
// questions it was asked at GET /ai/requests.
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';

const smtpPort = Number(process.env.E2E_SMTP_PORT ?? 4525);
const httpPort = Number(process.env.E2E_MAIL_PORT ?? 4526);

/** @type {{ to: string[]; from: string; subject: string; text: string }[]} */
const messages = [];

/** The recipients, subject and text of a message as brace-cms writes it: one base64 text part. */
function parse(raw, to) {
	const split = raw.indexOf('\r\n\r\n');
	const head = raw.slice(0, split).replace(/\r\n[ \t]+/g, ' ');
	const header = (name) => head.match(new RegExp(`^${name}: (.*)$`, 'mi'))?.[1] ?? '';
	// the subject may be an encoded word: =?utf-8?B?...?=
	const subject = header('Subject').replace(/=\?utf-8\?B\?([^?]*)\?=/gi, (_, b64) =>
		Buffer.from(b64, 'base64').toString('utf8'),
	);
	const body = raw.slice(split + 4).replace(/\r\n/g, '');
	const text = /base64/i.test(header('Content-Transfer-Encoding'))
		? Buffer.from(body, 'base64').toString('utf8')
		: body;
	return { to, from: header('From'), subject, text };
}

createServer((socket) => {
	let buffer = '';
	let data = null;
	let to = [];
	socket.write('220 e2e mail\r\n');
	socket.on('error', () => {});
	socket.on('data', (chunk) => {
		buffer += chunk.toString('utf8');
		let end;
		while ((end = buffer.indexOf('\r\n')) >= 0) {
			const line = buffer.slice(0, end);
			buffer = buffer.slice(end + 2);
			if (data !== null) {
				if (line === '.') {
					messages.push(parse(data.join('\r\n'), to));
					data = null;
					to = [];
					socket.write('250 stored\r\n');
				} else data.push(line.startsWith('..') ? line.slice(1) : line);
			} else if (/^EHLO/i.test(line)) socket.write('250 e2e\r\n');
			else if (/^RCPT TO:/i.test(line)) {
				to.push(line.replace(/^RCPT TO:\s*<?([^>]*)>?.*$/i, '$1').toLowerCase());
				socket.write('250 ok\r\n');
			} else if (/^DATA/i.test(line)) {
				data = [];
				socket.write('354 go on\r\n');
			} else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n');
			else socket.write('250 ok\r\n');
		}
	});
}).listen(smtpPort, '127.0.0.1');

/** @type {{ path: string; headers: Record<string, unknown>; body: string }[]} */
const hooks = [];

// What the fake model was asked: the header with a key (there is none), the answer's name, the instructions and the text.
/** @type {{ authorization: string | null; schema: string; fields: string[]; system: string; user: string; image: boolean }[]} */
const aiCalls = [];

/** A value for one property of the schema of the question, the same every time. */
function aiValue(name, property) {
	const type = Array.isArray(property.type) ? property.type.find((t) => t !== 'null') : property.type;
	if (Array.isArray(property.enum)) return property.enum.find((value) => value !== null);
	if (type === 'array') return [`AI ${name} one`, `AI ${name} two`];
	if (type === 'number') return 42;
	if (type === 'boolean') return true;
	if (/YYYY-MM-DD/.test(property.description ?? '')) return '2026-01-15';
	return `AI ${name}`;
}

/** The answer to a question; [slow], [busy] and [broken] in the text of the entry or the request change how it goes. */
function aiAnswer(call, schema) {
	if (call.schema === 'seo') return { title: 'AI suggested title', description: 'AI suggested description' };
	if (call.schema === 'alt') {
		const code = /language with the code "([^"]+)"/.exec(call.system)?.[1];
		return { alt: `A red square from the fake AI${code ? ` (${code})` : ''}` };
	}
	const properties = schema?.properties ?? {};
	const answer = Object.fromEntries(
		Object.entries(properties).map(([name, property]) => [name, aiValue(name, property)]),
	);
	// a number below its minimum is left out of the draft and listed as one the AI couldn't fill
	if (/\[invalid number\]/.test(call.user) && 'readingTime' in answer) answer.readingTime = -5;
	return answer;
}

createHttpServer((req, res) => {
	if (req.method === 'POST' && req.url === '/ai/chat/completions') {
		let body = '';
		req.on('data', (chunk) => (body += chunk));
		req.on('end', async () => {
			const asked = JSON.parse(body);
			const [system, user] = asked.messages;
			const image = Array.isArray(user.content);
			const call = {
				authorization: req.headers.authorization ?? null,
				schema: asked.response_format?.json_schema?.name ?? '',
				// the properties of the answer asked for, which are the fields of a draft
				fields: Object.keys(asked.response_format?.json_schema?.schema?.properties ?? {}),
				system: system.content,
				user: image ? user.content.find((part) => part.type === 'text').text : user.content,
				image,
			};
			aiCalls.push(call);
			if (call.user.includes('[slow]')) await new Promise((done) => setTimeout(done, 1500));
			res.setHeader('content-type', 'application/json');
			if (call.user.includes('[busy]')) {
				res.statusCode = 429;
				res.end(JSON.stringify({ error: { message: 'rate limited' } }));
				return;
			}
			const content = call.user.includes('[broken]')
				? 'not json'
				: JSON.stringify(aiAnswer(call, asked.response_format?.json_schema?.schema));
			res.end(
				JSON.stringify({
					choices: [{ finish_reason: 'stop', message: { content } }],
					usage: { prompt_tokens: 11, completion_tokens: 7 },
				}),
			);
		});
		return;
	}
	if (req.method === 'GET' && req.url === '/ai/requests') {
		res.setHeader('content-type', 'application/json');
		res.end(JSON.stringify(aiCalls));
		return;
	}
	if (req.method === 'POST' && req.url?.startsWith('/hook')) {
		let body = '';
		req.on('data', (chunk) => (body += chunk));
		req.on('end', () => {
			hooks.push({ path: req.url, headers: req.headers, body });
			res.statusCode = req.url === '/hook/fail' ? 500 : 200;
			res.end();
		});
		return;
	}
	res.setHeader('content-type', 'application/json');
	res.end(JSON.stringify(req.url === '/hooks' ? hooks : messages));
}).listen(httpPort, '127.0.0.1', () =>
	console.log(`e2e inbox: smtp://127.0.0.1:${smtpPort}, read at http://127.0.0.1:${httpPort}`),
);
