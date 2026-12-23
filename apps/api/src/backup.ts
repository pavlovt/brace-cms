import { allow, allowBy, handles } from './engine.ts';
import { Controller, createToken, inject, UseGuards, Delete, Get, Post } from 'hino';
import { createReadStream, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { Worker } from 'node:worker_threads';
import type { DatabaseSync } from 'node:sqlite';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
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
 * Makes `file` empty, so that two backups can't write to one file, or says it already exists.
 * `VACUUM INTO` writes into an empty file.
 */
function claim(file: string) {
	mkdirSync(dirname(file), { recursive: true });
	try {
		writeFileSync(file, '', { flag: 'wx' });
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`${file} already exists`);
		throw e;
	}
}

/**
 * Writes a consistent copy of the database to `file` with `VACUUM INTO`, which works while the
 * server is running and writing. Refuses to overwrite a file. Removes what it wrote when it fails.
 */
export function backup(db: DatabaseSync, file: string) {
	claim(file);
	try {
		db.prepare('VACUUM INTO ?').run(file);
	} catch (e) {
		rmSync(file, { force: true });
		throw e;
	}
}

/**
 * The copy of `backupInWorker`, with a connection of its own. Plain JavaScript run from a string, so
 * that it needs no file of its own next to a bundled app.
 */
const copier = `
const { workerData } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(workerData.database);
try {
	db.exec('PRAGMA busy_timeout = 5000');
	db.prepare('VACUUM INTO ?').run(workerData.file);
} finally {
	db.close();
}`;

/** Like `backup`, in a worker thread, so that copying a big database doesn't stop the server meanwhile. */
export async function backupInWorker(db: DatabaseSync, file: string) {
	const database = db.location();
	// another connection can't see an in-memory database
	if (!database) return backup(db, file);
	claim(file);
	try {
		await new Promise<void>((resolve, reject) => {
			const worker = new Worker(copier, { eval: true, workerData: { database, file } });
			worker.once('error', reject);
			worker.once('exit', (code) =>
				code === 0 ? resolve() : reject(new Error(`the backup stopped with code ${code}`)),
			);
		});
	} catch (e) {
		rmSync(file, { force: true });
		throw e;
	}
}

/** Making, listing, downloading and deleting backups; the caller only mounts these for admins. */
export function createBackups(db: DatabaseSync, { keep = 14 }: { keep?: number | false } = {}) {
	const dir = backupDir(db);
	const routes = new Hono();

	/** A database in memory has no file to copy. */
	const available: MiddlewareHandler = async (c, next) => {
		if (!dir) return c.json({ error: 'not_available', message: 'The database is in memory' }, 404);
		await next();
	};
	routes.use('*', available);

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

	const getRoot = handles('/', (c) => c.json(list()));

	const postRoot = handles('/', async (c) => {
		const name = backupName();
		await backupInWorker(db, join(dir!, name));
		note(c, { action: 'backup.create', collection: 'backups', details: { name } });
		const made = list();
		// the oldest beyond backups.keep; the names sort by time
		if (keep !== false) {
			for (const old of made.slice(keep)) {
				try {
					rmSync(join(dir!, old.name), { force: true });
				} catch (e) {
					console.error(`brace-cms: could not remove the old backup ${old.name}:`, e);
				}
			}
		}
		return c.json(
			made.find((b) => b.name === name),
			201,
		);
	});

	/** The file of a backup named in the path; undefined for any other name, so a name can't leave the folder. */
	const fileOf = (name: string) =>
		namePattern.test(name) && existsSync(join(dir!, name)) ? join(dir!, name) : undefined;

	const deleteName = handles('/:name', (c) => {
		const name = c.req.param('name');
		const file = fileOf(name);
		if (!file) return c.json({ error: 'not_found' }, 404);
		rmSync(file);
		note(c, { action: 'backup.delete', collection: 'backups', details: { name } });
		return c.body(null, 204);
	});

	const getName = handles('/:name', (c) => {
		const name = c.req.param('name');
		const file = fileOf(name);
		if (!file) return c.json({ error: 'not_found' }, 404);
		// a backup holds every secret in the database, so who took one is logged, though it is a GET
		note(c, { action: 'backup.download', collection: 'backups', details: { name }, always: true });
		return c.body(Readable.toWeb(createReadStream(file)) as ReadableStream, 200, {
			'content-type': 'application/vnd.sqlite3',
			'content-disposition': `attachment; filename="${name}"`,
		});
	});

	routes.get('/', getRoot);
	routes.post('/', postRoot);
	routes.delete('/:name', deleteName);
	routes.get('/:name', getName);
	const handlers = { getRoot, postRoot, deleteName, getName };

	return { routes, handlers, available };
}

export const BACKUPS = createToken<ReturnType<typeof createBackups>>('backups');

@Controller('api/backups')
@UseGuards(
	allow('admins'),
	allowBy(BACKUPS, (backups) => backups.available),
)
export class BackupsController {
	private handlers = inject(BACKUPS).handlers;

	@Get()
	getRoot(_: unknown, c: Context) {
		return this.handlers.getRoot(c);
	}

	@Post()
	postRoot(_: unknown, c: Context) {
		return this.handlers.postRoot(c);
	}

	@Delete(':name')
	deleteName(_: unknown, c: Context) {
		return this.handlers.deleteName(c);
	}

	@Get(':name')
	getName(_: unknown, c: Context) {
		return this.handlers.getName(c);
	}
}
