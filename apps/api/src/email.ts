// Email over SMTP: only what sending a short plain-text message through a provider needs, so that
// brace-cms needs no dependency for it.
import { randomUUID } from 'node:crypto';
import { connect as connectTcp, isIP, type Socket } from 'node:net';
import { connect as connectTls } from 'node:tls';
import type { EmailConfig } from '@brace-cms/schema';

export type Message = { from: string; to: string[]; subject: string; text: string; replyTo?: string };
export type SendEmail = (smtp: EmailConfig['smtp'], message: Message) => Promise<void>;

const timeoutMs = 20_000;

/** A header value; a line break would let it add headers of its own. */
function header(value: string) {
	if (/[\r\n]/.test(value)) throw new Error('an email header has a line break');
	return value;
}

/** Text outside ASCII in a header, as encoded words short enough for a line (RFC 2047). */
function encoded(value: string) {
	header(value);
	if (/^[\x20-\x7e]*$/.test(value)) return value;
	const words: string[] = [];
	let chunk = '';
	for (const character of value) {
		// 45 bytes become 60 characters of base64, within the 75 a word may have
		if (Buffer.byteLength(chunk + character) > 45) {
			words.push(chunk);
			chunk = '';
		}
		chunk += character;
	}
	words.push(chunk);
	return words.map((word) => `=?UTF-8?B?${Buffer.from(word).toString('base64')}?=`).join('\r\n ');
}

/** The message as SMTP's DATA takes it. */
export function formatMessage({ from, to, subject, text, replyTo }: Message) {
	const headers = [
		`From: ${header(from)}`,
		`To: ${to.map(header).join(', ')}`,
		...(replyTo ? [`Reply-To: ${header(replyTo)}`] : []),
		`Subject: ${encoded(subject)}`,
		`Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
		`Message-ID: <${randomUUID()}@${from.slice(from.indexOf('@') + 1)}>`,
		'MIME-Version: 1.0',
		'Content-Type: text/plain; charset=utf-8',
		'Content-Transfer-Encoding: base64',
	];
	// base64 has no line starting with a dot, so nothing in the body can end the data early
	const body = Buffer.from(text.replace(/\r?\n/g, '\r\n'))
		.toString('base64')
		.replace(/.{1,76}/g, '$&\r\n');
	return `${headers.join('\r\n')}\r\n\r\n${body}`;
}

/** Reads the server's replies, which may span lines: `250-first`, then `250 last`. */
function replies(socket: Socket) {
	let buffer = '';
	let lines: string[] = [];
	const done: { code: number; text: string }[] = [];
	let wake: (() => void) | undefined;
	let failure: Error | undefined;
	const onData = (data: Buffer) => {
		buffer += data.toString('utf8');
		let end: number;
		while ((end = buffer.indexOf('\n')) >= 0) {
			const line = buffer.slice(0, end).replace(/\r$/, '');
			buffer = buffer.slice(end + 1);
			lines.push(line);
			if (/^\d{3}( |$)/.test(line)) {
				done.push({ code: Number(line.slice(0, 3)), text: lines.join('\n') });
				lines = [];
			}
		}
		wake?.();
	};
	const onEnd = (error?: Error) => {
		failure ??= error ?? new Error('the mail server closed the connection');
		wake?.();
	};
	const onClose = () => onEnd();
	socket.on('data', onData).on('error', onEnd).on('close', onClose);
	return {
		next: async () => {
			while (!done.length) {
				if (failure) throw failure;
				await new Promise<void>((resolve) => (wake = resolve));
			}
			return done.shift()!;
		},
		/** For STARTTLS, which goes on over a socket of its own. */
		detach: () => void socket.off('data', onData).off('close', onClose),
	};
}

const open = (socket: Socket, event: 'connect' | 'secureConnect') =>
	new Promise<Socket>((resolve, reject) => {
		socket.setTimeout(timeoutMs, () => socket.destroy(new Error('the mail server took too long to answer')));
		socket.once('error', reject).once(event, () => {
			socket.off('error', reject);
			resolve(socket);
		});
	});

/** How a mail server connection turned out: how it is encrypted, and whether a login was made. */
export type SmtpSession = { encryption: 'tls' | 'starttls' | 'none'; login: boolean };

/**
 * Connects, greets and logs in as the config says, then lets `use` go on with the commands. The connection is
 * encrypted before the password goes over it: TLS from the start with `secure`, else STARTTLS. Only a server on
 * this computer may do without.
 */
async function converse(
	smtp: EmailConfig['smtp'],
	use: (talk: {
		command: (line: string, what: string, ...codes: number[]) => Promise<string>;
		quit: () => void;
	}) => Promise<void>,
): Promise<SmtpSession> {
	const secure = smtp.secure ?? smtp.port === 465;
	const port = smtp.port ?? (secure ? 465 : 587);
	const local = smtp.host === 'localhost' || smtp.host === '127.0.0.1' || smtp.host === '::1';
	const servername = isIP(smtp.host) ? undefined : smtp.host;
	let socket = secure
		? await open(connectTls({ host: smtp.host, port, servername }), 'secureConnect')
		: await open(connectTcp({ host: smtp.host, port }), 'connect');
	let reader = replies(socket);
	try {
		const expect = async (what: string, ...codes: number[]) => {
			const reply = await reader.next();
			if (!codes.includes(reply.code)) throw new Error(`the mail server refused ${what}: ${reply.text}`);
			return reply.text;
		};
		const command = (line: string, what: string, ...codes: number[]) => {
			socket.write(`${line}\r\n`);
			return expect(what, ...codes);
		};
		let encryption: SmtpSession['encryption'] = secure ? 'tls' : 'none';
		await expect('the connection', 220);
		let offered = await command('EHLO localhost', 'EHLO', 250);
		if (!secure) {
			if (/^250[ -]STARTTLS\b/im.test(offered)) {
				await command('STARTTLS', 'STARTTLS', 220);
				reader.detach();
				socket = await open(connectTls({ socket, servername }), 'secureConnect');
				reader = replies(socket);
				offered = await command('EHLO localhost', 'EHLO', 250);
				encryption = 'starttls';
			} else if (!local)
				throw new Error('the mail server offers no STARTTLS, and the connection would not be encrypted');
		}
		if (smtp.user) {
			const login = Buffer.from(`\0${smtp.user}\0${smtp.pass ?? ''}`).toString('base64');
			await command(`AUTH PLAIN ${login}`, 'the login', 235);
		}
		await use({ command, quit: () => void socket.write('QUIT\r\n') });
		return { encryption, login: !!smtp.user };
	} finally {
		socket.end();
	}
}

/** Sends one message. */
export const sendSmtp: SendEmail = async (smtp, message) => {
	await converse(smtp, async ({ command, quit }) => {
		await command(`MAIL FROM:<${header(message.from)}>`, 'the sender', 250);
		for (const to of message.to) await command(`RCPT TO:<${header(to)}>`, `the recipient ${to}`, 250, 251);
		await command('DATA', 'DATA', 354);
		await command(`${formatMessage(message)}.`, 'the message', 250);
		// the message is accepted by now, so a server that hangs up here has still got it
		quit();
	});
};

/**
 * Checks the mail settings without sending anything: connects, greets, encrypts and logs in as `sendSmtp` does,
 * then says QUIT. Resolves with how the connection was encrypted and whether it logged in; rejects with the
 * reason, which never holds the password.
 */
export const checkSmtp = (smtp: EmailConfig['smtp']): Promise<SmtpSession> =>
	converse(smtp, async ({ quit }) => quit());

/** Waits before the 2nd and 3rd tries. */
const retryDelaysMs = [60_000, 5 * 60_000];

/**
 * Sends in the background, trying again later when it fails. The retries are only in memory, so a
 * form that stores nothing writes nothing; a restart loses them.
 */
export function createMailer(
	config: EmailConfig | undefined,
	{
		send = sendSmtp,
		onFailure,
		from,
	}: {
		send?: SendEmail;
		onFailure: (message: Message, error: Error, about: string) => void;
		/** The "from" address the admin set, which takes the place of `config.from`; read at each send. */
		from?: () => string | undefined;
	},
) {
	return (message: Omit<Message, 'from'>, about: string) => {
		if (!config) return;
		const whole = { from: from?.() ?? config.from, ...message };
		const attempt = async (tried: number): Promise<void> => {
			try {
				await send(config.smtp, whole);
			} catch (e) {
				const wait = retryDelaysMs[tried];
				if (wait === undefined) return onFailure(whole, e as Error, about);
				setTimeout(() => void attempt(tried + 1), wait).unref();
			}
		};
		void attempt(0);
	};
}
