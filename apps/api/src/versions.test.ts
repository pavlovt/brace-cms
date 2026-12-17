import { describe, expect, it, vi } from 'vitest';
import { openDb } from './db.ts';
import { createVersions } from './versions.ts';

const row = (db: ReturnType<typeof openDb>, kind: string, at: string) =>
	db
		.prepare('INSERT INTO versions (collection, entry_id, kind, author, data, created_at) VALUES (?, ?, ?, ?, ?, ?)')
		.run('posts', 'a', kind, null, '{}', at);
const kinds = (db: ReturnType<typeof openDb>) =>
	(db.prepare('SELECT kind FROM versions ORDER BY id').all() as { kind: string }[]).map((r) => r.kind);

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

describe('retention of publish versions', () => {
	const count = (db: ReturnType<typeof openDb>, entry: string) =>
		(
			db.prepare("SELECT COUNT(*) AS n FROM versions WHERE entry_id = ? AND kind = 'publish'").get(entry) as {
				n: number;
			}
		).n;

	it('keeps the newest 50 publish versions of an entry by default, and only of that entry', () => {
		const db = openDb(':memory:');
		const versions = createVersions(db);
		versions.record('posts', 'other', '{}', 'publish', null);
		for (let i = 0; i < 60; i++) versions.record('posts', 'a', String(JSON.stringify({ i })), 'publish', null);
		expect(count(db, 'a')).toBe(50);
		expect(count(db, 'other')).toBe(1);
		const oldest = db.prepare("SELECT data FROM versions WHERE entry_id = 'a' ORDER BY id LIMIT 1").get() as {
			data: string;
		};
		expect(JSON.parse(oldest.data)).toEqual({ i: 10 });
	});

	it('follows keepPublished, and keeps them all with false', () => {
		const db = openDb(':memory:');
		const few = createVersions(db, { keepPublished: 3 });
		for (let i = 0; i < 5; i++) few.record('posts', 'a', '{}', 'publish', null);
		expect(count(db, 'a')).toBe(3);
		const all = createVersions(db, { keepPublished: false });
		for (let i = 0; i < 60; i++) all.record('posts', 'b', '{}', 'publish', null);
		expect(count(db, 'b')).toBe(60);
	});

	it('leaves versions of other kinds out of the count', () => {
		const db = openDb(':memory:');
		const versions = createVersions(db, { keepPublished: 2 });
		for (let i = 0; i < 3; i++) {
			versions.record('posts', 'a', '{}', 'save', null);
			versions.record('posts', 'a', '{}', 'publish', null);
		}
		expect(kinds(db).filter((k) => k === 'publish')).toHaveLength(2);
		expect(kinds(db).filter((k) => k === 'save')).toHaveLength(3);
	});
});

describe('the autosave window', () => {
	it('starts at the first autosave of a run, so a long run can not slide for hours', () => {
		const db = openDb(':memory:');
		const versions = createVersions(db);
		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date('2026-01-01T10:00:00Z'));
			// an autosave every 4 minutes for 2 hours
			for (let minute = 0; minute <= 120; minute += 4) {
				vi.setSystemTime(new Date(Date.parse('2026-01-01T10:00:00Z') + minute * 60_000));
				versions.record('posts', 'a', JSON.stringify({ minute }), 'autosave', 'ann');
			}
		} finally {
			vi.useRealTimers();
		}
		// one version per 10 minutes at most, so a dozen or so, not a single one
		expect(kinds(db).length).toBeGreaterThanOrEqual(10);
	});

	it('still squashes autosaves inside the window into the first, keeping its time', () => {
		const db = openDb(':memory:');
		const versions = createVersions(db);
		versions.record('posts', 'a', '{"n":1}', 'autosave', 'ann');
		const { created_at: at } = db.prepare('SELECT created_at FROM versions').get() as { created_at: string };
		versions.record('posts', 'a', '{"n":2}', 'autosave', 'ann');
		versions.record('posts', 'a', '{"n":3}', 'autosave', 'ann');
		const rows = db.prepare('SELECT data, created_at FROM versions').all() as { data: string; created_at: string }[];
		expect(rows).toHaveLength(1);
		expect(JSON.parse(rows[0].data)).toEqual({ n: 3 });
		expect(rows[0].created_at).toBe(at);
	});
});
