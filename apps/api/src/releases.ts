import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { Hono, type Context } from 'hono';
import * as v from 'valibot';

export type ReleaseItem = { collection: string; entryId: string; action: 'publish' | 'unpublish' };

type ReleaseRow = {
	id: string;
	name: string;
	status: 'open' | 'published';
	scheduled_at: string | null;
	published_at: string | null;
	created_by: string | null;
	created_at: string;
};
type ItemRow = { collection: string; entry_id: string; action: 'publish' | 'unpublish' };

const toRelease = (row: ReleaseRow) => ({
	id: row.id,
	name: row.name,
	status: row.status,
	scheduledAt: row.scheduled_at,
	publishedAt: row.published_at,
	createdBy: row.created_by,
	createdAt: row.created_at,
});

/**
 * Releases: changes to several entries that go live together, now or at a set time. `entry`
 * describes an item for the list (its title and status), and `apply` publishes or unpublishes
 * one entry; the app supplies both.
 */
export function createReleases(
	db: DatabaseSync,
	{
		collectionExists,
		entry,
		apply,
		onPublished,
		onScheduleChange,
		author,
	}: {
		collectionExists: (slug: string) => boolean;
		entry: (collection: string, id: string) => { title: string; status: string } | undefined;
		apply: (item: ReleaseItem, releaseName: string) => void;
		onPublished: (release: ReturnType<typeof toRelease>, items: ReleaseItem[]) => void;
		onScheduleChange: () => void;
		/** Who is making the request, for "created by". */
		author: (c: Context) => string | null;
	},
) {
	const getRow = db.prepare('SELECT * FROM releases WHERE id = ?');
	const itemsOf = db.prepare('SELECT collection, entry_id, action FROM release_items WHERE release_id = ? ORDER BY rowid');
	const find = (id: string) => getRow.get(id) as ReleaseRow | undefined;
	const items = (id: string): ReleaseItem[] =>
		(itemsOf.all(id) as unknown as ItemRow[]).map((r) => ({ collection: r.collection, entryId: r.entry_id, action: r.action }));

	/** Publishes a release: every item in one transaction, then the release is marked published. */
	function publish(id: string): boolean {
		const row = find(id);
		if (!row || row.status !== 'open') return false;
		const list = items(id);
		db.exec('BEGIN');
		try {
			for (const item of list) {
				// an entry deleted since it was added is skipped
				if (entry(item.collection, item.entryId)) apply(item, row.name);
			}
			db.prepare("UPDATE releases SET status = 'published', published_at = ?, scheduled_at = NULL WHERE id = ?").run(
				new Date().toISOString(),
				id,
			);
			db.exec('COMMIT');
		} catch (e) {
			db.exec('ROLLBACK');
			throw e;
		}
		onPublished(toRelease(find(id)!), list);
		onScheduleChange();
		return true;
	}

	const name = v.pipe(v.string('Required'), v.trim(), v.nonEmpty('Required'), v.maxLength(100));
	const itemInput = v.object({
		collection: v.string('Required'),
		id: v.string('Required'),
		action: v.picklist(['publish', 'unpublish'], 'Must be publish or unpublish'),
	});
	const at = v.object({
		at: v.pipe(
			v.string('Required'),
			v.isoTimestamp('Must be an ISO 8601 date and time'),
			v.check((value) => Date.parse(value) > Date.now(), 'Must be in the future'),
		),
	});
	const invalid = (issues: [v.BaseIssue<unknown>, ...v.BaseIssue<unknown>[]]) => ({
		error: 'invalid',
		issues: v.flatten(issues).nested,
	});

	/** Mounted for logged-in users only. */
	const routes = new Hono();

	routes.get('/', (c) => {
		const rows = db
			.prepare(
				'SELECT releases.*, (SELECT count(*) FROM release_items WHERE release_id = releases.id) AS items FROM releases ORDER BY status, created_at DESC',
			)
			.all() as unknown as (ReleaseRow & { items: number })[];
		return c.json(rows.map((row) => ({ ...toRelease(row), itemCount: row.items })));
	});

	routes.post('/', async (c) => {
		const parsed = v.safeParse(v.object({ name }), await c.req.json());
		if (!parsed.success) return c.json(invalid(parsed.issues), 400);
		const id = randomUUID();
		db.prepare("INSERT INTO releases (id, name, status, created_by, created_at) VALUES (?, ?, 'open', ?, ?)").run(
			id,
			parsed.output.name,
			author(c),
			new Date().toISOString(),
		);
		return c.json(toRelease(find(id)!), 201);
	});

	routes.get('/:id', (c) => {
		const row = find(c.req.param('id'));
		if (!row) return c.json({ error: 'not_found' }, 404);
		return c.json({
			...toRelease(row),
			items: items(row.id).map((item) => ({ ...item, entry: entry(item.collection, item.entryId) ?? null })),
		});
	});

	routes.patch('/:id', async (c) => {
		const row = find(c.req.param('id'));
		if (!row) return c.json({ error: 'not_found' }, 404);
		const parsed = v.safeParse(v.object({ name }), await c.req.json());
		if (!parsed.success) return c.json(invalid(parsed.issues), 400);
		db.prepare('UPDATE releases SET name = ? WHERE id = ?').run(parsed.output.name, row.id);
		return c.json(toRelease(find(row.id)!));
	});

	routes.delete('/:id', (c) => {
		const row = find(c.req.param('id'));
		if (!row) return c.json({ error: 'not_found' }, 404);
		if (row.status !== 'open') return c.json({ error: 'published', message: 'A published release is kept as a record' }, 409);
		db.prepare('DELETE FROM release_items WHERE release_id = ?').run(row.id);
		db.prepare('DELETE FROM releases WHERE id = ?').run(row.id);
		onScheduleChange();
		return c.body(null, 204);
	});

	routes.post('/:id/items', async (c) => {
		const row = find(c.req.param('id'));
		if (!row) return c.json({ error: 'not_found' }, 404);
		if (row.status !== 'open') return c.json({ error: 'published' }, 409);
		const parsed = v.safeParse(itemInput, await c.req.json());
		if (!parsed.success) return c.json(invalid(parsed.issues), 400);
		const { collection, id, action } = parsed.output;
		if (!collectionExists(collection) || !entry(collection, id)) {
			return c.json({ error: 'invalid', issues: { id: [`No ${collection} entry with id "${id}"`] } }, 400);
		}
		// an entry is in a release once; adding it again changes its action
		db.prepare(
			'INSERT INTO release_items (release_id, collection, entry_id, action) VALUES (?, ?, ?, ?) ON CONFLICT (release_id, collection, entry_id) DO UPDATE SET action = excluded.action',
		).run(row.id, collection, id, action);
		return c.json({ ok: true }, 201);
	});

	routes.delete('/:id/items/:collection/:entry', (c) => {
		const { changes } = db
			.prepare('DELETE FROM release_items WHERE release_id = ? AND collection = ? AND entry_id = ?')
			.run(c.req.param('id'), c.req.param('collection'), c.req.param('entry'));
		return changes ? c.body(null, 204) : c.json({ error: 'not_found' }, 404);
	});

	routes.post('/:id/publish', (c) => {
		const row = find(c.req.param('id'));
		if (!row) return c.json({ error: 'not_found' }, 404);
		if (!publish(row.id)) return c.json({ error: 'published' }, 409);
		return c.json(toRelease(find(row.id)!));
	});

	routes.post('/:id/schedule', async (c) => {
		const row = find(c.req.param('id'));
		if (!row) return c.json({ error: 'not_found' }, 404);
		if (row.status !== 'open') return c.json({ error: 'published' }, 409);
		const parsed = v.safeParse(at, await c.req.json());
		if (!parsed.success) return c.json(invalid(parsed.issues), 400);
		db.prepare('UPDATE releases SET scheduled_at = ? WHERE id = ?').run(new Date(parsed.output.at).toISOString(), row.id);
		onScheduleChange();
		return c.json(toRelease(find(row.id)!));
	});

	routes.delete('/:id/schedule', (c) => {
		const row = find(c.req.param('id'));
		if (!row) return c.json({ error: 'not_found' }, 404);
		db.prepare('UPDATE releases SET scheduled_at = NULL WHERE id = ?').run(row.id);
		onScheduleChange();
		return c.json(toRelease(find(row.id)!));
	});

	/** The open releases an entry is in, for the editor. */
	const forEntry = (collection: string, entryId: string) =>
		(
			db
				.prepare(
					"SELECT releases.*, release_items.action FROM release_items JOIN releases ON releases.id = release_items.release_id WHERE release_items.collection = ? AND release_items.entry_id = ? AND releases.status = 'open'",
				)
				.all(collection, entryId) as unknown as (ReleaseRow & { action: string })[]
		).map((row) => ({ ...toRelease(row), action: row.action }));

	const removeEntry = (collection: string, entryId: string) =>
		db.prepare('DELETE FROM release_items WHERE collection = ? AND entry_id = ?').run(collection, entryId);

	return { routes, publish, forEntry, removeEntry };
}
