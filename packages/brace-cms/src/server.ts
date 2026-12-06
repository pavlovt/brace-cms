// brace-cms inside an app of your own: the API and the admin as a Node request handler. Apart from
// the package's main entry, so that a cms.config.ts doesn't load SQLite and the API.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { getRequestListener } from '@hono/node-server';
import type { Hono } from 'hono';
import { createApp, defaultMaxSize, openDb } from '@brace-cms/api';
import { defineConfig, type Config } from '../../schema/src/index.ts';

export type CmsOptions = {
	config: Config;
	/** The SQLite file. Default: $CMS_DB or data/cms.db. */
	db?: string;
	/** Where uploads are stored. Default: `uploads` next to the database file. */
	uploadsDir?: string;
	/** Serve the admin too. Default: true. One admin can run in a process. */
	admin?: boolean;
	/** Where the admin reaches this server, such as http://127.0.0.1:3000. Default: $CMS_API_URL, or port $PORT or 4000. */
	apiUrl?: string;
	/** The cms.schema.json that admins may change in the admin, as `brace-cms dev` does. Never in production. */
	schemaFile?: string;
	/** Loads the admin's request handler. Default: the admin next to this package; a single-file build bundles its own. */
	loadAdmin?: () => Promise<{ handler: Cms['handler'] }>;
};

export type Cms = {
	/** The API as a Hono app, with its routes under /api and /uploads. */
	app: Hono;
	/** The API and the admin, for node:http, Express and the like. It serves from the root path. */
	handler: (req: IncomingMessage, res: ServerResponse, next?: () => void) => void;
	close: () => void;
};

const apiHandler = Symbol.for('brace-cms.api');

export async function createCms({ config, db: file, uploadsDir, admin = true, apiUrl, schemaFile, loadAdmin }: CmsOptions): Promise<Cms> {
	const checked = defineConfig(config);
	const path = file ?? process.env.CMS_DB ?? 'data/cms.db';
	const db = openDb(path === ':memory:' ? path : resolve(path), checked.database);
	const app = createApp({ config: checked, db, uploadsDir, schemaFile });
	const api = getRequestListener(app.fetch);

	let pages: ((req: IncomingMessage, res: ServerResponse) => void) | undefined;
	if (admin) {
		// the admin's server-side code calls the API's handler in process; the address is only for building URLs,
		// and for a call that finds no handler
		(globalThis as Record<symbol, unknown>)[apiHandler] = (req: Request) => app.fetch(req, { braceAdmin: true });
		process.env.CMS_API_URL = apiUrl ?? process.env.CMS_API_URL ?? `http://127.0.0.1:${process.env.PORT ?? 4000}`;
		// adapter-node assumes https unless ORIGIN is set, which fails its check on form posts.
		// Take the origin from the request's Host header, and from X-Forwarded-Proto when a TLS
		// proxy sits in front.
		process.env.PROTOCOL_HEADER ??= 'x-forwarded-proto';
		process.env.HOST_HEADER ??= 'host';
		// the admin passes uploads on to the API, so it must accept bodies as large as the API does
		process.env.BODY_SIZE_LIMIT ??= String((checked.media?.maxSize ?? defaultMaxSize) + 1024 * 1024);
		// loaded only now, since adapter-node reads those variables when it loads
		({ handler: pages } = (await (loadAdmin?.() ?? import(new URL('./admin/handler.js', import.meta.url).href))) as { handler: typeof pages & {} });
	}

	return {
		app: app as unknown as Hono,
		handler(req, res, next) {
			const url = req.url ?? '/';
			if (url === '/api' || url.startsWith('/api/') || url.startsWith('/api?') || url.startsWith('/uploads/')) {
				api(req, res);
			} else if (pages) {
				req.headers['x-forwarded-proto'] ??= 'http';
				pages(req, res);
			} else if (next) next();
			else res.writeHead(404).end();
		},
		close() {
			delete (globalThis as Record<symbol, unknown>)[apiHandler];
			db.close();
		},
	};
}
