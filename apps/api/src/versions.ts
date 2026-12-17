import type { DatabaseSync } from 'node:sqlite';
import { batchSize, inBatches } from './db.ts';

/** Why a version was kept. */
export type VersionKind = 'save' | 'publish' | 'restore' | 'autosave';

export type VersionInfo = { id: number; kind: VersionKind; author: string | null; createdAt: string };
export type Version = VersionInfo & { data: Record<string, unknown> };

type VersionRow = { id: number; kind: VersionKind; author: string | null; created_at: string; data: string };

export const defaultMaxVersions = 100;
/** How many publish versions an entry keeps unless `keepPublished` says otherwise. */
export const defaultKeepPublished = 50;
/** Autosaves by the same person closer together than this replace each other. */
export const autosaveWindowMs = 10 * 60_000;

const toInfo = (row: VersionRow): VersionInfo => ({
	id: row.id,
	kind: row.kind,
	author: row.author,
	createdAt: row.created_at,
});

/**
 * Copies of an entry over time. Past `max` per entry the oldest are dropped, and with `days` so are those
 * older than that. A version made by publishing is what the site once showed, so it doesn't count toward
 * `max` and `days` leave it; only the oldest past `keepPublished` per entry are dropped (`false` keeps all).
 */
export function createVersions(
	db: DatabaseSync,
	{
		max = defaultMaxVersions,
		days,
		keepPublished = defaultKeepPublished,
	}: { max?: number; days?: number; keepPublished?: number | false } = {},
) {
	const insert = db.prepare(
		'INSERT INTO versions (collection, entry_id, kind, author, data, created_at) VALUES (?, ?, ?, ?, ?, ?)',
	);
	const prune = db.prepare(`
		DELETE FROM versions WHERE collection = ? AND entry_id = ? AND kind != 'publish' AND id NOT IN (
			SELECT id FROM versions WHERE collection = ? AND entry_id = ? AND kind != 'publish' ORDER BY id DESC LIMIT ?
		)`);
	const prunePublished = db.prepare(`
		DELETE FROM versions WHERE collection = ? AND entry_id = ? AND kind = 'publish' AND id NOT IN (
			SELECT id FROM versions WHERE collection = ? AND entry_id = ? AND kind = 'publish' ORDER BY id DESC LIMIT ?
		)`);
	const prunedOld = db.prepare(
		"DELETE FROM versions WHERE id IN (SELECT id FROM versions WHERE kind != 'publish' AND created_at < ? LIMIT ?)",
	);
	let prunedAt = 0;
	const listRows = db.prepare(
		'SELECT id, kind, author, created_at FROM versions WHERE collection = ? AND entry_id = ? ORDER BY id DESC',
	);
	const getRow = db.prepare('SELECT * FROM versions WHERE collection = ? AND entry_id = ? AND id = ?');
	const removeRows = db.prepare('DELETE FROM versions WHERE collection = ? AND entry_id = ?');
	const latestRow = db.prepare(
		'SELECT id, kind, author, created_at FROM versions WHERE collection = ? AND entry_id = ? ORDER BY id DESC LIMIT 1',
	);
	const replace = db.prepare('UPDATE versions SET data = ? WHERE id = ?');

	return {
		/** Drops the versions that are too old; looks at most once an hour. */
		purge(now = Date.now()) {
			if (days === undefined || now - prunedAt < 3_600_000) return;
			prunedAt = now;
			const before = new Date(now - days * 86_400_000).toISOString();
			inBatches(db, () => Number(prunedOld.run(before, batchSize).changes));
		},
		record(collection: string, entryId: string, data: string, kind: VersionKind, author: string | null) {
			this.purge();
			const now = new Date();
			if (kind === 'autosave') {
				// a run of autosaves keeps one version, so history stays readable
				const latest = latestRow.get(collection, entryId) as VersionRow | undefined;
				if (
					latest?.kind === 'autosave' &&
					latest.author === author &&
					now.getTime() - Date.parse(latest.created_at) < autosaveWindowMs
				) {
					// the time stays that of the run's first autosave, or a long run would never end
					replace.run(data, latest.id);
					return;
				}
			}
			insert.run(collection, entryId, kind, author, data, now.toISOString());
			prune.run(collection, entryId, collection, entryId, max);
			if (kind === 'publish' && keepPublished !== false) {
				prunePublished.run(collection, entryId, collection, entryId, keepPublished);
			}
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
