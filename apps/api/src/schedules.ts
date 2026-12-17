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
export function createScheduler(
	db: DatabaseSync,
	run: (schedule: Schedule) => Promise<void>,
	/** Publishes a release whose time has come. */
	runRelease: (id: string) => Promise<void>,
) {
	const insert = db.prepare(
		'INSERT INTO schedules (collection, entry_id, action, at, author, created_at) VALUES (?, ?, ?, ?, ?, ?)',
	);
	const removeSame = db.prepare('DELETE FROM schedules WHERE collection = ? AND entry_id = ? AND action = ?');
	const forEntry = db.prepare('SELECT * FROM schedules WHERE collection = ? AND entry_id = ? ORDER BY at');
	const all = db.prepare('SELECT * FROM schedules ORDER BY at');
	const due = db.prepare('SELECT * FROM schedules WHERE at <= ? ORDER BY at, id');
	const next = db.prepare(`
		SELECT min(at) AS at FROM (
			SELECT at FROM schedules
			UNION ALL SELECT scheduled_at FROM releases WHERE status = 'open' AND scheduled_at IS NOT NULL
		)`);
	const dueReleases = db.prepare(
		"SELECT id FROM releases WHERE status = 'open' AND scheduled_at IS NOT NULL AND scheduled_at <= ? ORDER BY scheduled_at",
	);
	const unscheduleRelease = db.prepare('UPDATE releases SET scheduled_at = NULL WHERE id = ?');
	const removeOne = db.prepare('DELETE FROM schedules WHERE id = ?');
	const removeEntry = db.prepare('DELETE FROM schedules WHERE collection = ? AND entry_id = ?');

	let timer: ReturnType<typeof setTimeout> | undefined;

	let running = false;
	let stopped = false;

	/** Runs everything due, then sleeps until the next item. */
	async function tick() {
		// hooks can make a run take a while; the one under way arms the timer when it is done
		if (running || stopped || !db.isOpen) return;
		running = true;
		try {
			const now = new Date().toISOString();
			for (const row of due.all(now) as unknown as ScheduleRow[]) {
				// removed first, so an item that fails isn't run again and again
				removeOne.run(row.id);
				try {
					await run(toSchedule(row));
				} catch (e) {
					console.error(`brace-cms: scheduled ${row.action} of ${row.collection}/${row.entry_id} failed:`, e);
				}
			}
			for (const { id } of dueReleases.all(now) as { id: string }[]) {
				try {
					await runRelease(id);
				} catch (e) {
					// not tried again and again; it stays open, without a time, for someone to look at
					unscheduleRelease.run(id);
					console.error(`brace-cms: the scheduled release ${id} failed:`, e);
				}
			}
		} finally {
			running = false;
			arm();
		}
	}

	function arm() {
		clearTimeout(timer);
		// closed by cms.close(), possibly while a run was under way
		if (stopped || !db.isOpen) return;
		const soonest = next.get() as { at: string | null } | undefined;
		const wait = soonest?.at ? Math.min(Math.max(Date.parse(soonest.at) - Date.now(), 0), maxSleepMs) : maxSleepMs;
		timer = setTimeout(() => void tick(), wait);
		timer.unref();
	}

	// the first run waits a moment, so whoever made the scheduler has finished setting up
	arm();

	return {
		/** Looks again for the next item, after times changed elsewhere. */
		arm,
		/** Cancels the timer for good, as `cms.close()` does. */
		stop() {
			stopped = true;
			clearTimeout(timer);
		},
		/** Sets when to publish or unpublish an entry, replacing an earlier time for the same action. */
		add(collection: string, entryId: string, action: ScheduledAction, at: Date, author: string | null): Schedule {
			removeSame.run(collection, entryId, action);
			const { lastInsertRowid } = insert.run(
				collection,
				entryId,
				action,
				at.toISOString(),
				author,
				new Date().toISOString(),
			);
			arm();
			return toSchedule(
				db.prepare('SELECT * FROM schedules WHERE id = ?').get(lastInsertRowid) as unknown as ScheduleRow,
			);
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
