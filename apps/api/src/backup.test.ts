import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineConfig, type Config } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const collections: Config['collections'] = [{ slug: 'posts', fields: [{ name: 'title', type: 'text' }] }];
const admin = { email: 'admin@example.com', password: 'correct horse' };

let dir: string;
let db: DatabaseSync;
let app: Awaited<ReturnType<typeof createApp>>;
let token: string;

const send = (method: string, path: string, auth = token) =>
	app.request(path, { method, headers: auth ? { authorization: `Bearer ${auth}` } : {} });
const start = async (backups?: Config['backups']) => {
	app = await createApp({ config: defineConfig({ collections, backups }), db });
	token = '';
	token = (
		(await (
			await app.request('/api/auth/setup', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(admin),
			})
		).json()) as { token: string }
	).token;
};
const names = () => readdirSync(join(dir, 'backups')).sort();
/** Backups made earlier, a day apart: only their names matter. */
const older = (count: number) => {
	mkdirSync(join(dir, 'backups'), { recursive: true });
	const made = Array.from(
		{ length: count },
		(_, i) => `brace-2020-01-${String(i + 1).padStart(2, '0')}T00-00-00-000Z.db`,
	);
	for (const name of made) writeFileSync(join(dir, 'backups', name), 'old');
	return made;
};

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'brace-cms-'));
	db = openDb(join(dir, 'cms.db'));
});
afterEach(() => {
	db.close();
	rmSync(dir, { recursive: true, force: true });
});

describe('making a backup', () => {
	// writing 160 MB and copying it can take longer than the default 5 s on a busy disk; what counts is `gap` below
	it('copies the database without holding up the server', { timeout: 60_000 }, async () => {
		await start();
		// enough data that copying it takes a while
		db.exec('CREATE TABLE filler (b BLOB)');
		db.exec(
			'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 160) INSERT INTO filler SELECT randomblob(1000000) FROM n',
		);
		let last = performance.now();
		let gap = 0;
		const ticks = setInterval(() => {
			const now = performance.now();
			gap = Math.max(gap, now - last);
			last = now;
		}, 2);
		const began = performance.now();
		const res = await send('POST', '/api/backups');
		const took = performance.now() - began;
		clearInterval(ticks);
		gap = Math.max(gap, performance.now() - last);
		expect(res.status).toBe(201);
		expect(took).toBeGreaterThan(100);
		// the timers kept running while the copy was made
		expect(gap).toBeLessThan(took / 2);
		const { name } = (await res.json()) as { name: string };
		const copy = new DatabaseSync(join(dir, 'backups', name));
		expect(copy.prepare('SELECT count(*) AS n FROM filler').get()).toEqual({ n: 160 });
		copy.close();
	});

	it('reports a failed copy and leaves no file behind', async () => {
		await start();
		// a folder where the backups would go can't be written into
		writeFileSync(join(dir, 'backups'), 'not a folder');
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const res = await send('POST', '/api/backups');
		vi.restoreAllMocks();
		expect(res.status).toBe(500);
		expect(readdirSync(dir).filter((name) => name.startsWith('brace-'))).toEqual([]);
	});
});

describe('deleting a backup', () => {
	it('deletes one, for admins only, and logs who did', async () => {
		await start();
		const [first, second] = older(2);
		expect((await send('DELETE', `/api/backups/${first}`)).status).toBe(204);
		expect(names()).toEqual([second]);
		expect((await send('DELETE', `/api/backups/${first}`)).status).toBe(404);
		const deleted = ((await (await send('GET', '/api/audit?action=backup.delete')).json()) as { docs: unknown[] }).docs;
		expect(deleted).toEqual([
			expect.objectContaining({ action: 'backup.delete', collection: 'backups', details: { name: first } }),
		]);

		// nothing but a backup can be named
		expect((await send('DELETE', '/api/backups/..%2Fcms.db')).status).toBe(404);
		expect((await send('DELETE', '/api/backups/cms.db')).status).toBe(404);
		expect(existsSync(join(dir, 'cms.db'))).toBe(true);

		const { key } = (await (
			await app.request('/api/keys', {
				method: 'POST',
				headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
				body: JSON.stringify({ name: 'k', access: 'write' }),
			})
		).json()) as { key: string };
		expect((await send('DELETE', `/api/backups/${second}`, key)).status).toBe(403);
		expect((await send('DELETE', `/api/backups/${second}`, '')).status).toBe(401);
		expect(names()).toEqual([second]);
	});
});

describe('backups.keep', () => {
	it('keeps the newest 14 by default', async () => {
		await start();
		const made = older(15);
		const res = await send('POST', '/api/backups');
		const { name } = (await res.json()) as { name: string };
		expect(names()).toEqual([...made.slice(2), name]);
	});

	it('keeps as many as it says, and only removes backups', async () => {
		await start({ keep: 2 });
		const made = older(3);
		writeFileSync(join(dir, 'backups', 'mine.db'), 'kept');
		const { name } = (await (await send('POST', '/api/backups')).json()) as { name: string };
		expect(names()).toEqual([made[2], name, 'mine.db']);
	});

	it('keeps all with false', async () => {
		await start({ keep: false });
		const made = older(20);
		const { name } = (await (await send('POST', '/api/backups')).json()) as { name: string };
		expect(names()).toEqual([...made, name]);
	});
});
