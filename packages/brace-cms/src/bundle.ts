// The runtime of a single-file build (`brace-cms build`): what the generated entry calls. It lives in the
// package, not in the entry, so it is tested and typed like the rest.
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { Config } from '../../schema/src/index.ts';
import { apiUrlOf, fromEnv, portOf } from './env.ts';
import { createCms, type Cms } from './server.ts';
import { shutdownOn } from './shutdown.ts';

/** A file of the admin that went into the bundle: its URL path, type and base64 content. */
export type EmbeddedAsset = { path: string; type: string; data: string };

const sourceTypes: Record<string, string> = {
	'.js': 'text/javascript',
	'.css': 'text/css',
	'.json': 'application/json',
	'.woff2': 'font/woff2',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.ico': 'image/x-icon',
	'.txt': 'text/plain',
	'.html': 'text/html;charset=utf-8',
};
/** The content type of an admin file; a `.br` or `.gz` copy has its original's. */
export const typeOf = (path: string) =>
	sourceTypes[path.replace(/\.(br|gz)$/, '').slice(path.replace(/\.(br|gz)$/, '').lastIndexOf('.'))] ??
	'application/octet-stream';

/**
 * Serves the embedded admin files, as adapter-node serves them from disk: an ETag with 304, files
 * under `/_app/immutable/` cached for a year, and the pre-compressed copy when the browser takes it.
 * Returns false for requests that aren't for one of them.
 */
export function assetsHandler(assets: EmbeddedAsset[]) {
	const files = new Map(
		assets.map((a) => [
			a.path,
			{
				...a,
				body: undefined as Buffer | undefined,
				etag: `"${createHash('sha1').update(a.data).digest('base64url').slice(0, 20)}"`,
			},
		]),
	);
	return (req: IncomingMessage, res: ServerResponse): boolean => {
		if (req.method !== 'GET' && req.method !== 'HEAD') return false;
		const path = (req.url ?? '/').split('?')[0];
		const plain = files.get(path);
		if (!plain) return false;
		const accepted = String(req.headers['accept-encoding'] ?? '');
		const variant =
			(/\bbr\b/.test(accepted) && files.get(`${path}.br`) && 'br') ||
			(/\bgzip\b/.test(accepted) && files.get(`${path}.gz`) && 'gz') ||
			undefined;
		const file = variant ? files.get(`${path}.${variant}`)! : plain;
		const headers: Record<string, string | number> = {
			etag: variant ? file.etag : plain.etag,
			'content-type': plain.type,
		};
		if (files.has(`${path}.br`) || files.has(`${path}.gz`)) headers.vary = 'Accept-Encoding';
		if (path.startsWith('/_app/immutable/')) headers['cache-control'] = 'public,max-age=31536000,immutable';
		if (
			String(req.headers['if-none-match'] ?? '')
				.split(/\s*,\s*/)
				.includes(headers.etag as string)
		) {
			res.writeHead(304, headers).end();
			return true;
		}
		file.body ??= Buffer.from(file.data, 'base64');
		headers['content-length'] = file.body.length;
		if (variant) headers['content-encoding'] = variant === 'br' ? 'br' : 'gzip';
		res.writeHead(200, headers);
		res.end(req.method === 'HEAD' ? undefined : file.body);
		return true;
	};
}

/** What the generated entry passes in. */
export type RunOptions = {
	config: Config;
	assets: EmbeddedAsset[];
	loadAdmin: () => Promise<{ handler: Cms['handler'] }>;
	version: string;
};

/** Starts the server of a single-file build: `node app.mjs [--port n] [--db file]`. */
export async function run({ config, assets, loadAdmin, version }: RunOptions) {
	const { values } = parseArgs({
		args: process.argv.slice(2),
		options: {
			port: { type: 'string', short: 'p' },
			host: { type: 'string' },
			db: { type: 'string' },
			help: { type: 'boolean', short: 'h' },
			version: { type: 'boolean', short: 'v' },
		},
	});
	if (values.version) return console.log(version);
	if (values.help)
		return console.log(
			'Usage: app.mjs [-p, --port <port>] [--host <address>] [--db <file>]\nThe port is $PORT or 4000; the address is $HOST or every address; the database is $CMS_DB or data/cms.db.',
		);
	const port = portOf(values.port);
	if (!Number.isInteger(port) || port <= 0) {
		console.error(`brace-cms: invalid port "${values.port || fromEnv('PORT')}"`);
		process.exit(1);
	}
	const db = resolve(values.db || fromEnv('CMS_DB') || 'data/cms.db');
	const host = values.host || fromEnv('HOST');
	const cms = await createCms({ config, db, apiUrl: apiUrlOf(fromEnv('CMS_API_URL'), port), loadAdmin, version });
	const files = assetsHandler(assets);
	const server = createServer((req, res) => {
		if (!files(req, res)) cms.handler(req, res);
	})
		.on('error', (e) => {
			console.error(`brace-cms: ${e.message}`);
			cms.close();
			process.exit(1);
		})
		.listen({ port, host }, () => {
			console.log(`brace-cms on http://${host?.includes(':') ? `[${host}]` : (host ?? 'localhost')}:${port}`);
			console.log(`  database: ${db}`);
		});
	// SIGINT and SIGTERM: finish the requests under way, then close the database
	shutdownOn(server, cms);
}
