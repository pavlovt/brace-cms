import type { DatabaseSync } from 'node:sqlite';

/** Values the server keeps for itself between starts, by key, in the `settings` table. */
export function createSettings(db: DatabaseSync) {
	const read = db.prepare('SELECT value FROM settings WHERE key = ?');
	const write = db.prepare(
		'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
	);
	return {
		get: (key: string) => (read.get(key) as { value: string } | undefined)?.value,
		set: (key: string, value: string) => void write.run(key, value),
	};
}
