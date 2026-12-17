// The trash: where deleted entries wait, 30 days by default, to be restored or removed for good.
import type { DatabaseSync } from 'node:sqlite';
import { batchSize, inBatches, transaction, type Row } from './db.ts';

export type TrashRow = Row & { deleted_at: string; deleted_by: string | null };

const columns =
	'id, collection, data, created_at, updated_at, published, published_at, created_by, stage, locale_changes, locale_review, site, sort_order, revision';

export function createTrash(db: DatabaseSync, { days = 30 } = {}) {
	const copy = db.prepare(
		`INSERT OR REPLACE INTO trash (${columns}, deleted_at, deleted_by) SELECT ${columns}, ?, ? FROM entries WHERE collection = ? AND id = ?`,
	);
	const find = db.prepare('SELECT * FROM trash WHERE collection = ? AND id = ?');
	const forget = db.prepare('DELETE FROM trash WHERE collection = ? AND id = ?');
	// as a draft: going live again is a publish, which hooks, webhooks and the workflow see; a tag read
	// before the delete doesn't match it
	const back = db.prepare(
		`INSERT INTO entries (${columns}) SELECT id, collection, data, created_at, updated_at, NULL, NULL, created_by, NULL, locale_changes, locale_review, site, sort_order, revision + 1
		 FROM trash WHERE collection = ? AND id = ?`,
	);
	let purgedAt = 0;

	/** Removes an entry for good, with its history and the redirects to it. */
	const drop = (collection: string, id: string) => {
		transaction(db, () => {
			forget.run(collection, id);
			db.prepare('DELETE FROM versions WHERE collection = ? AND entry_id = ?').run(collection, id);
			db.prepare('DELETE FROM redirects WHERE collection = ? AND entry_id = ?').run(collection, id);
			db.prepare('DELETE FROM comments WHERE collection = ? AND entry_id = ?').run(collection, id);
		});
	};

	return {
		days,
		drop,
		forget: (collection: string, id: string) => void forget.run(collection, id),
		/** Copies an entry here; the caller removes it from the entries in the same transaction. */
		put: (collection: string, id: string, by: string | null) =>
			void copy.run(new Date().toISOString(), by, collection, id),
		find: (collection: string, id: string) => find.get(collection, id) as TrashRow | undefined,
		all: () => db.prepare('SELECT * FROM trash ORDER BY deleted_at DESC, id').all() as unknown as TrashRow[],
		/** Puts an entry back as a draft. Throws when a unique value has been taken meanwhile. */
		restore(collection: string, id: string) {
			back.run(collection, id);
			forget.run(collection, id);
		},
		/** Drops what has been here too long, 500 at a time; looks at most once an hour. */
		purge(now = Date.now()) {
			if (now - purgedAt < 3_600_000) return;
			purgedAt = now;
			const before = new Date(now - days * 86_400_000).toISOString();
			inBatches(db, () => {
				const old = db.prepare('SELECT collection, id FROM trash WHERE deleted_at < ? LIMIT ?').all(before, batchSize);
				for (const row of old as { collection: string; id: string }[]) drop(row.collection, row.id);
				return old.length;
			});
		},
	};
}
