import { createServer, type AddressInfo, type Server } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkSmtp, createMailer, formatMessage, sendSmtp, type Message } from './email.ts';

let server: Server | undefined;
afterEach(() => {
	server?.close();
	vi.useRealTimers();
});

/** A mail server that answers line by line and keeps what it was told. */
async function fake(refuse?: string) {
	const lines: string[] = [];
	server = createServer((socket) => {
		let data = false;
		let buffer = '';
		socket.write('220 fake\r\n');
		socket.on('data', (chunk) => {
			buffer += chunk.toString();
			let end: number;
			while ((end = buffer.indexOf('\r\n')) >= 0) {
				const line = buffer.slice(0, end);
				buffer = buffer.slice(end + 2);
				lines.push(line);
				if (data) {
					if (line === '.') {
						data = false;
						socket.write('250 stored\r\n');
					}
				} else if (refuse && line.startsWith(refuse)) socket.write('550 no such user\r\n');
				else if (line.startsWith('EHLO')) socket.write('250-fake\r\n250 AUTH PLAIN\r\n');
				else if (line.startsWith('AUTH')) socket.write('235 ok\r\n');
				else if (line === 'DATA') {
					data = true;
					socket.write('354 go on\r\n');
				} else if (line === 'QUIT') socket.end('221 bye\r\n');
				else socket.write('250 ok\r\n');
			}
		});
	});
	await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
	return { smtp: { host: '127.0.0.1', port: (server.address() as AddressInfo).port }, lines };
}

const message: Message = {
	from: 'site@example.com',
	to: ['a@example.com', 'b@example.com'],
	subject: 'Hello',
	text: 'Line one\n.\nLine two',
};

describe('SMTP', () => {
	it('logs in, names every recipient and sends the message', async () => {
		const { smtp, lines } = await fake();
		await sendSmtp({ ...smtp, user: 'me', pass: 'secret' }, message);
		const commands = lines.slice(0, 6);
		expect(commands).toEqual([
			'EHLO localhost',
			`AUTH PLAIN ${Buffer.from('\0me\0secret').toString('base64')}`,
			'MAIL FROM:<site@example.com>',
			'RCPT TO:<a@example.com>',
			'RCPT TO:<b@example.com>',
			'DATA',
		]);
		const sent = lines.slice(6, lines.indexOf('.'));
		expect(sent).toContain('To: a@example.com, b@example.com');
		expect(sent).toContain('Subject: Hello');
		const body = sent.slice(sent.indexOf('') + 1).join('');
		expect(Buffer.from(body, 'base64').toString()).toBe('Line one\r\n.\r\nLine two');
	});

	it('encodes other alphabets and refuses headers with line breaks', () => {
		const subject = 'Ново запитване от сайта — съобщение, което е доста дълго';
		const header = formatMessage({ ...message, subject })
			.split('\r\nDate:')[0]
			.split('Subject: ')[1];
		const decoded = [...header.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)]
			.map((m) => Buffer.from(m[1], 'base64').toString())
			.join('');
		expect(decoded).toBe(subject);
		expect(header.split('\r\n ').every((word) => word.length <= 75)).toBe(true);
		expect(() => formatMessage({ ...message, subject: 'x\r\nBcc: evil@example.com' })).toThrow(/line break/);
		expect(() => formatMessage({ ...message, replyTo: 'a@b\nc' })).toThrow(/line break/);
	});

	it('says what the server refused', async () => {
		const { smtp } = await fake('RCPT');
		await expect(sendSmtp(smtp, message)).rejects.toThrow(/refused the recipient a@example.com: 550 no such user/);
	});

	it('checks the settings with a login and a QUIT, and sends no message', async () => {
		const { smtp, lines } = await fake();
		await expect(checkSmtp({ ...smtp, user: 'me', pass: 'secret' })).resolves.toEqual({
			encryption: 'none',
			login: true,
		});
		await vi.waitFor(() => expect(lines).toContain('QUIT'));
		expect(lines).toEqual(['EHLO localhost', `AUTH PLAIN ${Buffer.from('\0me\0secret').toString('base64')}`, 'QUIT']);
		await expect(checkSmtp(smtp)).resolves.toEqual({ encryption: 'none', login: false });
	});

	it('says what the server refused when checking the settings', async () => {
		const { smtp, lines } = await fake('AUTH');
		await expect(checkSmtp({ ...smtp, user: 'me', pass: 'secret' })).rejects.toThrow(/refused the login: 550/);
		expect(lines.some((line) => line.startsWith('MAIL'))).toBe(false);
	});

	it('tries again, then gives up and says so', async () => {
		vi.useFakeTimers();
		const send = vi.fn(async () => {
			throw new Error('down');
		});
		const onFailure = vi.fn();
		createMailer({ from: 'site@example.com', smtp: { host: 'x' } }, { send, onFailure })(
			{ to: ['a@example.com'], subject: 's', text: 't' },
			'contact',
		);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(send).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(5 * 60_000);
		expect(send).toHaveBeenCalledTimes(3);
		expect(onFailure).toHaveBeenCalledWith(
			expect.objectContaining({ from: 'site@example.com' }),
			expect.any(Error),
			'contact',
		);
	});
});
