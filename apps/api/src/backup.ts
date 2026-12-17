import { createReadStream, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import type { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { note } from './audit.ts';

/** Names the admin can make and download; anything else is refused, so a name can't leave the folder. */
const namePattern = /^brace-[0-9TZ-]+\.db$/;

export const backupName = (date = new Date()) => `brace-${date.toISOString().replace(/[:.]/g, '-')}.db`;

/** The folder for backups: `backups` next to the database file. Undefined for an in-memory database. */
export function backupDir(db: DatabaseSync): string | undefined {
	const path = db.location();
	return path ? join(dirname(path), 'backups') : undefined;
}

/**
 * Writes a consistent copy of the database to `file` with `VACUUM INTO`, which works while the
 * server is running and writing. Refuses to overwrite a file.
 */
export function backup(db: DatabaseSync, file: string) {
	if (existsSync(file)) throw new Error(`${file} already exists`);
	mkdirSync(dirname(file), { recursive: true });
	db.prepare('VACUUM INTO ?').run(file);
}

/** Making, listing and downloading backups; the caller only mounts these for logged-in users. */
export function createBackups(db: DatabaseSync) {
	const dir = backupDir(db);
	const routes = new Hono();

	routes.use('*', async (c, next) => {
		if (!dir) return c.json({ error: 'not_available', message: 'The database is in memory' }, 404);
		await next();
	});

	const list = () =>
		existsSync(dir!)
			? readdirSync(dir!)
					.filter((name) => namePattern.test(name))
					.map((name) => {
						const stat = statSync(join(dir!, name));
						return { name, size: stat.size, createdAt: stat.mtime.toISOString() };
					})
					.sort((a, b) => b.name.localeCompare(a.name))
			: [];

	routes.get('/', (c) => c.json(list()));

	routes.post('/', (c) => {
		const name = backupName();
		backup(db, join(dir!, name));
		note(c, { action: 'backup.create', collection: 'backups', details: { name } });
		return c.json(list().find((b) => b.name === name), 201);
	});

	routes.get('/:name', (c) => {
		const name = c.req.param('name');
		const file = join(dir!, name);
		if (!namePattern.test(name) || !existsSync(file)) return c.json({ error: 'not_found' }, 404);
		// a backup holds every secret in the database, so who took one is logged, though it is a GET
		note(c, { action: 'backup.download', collection: 'backups', details: { name }, always: true });
		return c.body(Readable.toWeb(createReadStream(file)) as ReadableStream, 200, {
			'content-type': 'application/vnd.sqlite3',
			'content-disposition': `attachment; filename="${name}"`,
		});
	});

	return { routes };
}
