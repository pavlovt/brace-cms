import type { DatabaseSync } from 'node:sqlite';

/** Why a version was kept. */
export type VersionKind = 'save' | 'publish' | 'restore' | 'autosave';

export type VersionInfo = { id: number; kind: VersionKind; author: string | null; createdAt: string };
export type Version = VersionInfo & { data: Record<string, unknown> };

type VersionRow = { id: number; kind: VersionKind; author: string | null; created_at: string; data: string };

export const defaultMaxVersions = 100;

const toInfo = (row: VersionRow): VersionInfo => ({
	id: row.id,
	kind: row.kind,
	author: row.author,
	createdAt: row.created_at,
});

/** Copies of an entry over time, newest kept, oldest dropped past `max` per entry. */
export function createVersions(db: DatabaseSync, max = defaultMaxVersions) {
	const insert = db.prepare(
		'INSERT INTO versions (collection, entry_id, kind, author, data, created_at) VALUES (?, ?, ?, ?, ?, ?)',
	);
	const prune = db.prepare(`
		DELETE FROM versions WHERE collection = ? AND entry_id = ? AND id NOT IN (
			SELECT id FROM versions WHERE collection = ? AND entry_id = ? ORDER BY id DESC LIMIT ?
		)`);
	const listRows = db.prepare(
		'SELECT id, kind, author, created_at FROM versions WHERE collection = ? AND entry_id = ? ORDER BY id DESC',
	);
	const getRow = db.prepare('SELECT * FROM versions WHERE collection = ? AND entry_id = ? AND id = ?');
	const removeRows = db.prepare('DELETE FROM versions WHERE collection = ? AND entry_id = ?');

	return {
		record(collection: string, entryId: string, data: string, kind: VersionKind, author: string | null) {
			insert.run(collection, entryId, kind, author, data, new Date().toISOString());
			prune.run(collection, entryId, collection, entryId, max);
		},
		list(collection: string, entryId: string): VersionInfo[] {
			return (listRows.all(collection, entryId) as unknown as VersionRow[]).map(toInfo);
		},
		get(collection: string, entryId: string, id: number): Version | undefined {
			const row = getRow.get(collection, entryId, id) as VersionRow | undefined;
			return row ? { ...toInfo(row), data: JSON.parse(row.data) } : undefined;
		},
		removeAll(collection: string, entryId: string) {
			removeRows.run(collection, entryId);
		},
	};
}
