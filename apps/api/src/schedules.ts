import type { DatabaseSync } from 'node:sqlite';

export type ScheduledAction = 'publish' | 'unpublish';

export type Schedule = {
	id: number;
	collection: string;
	entryId: string;
	action: ScheduledAction;
	at: string;
	author: string | null;
	createdAt: string;
};

type ScheduleRow = {
	id: number;
	collection: string;
	entry_id: string;
	action: ScheduledAction;
	at: string;
	author: string | null;
	created_at: string;
};

const toSchedule = (row: ScheduleRow): Schedule => ({
	id: row.id,
	collection: row.collection,
	entryId: row.entry_id,
	action: row.action,
	at: row.at,
	author: row.author,
	createdAt: row.created_at,
});

/** Look again at least this often, in case the clock or the database changed under us. */
const maxSleepMs = 60_000;

/**
 * Publishing and unpublishing at a set time. A timer is set for the next item due, so items run
 * on time; items that came due while the server was down run when it starts.
 */
export function createScheduler(db: DatabaseSync, run: (schedule: Schedule) => void) {
	const insert = db.prepare(
		'INSERT INTO schedules (collection, entry_id, action, at, author, created_at) VALUES (?, ?, ?, ?, ?, ?)',
	);
	const removeSame = db.prepare('DELETE FROM schedules WHERE collection = ? AND entry_id = ? AND action = ?');
	const forEntry = db.prepare('SELECT * FROM schedules WHERE collection = ? AND entry_id = ? ORDER BY at');
	const all = db.prepare('SELECT * FROM schedules ORDER BY at');
	const due = db.prepare('SELECT * FROM schedules WHERE at <= ? ORDER BY at, id');
	const next = db.prepare('SELECT at FROM schedules ORDER BY at LIMIT 1');
	const removeOne = db.prepare('DELETE FROM schedules WHERE id = ?');
	const removeEntry = db.prepare('DELETE FROM schedules WHERE collection = ? AND entry_id = ?');

	let timer: ReturnType<typeof setTimeout> | undefined;

	/** Runs everything due, then sleeps until the next item. */
	function tick() {
		const now = new Date().toISOString();
		for (const row of due.all(now) as unknown as ScheduleRow[]) {
			// removed first, so an item that fails isn't run again and again
			removeOne.run(row.id);
			try {
				run(toSchedule(row));
			} catch (e) {
				console.error(`brace-cms: scheduled ${row.action} of ${row.collection}/${row.entry_id} failed:`, e);
			}
		}
		arm();
	}

	function arm() {
		clearTimeout(timer);
		const soonest = next.get() as { at: string } | undefined;
		const wait = soonest ? Math.min(Math.max(Date.parse(soonest.at) - Date.now(), 0), maxSleepMs) : maxSleepMs;
		timer = setTimeout(tick, wait);
		timer.unref();
	}

	tick();

	return {
		/** Sets when to publish or unpublish an entry, replacing an earlier time for the same action. */
		add(collection: string, entryId: string, action: ScheduledAction, at: Date, author: string | null): Schedule {
			removeSame.run(collection, entryId, action);
			const { lastInsertRowid } = insert.run(collection, entryId, action, at.toISOString(), author, new Date().toISOString());
			arm();
			return toSchedule(db.prepare('SELECT * FROM schedules WHERE id = ?').get(lastInsertRowid) as unknown as ScheduleRow);
		},
		forEntry: (collection: string, entryId: string) =>
			(forEntry.all(collection, entryId) as unknown as ScheduleRow[]).map(toSchedule),
		all: () => (all.all() as unknown as ScheduleRow[]).map(toSchedule),
		/** Cancels one; false when it wasn't this entry's. */
		remove(collection: string, entryId: string, id: number) {
			const row = db.prepare('SELECT * FROM schedules WHERE id = ?').get(id) as ScheduleRow | undefined;
			if (!row || row.collection !== collection || row.entry_id !== entryId) return false;
			removeOne.run(id);
			arm();
			return true;
		},
		removeEntry(collection: string, entryId: string) {
			removeEntry.run(collection, entryId);
		},
	};
}
