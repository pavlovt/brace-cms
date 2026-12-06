// Who has an entry open. A lock only informs: writes are protected by If-Match, so keys, hooks and
// automations are never stopped by someone's open tab.
import type { DatabaseSync } from 'node:sqlite';

/** How long a lock lasts after the holder was last heard from. */
export const lockMs = 2 * 60_000;

export function createLocks(db: DatabaseSync) {
	const find = db.prepare('SELECT * FROM locks WHERE collection = ? AND entry_id = ? AND expires_at > ?');
	const take = db.prepare(
		`INSERT INTO locks (collection, entry_id, user_id, user_email, expires_at) VALUES (?, ?, ?, ?, ?)
		 ON CONFLICT (collection, entry_id) DO UPDATE SET user_id = excluded.user_id, user_email = excluded.user_email, expires_at = excluded.expires_at`,
	);
	const release = db.prepare('DELETE FROM locks WHERE collection = ? AND entry_id = ? AND user_id = ?');

	const holder = (collection: string, entryId: string) => {
		const row = find.get(collection, entryId, new Date().toISOString()) as
			| { user_id: string; user_email: string; expires_at: string }
			| undefined;
		return row ? { id: row.user_id, email: row.user_email, expiresAt: row.expires_at } : null;
	};

	return {
		holder,
		/** Takes the lock or keeps it; false when someone else has it and `over` wasn't asked for. */
		take(collection: string, entryId: string, user: { id: string; email: string }, over: boolean) {
			const now = holder(collection, entryId);
			if (now && now.id !== user.id && !over) return false;
			take.run(collection, entryId, user.id, user.email, new Date(Date.now() + lockMs).toISOString());
			return true;
		},
		release: (collection: string, entryId: string, userId: string) => void release.run(collection, entryId, userId),
	};
}
