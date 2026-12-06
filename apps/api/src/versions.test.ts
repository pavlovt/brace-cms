import { describe, expect, it } from 'vitest';
import { openDb } from './db.ts';
import { createVersions } from './versions.ts';

const row = (db: ReturnType<typeof openDb>, kind: string, at: string) =>
	db.prepare('INSERT INTO versions (collection, entry_id, kind, author, data, created_at) VALUES (?, ?, ?, ?, ?, ?)').run('posts', 'a', kind, null, '{}', at);
const kinds = (db: ReturnType<typeof openDb>) => (db.prepare('SELECT kind FROM versions ORDER BY id').all() as { kind: string }[]).map((r) => r.kind);

describe('version history limits', () => {
	it('keeps every publish version and counts only the others toward max', () => {
		const db = openDb(':memory:');
		const versions = createVersions(db, { max: 2 });
		versions.record('posts', 'a', '{}', 'publish', null);
		for (let i = 0; i < 4; i++) versions.record('posts', 'a', '{}', 'save', null);
		versions.record('posts', 'a', '{}', 'publish', null);
		expect(kinds(db)).toEqual(['publish', 'save', 'save', 'publish']);
	});

	it('drops old versions after days, but not publish versions, and looks only once an hour', () => {
		const db = openDb(':memory:');
		const versions = createVersions(db, { days: 30 });
		const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
		row(db, 'save', old);
		row(db, 'publish', old);
		row(db, 'save', new Date().toISOString());
		versions.purge();
		expect(kinds(db)).toEqual(['publish', 'save']);
		row(db, 'save', old);
		versions.purge();
		expect(kinds(db)).toEqual(['publish', 'save', 'save']);
		versions.purge(Date.now() + 2 * 3_600_000);
		expect(kinds(db)).toEqual(['publish', 'save']);
	});
});
