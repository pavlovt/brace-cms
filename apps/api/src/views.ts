// Saved views of a list: its filters, sorting and columns, for one user or for everyone.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Issues } from '@brace-cms/schema';

type ViewRow = { id: string; collection: string; name: string; query: string; columns: string; user_id: string | null };

export type SavedView = {
	id: string;
	collection: string;
	name: string;
	query: string;
	columns: string[];
	shared: boolean;
};

const toView = (row: ViewRow): SavedView => ({
	id: row.id,
	collection: row.collection,
	name: row.name,
	query: row.query,
	columns: JSON.parse(row.columns),
	shared: row.user_id === null,
});

export function createViews(db: DatabaseSync) {
	const find = db.prepare('SELECT * FROM views WHERE id = ?');
	return {
		find: (id: string) => find.get(id) as ViewRow | undefined,
		/** The shared views of a collection and the user's own. */
		list: (collection: string, userId: string) =>
			(
				db
					.prepare(
						'SELECT * FROM views WHERE collection = ? AND (user_id IS NULL OR user_id = ?) ORDER BY name, created_at',
					)
					.all(collection, userId) as unknown as ViewRow[]
			).map(toView),
		add(
			input: Record<string, unknown>,
			collection: string,
			userId: string | null,
		): { view: SavedView } | { issues: Issues } {
			const { name, query = '', columns = [] } = input;
			const issues: Issues = {};
			if (typeof name !== 'string' || !name.trim() || name.length > 100) issues.name = ['Must be 1 to 100 characters'];
			if (typeof query !== 'string' || query.length > 2000) issues.query = ['Must be a query string'];
			if (!Array.isArray(columns) || columns.length > 50 || !columns.every((c) => typeof c === 'string'))
				issues.columns = ['Must be a list of field names'];
			if (Object.keys(issues).length) return { issues };
			const id = randomUUID();
			db.prepare(
				'INSERT INTO views (id, collection, name, query, columns, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
			).run(
				id,
				collection,
				(name as string).trim(),
				query as string,
				JSON.stringify(columns),
				userId,
				new Date().toISOString(),
			);
			return { view: toView(find.get(id) as unknown as ViewRow) };
		},
		remove: (id: string) => void db.prepare('DELETE FROM views WHERE id = ?').run(id),
	};
}
