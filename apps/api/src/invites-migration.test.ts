import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import config from '../../../cms.config.ts';
import { createApp } from './app.ts';
import { hashToken } from './auth.ts';
import { openDb } from './db.ts';

let dir: string;
let db: ReturnType<typeof openDb> | undefined;
afterEach(() => {
	db?.close();
	db = undefined;
	rmSync(dir, { recursive: true, force: true });
});

describe('invites table migration', () => {
	it('moves the role of an invite from its own column into data', async () => {
		dir = mkdtempSync(join(tmpdir(), 'brace-invites-'));
		const path = join(dir, 'cms.db');
		// a database made before invites kept their role in `data`
		const old = openDb(path);
		old.exec(`
			DROP TABLE invites;
			CREATE TABLE invites (
				id TEXT PRIMARY KEY,
				token_hash TEXT NOT NULL UNIQUE,
				email TEXT NOT NULL,
				role TEXT NOT NULL,
				user_id TEXT REFERENCES users (id) ON DELETE CASCADE,
				created_by TEXT,
				expires_at TEXT NOT NULL,
				created_at TEXT NOT NULL
			);
		`);
		old
			.prepare(
				'INSERT INTO invites (id, token_hash, email, role, user_id, created_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
			)
			.run(
				'i1',
				hashToken('tok'),
				'ed@example.com',
				'editor',
				null,
				null,
				new Date(Date.now() + 86_400_000).toISOString(),
				new Date().toISOString(),
			);
		old.close();

		db = openDb(path);
		const columns = (db.prepare(`SELECT name FROM pragma_table_info('invites')`).all() as { name: string }[]).map(
			(c) => c.name,
		);
		expect(columns).not.toContain('role');
		expect(columns).toContain('data');
		expect(db.prepare('SELECT data FROM invites WHERE id = ?').get('i1')).toMatchObject({ data: '{"role":"editor"}' });

		const app = await createApp({ config, db });
		const res = await app.request('/api/auth/invite/tok');
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ email: 'ed@example.com', role: 'editor', reset: false });
	});
});
