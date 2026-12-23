import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import config from '../../../cms.config.ts';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const port = Number(process.env.PORT ?? 4000);
const dbPath = process.env.CMS_DB ?? fileURLToPath(new URL('../../../data/cms.db', import.meta.url));

const app = await createApp({ config, db: openDb(dbPath) });

serve({ fetch: app.fetch, port }, (info) => {
	console.log(`brace-cms API on http://localhost:${info.port} (database: ${dbPath})`);
});
