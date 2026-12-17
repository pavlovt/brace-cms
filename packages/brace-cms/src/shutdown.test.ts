import { Agent, createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { shutdownOn } from './shutdown.ts';

/** A server that answers `/slow` when `release` is called, and `/` at once. */
async function listen() {
	const releases: (() => void)[] = [];
	const server: Server = createServer((req, res) => {
		if (req.url === '/slow') releases.push(() => res.end('late'));
		else res.end('ok');
	});
	await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
	return {
		server,
		url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		release: () => releases.splice(0).forEach((r) => r()),
	};
}

describe('shutting down', () => {
	it('lets a request under way finish, then closes the cms and exits', async () => {
		const { server, url, release } = await listen();
		const events: string[] = [];
		const cms = { close: vi.fn(() => void events.push('closed')) };
		const exit = vi.fn((code: number) => void events.push(`exit ${code}`));
		const stop = shutdownOn(server, cms, { signals: [], exit });
		const answer = fetch(`${url}/slow`).then((r) => r.text());
		await vi.waitFor(() => expect(server.listening).toBe(true));
		await new Promise((r) => setTimeout(r, 50));
		const stopped = stop();
		await new Promise((r) => setTimeout(r, 50));
		// the request is still running, so nothing is closed yet
		expect(cms.close).not.toHaveBeenCalled();
		release();
		expect(await answer).toBe('late');
		await stopped;
		expect(events).toEqual(['closed', 'exit 0']);
		// no new connections
		await expect(fetch(`${url}/`)).rejects.toThrow();
	});

	it('ends a connection that is still open after the time it was given, then closes the cms', async () => {
		const { server, url } = await listen();
		const cms = { close: vi.fn() };
		const exit = vi.fn();
		const stop = shutdownOn(server, cms, { signals: [], graceMs: 100, exit });
		const hung = fetch(`${url}/slow`).then(
			() => 'answered',
			() => 'cut off',
		);
		await new Promise((r) => setTimeout(r, 50));
		const started = Date.now();
		await stop();
		expect(Date.now() - started).toBeGreaterThanOrEqual(80);
		expect(await hung).toBe('cut off');
		expect(cms.close).toHaveBeenCalledOnce();
		expect(exit).toHaveBeenCalledWith(0);
	});

	it('does not wait for an idle keep-alive connection', async () => {
		const { server, url } = await listen();
		const cms = { close: vi.fn() };
		const stop = shutdownOn(server, cms, { signals: [], graceMs: 5_000, exit: vi.fn() });
		// a keep-alive connection that has finished its request
		await new Promise<void>((done) => {
			const req = request(`${url}/`, { agent: new Agent({ keepAlive: true }) }, (res) => res.resume().on('end', done));
			req.end();
		});
		const started = Date.now();
		await stop();
		expect(Date.now() - started).toBeLessThan(2_000);
		expect(cms.close).toHaveBeenCalledOnce();
	});

	it('runs once when it is asked twice, and exits 1 when closing fails', async () => {
		const { server } = await listen();
		const cms = {
			close: vi.fn(() => {
				throw new Error('boom');
			}),
		};
		const exit = vi.fn();
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const stop = shutdownOn(server, cms, { signals: [], exit });
		await Promise.all([stop(), stop()]);
		expect(cms.close).toHaveBeenCalledOnce();
		expect(exit).toHaveBeenCalledExactlyOnceWith(1);
		error.mockRestore();
	});
});
