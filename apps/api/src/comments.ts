// Comments on entries, some of them tasks. They are for the people who edit: signed-in users only.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import * as v from 'valibot';

type CommentRow = {
	id: string;
	collection: string;
	entry_id: string;
	author_id: string;
	author_email: string;
	body: string;
	task: number;
	assignee_id: string | null;
	done_at: string | null;
	done_by: string | null;
	created_at: string;
	updated_at: string;
};

const body = v.pipe(
	v.string('Required'),
	v.trim(),
	v.nonEmpty('Required'),
	v.maxLength(5000, 'At most 5000 characters'),
);
const assignee = v.nullable(v.string('Must be a user id'));

export const newComment = v.object({
	body,
	task: v.optional(v.boolean(), false),
	assignee: v.optional(assignee, null),
});
export const commentChange = v.partial(v.object({ body, assignee, done: v.boolean() }));

export function createComments(db: DatabaseSync) {
	const emailOf = db.prepare('SELECT email FROM users WHERE id = ?');
	const byId = db.prepare('SELECT * FROM comments WHERE collection = ? AND entry_id = ? AND id = ?');

	const view = (row: CommentRow) => ({
		id: row.id,
		author: { id: row.author_id, email: row.author_email },
		body: row.body,
		task: row.task === 1,
		assignee: row.assignee_id
			? { id: row.assignee_id, email: (emailOf.get(row.assignee_id) as { email: string } | undefined)?.email ?? null }
			: null,
		doneAt: row.done_at,
		doneBy: row.done_by,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	});

	return {
		view,
		find: (collection: string, entryId: string, id: string) =>
			byId.get(collection, entryId, id) as CommentRow | undefined,
		list: (collection: string, entryId: string) =>
			(
				db
					.prepare('SELECT * FROM comments WHERE collection = ? AND entry_id = ? ORDER BY created_at, rowid')
					.all(collection, entryId) as unknown as CommentRow[]
			).map(view),
		add(
			collection: string,
			entryId: string,
			author: { id: string; email: string },
			input: v.InferOutput<typeof newComment>,
		) {
			const id = randomUUID();
			const now = new Date().toISOString();
			db.prepare(
				`INSERT INTO comments (id, collection, entry_id, author_id, author_email, body, task, assignee_id, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			).run(
				id,
				collection,
				entryId,
				author.id,
				author.email,
				input.body,
				input.task ? 1 : 0,
				input.task ? input.assignee : null,
				now,
				now,
			);
			return view(byId.get(collection, entryId, id) as CommentRow);
		},
		change(row: CommentRow, input: v.InferOutput<typeof commentChange>, by: string) {
			const now = new Date().toISOString();
			const done = input.done === undefined ? [row.done_at, row.done_by] : input.done ? [now, by] : [null, null];
			db.prepare(
				'UPDATE comments SET body = ?, assignee_id = ?, done_at = ?, done_by = ?, updated_at = ? WHERE id = ?',
			).run(
				input.body ?? row.body,
				input.assignee === undefined ? row.assignee_id : input.assignee,
				done[0],
				done[1],
				input.body === undefined ? row.updated_at : now,
				row.id,
			);
			return view(byId.get(row.collection, row.entry_id, row.id) as CommentRow);
		},
		remove: (id: string) => void db.prepare('DELETE FROM comments WHERE id = ?').run(id),
		/** The tasks still open that are this user's, newest first. */
		openTasksOf: (userId: string) =>
			// no limit here: the caller leaves out those of entries the user can't read, and then takes the first ones
			db
				.prepare(
					'SELECT * FROM comments WHERE task = 1 AND done_at IS NULL AND assignee_id = ? ORDER BY created_at DESC',
				)
				.all(userId) as unknown as CommentRow[],
	};
}
