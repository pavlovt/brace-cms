// Stopping the server on SIGINT and SIGTERM, for `brace-cms start` and a single-file build.
import type { Server } from 'node:http';

export type ShutdownOptions = {
	/** How long requests under way may take before they are cut off. Default: 10 s. */
	graceMs?: number;
	/** The signals to stop on. Default: SIGINT and SIGTERM. */
	signals?: NodeJS.Signals[];
	exit?: (code: number) => void;
};

/**
 * On a signal: stop taking connections, let the requests under way finish for up to `graceMs`, end what is still
 * open, then close the cms (its timers and the database, which checkpoints the write-ahead log) and exit.
 * Returns what a signal calls, which tests can call too. Asking again while it runs changes nothing.
 */
export function shutdownOn(
	server: Server,
	cms: { close: () => void | Promise<void> },
	{ graceMs = 10_000, signals = ['SIGINT', 'SIGTERM'], exit = (code) => process.exit(code) }: ShutdownOptions = {},
) {
	let stopping: Promise<void> | undefined;
	const stop = () =>
		(stopping ??= new Promise<void>((done) => {
			console.log('brace-cms: stopping');
			const cut = setTimeout(() => server.closeAllConnections(), graceMs);
			cut.unref();
			// called when the last connection has ended; also when the server wasn't listening
			server.close(() => {
				clearTimeout(cut);
				done();
			});
			// keep-alive connections that wait for a next request would hold it up
			server.closeIdleConnections();
		}).then(async () => {
			let code = 0;
			try {
				await cms.close();
			} catch (e) {
				console.error(`brace-cms: ${(e as Error).message}`);
				code = 1;
			}
			exit(code);
		}));
	for (const signal of signals) process.on(signal, stop);
	return stop;
}
