// What brace-cms sends out during the end-to-end tests, kept in memory for the tests to read: email
// over SMTP, answered as JSON at GET /, and webhooks posted to /hook, answered at GET /hooks. A
// webhook to /hook/fail gets a 500.
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';

const smtpPort = Number(process.env.E2E_SMTP_PORT ?? 4525);
const httpPort = Number(process.env.E2E_MAIL_PORT ?? 4526);

/** @type {{ to: string[]; subject: string; text: string }[]} */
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
	return { to, subject, text };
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

createHttpServer((req, res) => {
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
