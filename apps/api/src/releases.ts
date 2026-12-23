import { allow, handles } from './engine.ts';
import { Controller, createToken, inject, UseGuards, Delete, Get, Patch, Post } from 'hino';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { Hono, type Context } from 'hono';
import * as v from 'valibot';
import { note } from './audit.ts';
import { transaction } from './db.ts';

export type ReleaseItem = {
	collection: string;
	entryId: string;
	action: 'publish' | 'unpublish';
	/** Left unpublished by a scheduled release because the entry wasn't at its workflow's publish stage. */
	skipped: boolean;
};

type ReleaseRow = {
	id: string;
	name: string;
	status: 'open' | 'published';
	scheduled_at: string | null;
	published_at: string | null;
	created_by: string | null;
	created_at: string;
};
type ItemRow = { collection: string; entry_id: string; action: 'publish' | 'unpublish'; skipped: number };

const toRelease = (row: ReleaseRow) => ({
	id: row.id,
	name: row.name,
	status: row.status,
	scheduledAt: row.scheduled_at,
	publishedAt: row.published_at,
	createdBy: row.created_by,
	createdAt: row.created_at,
});

/** Why a release didn't go through: a hook, or an entry in the way. `saved` when it couldn't be undone. */
type Refused = { saved: boolean; status: 400 | 404 | 409 | 412 | 422 | 500; body: Record<string, unknown> };

/**
 * Releases: changes to several entries that go live together, now or at a set time. `entry` tells
 * whether an item's entry exists, `shown` describes it for the list (its title and status) to the
 * caller reading it, and `apply` publishes or unpublishes one entry; the app supplies all three.
 */
export function createReleases(
	db: DatabaseSync,
	{
		collectionExists,
		mayPublish,
		entry,
		shown,
		notReady,
		apply,
		onPublished,
		onScheduleChange,
		author,
	}: {
		collectionExists: (slug: string) => boolean;
		/** Whether the collection's publish rule lets the caller publish or unpublish the entry. */
		mayPublish: (c: Context, collection: string, id: string) => Promise<boolean>;
		entry: (collection: string, id: string) => { ready: boolean } | undefined;
		/** The title and status of an entry as the caller may see them: a stand-in title and no status when it can't read it. */
		shown: (c: Context, collection: string, id: string) => Promise<{ title: string; status: string | null }>;
		/** The stage an entry must reach before it can be published, or null when it may be published now. */
		notReady: (collection: string, id: string) => string | null;
		/** Publishes and unpublishes the items; undefined when it all went through. */
		apply: (
			items: ReleaseItem[],
			releaseName: string,
			c: Context | null,
			transaction: { inCommit: () => void; onUndo: () => void },
		) => Promise<Refused | undefined>;
		onPublished: (release: ReturnType<typeof toRelease>, items: ReleaseItem[]) => void;
		onScheduleChange: () => void;
		/** Who is making the request, for "created by". */
		author: (c: Context) => string | null;
	},
) {
	const getRow = db.prepare('SELECT * FROM releases WHERE id = ?');
	const itemsOf = db.prepare(
		'SELECT collection, entry_id, action, skipped FROM release_items WHERE release_id = ? ORDER BY rowid',
	);
	const markSkipped = db.prepare(
		'UPDATE release_items SET skipped = 1 WHERE release_id = ? AND collection = ? AND entry_id = ?',
	);
	const find = (id: string) => getRow.get(id) as ReleaseRow | undefined;
	const items = (id: string): ReleaseItem[] =>
		(itemsOf.all(id) as unknown as ItemRow[]).map((r) => ({
			collection: r.collection,
			entryId: r.entry_id,
			action: r.action,
			skipped: r.skipped === 1,
		}));

	/** The releases being published right now, as hooks make that take a while. */
	const publishing = new Set<string>();

	/**
	 * Publishes a release: every item in one transaction, then the release is marked published.
	 * Entries a workflow hasn't approved stop it, unless `skipUnready`, as a scheduled release does:
	 * then they are left as they are and their items marked skipped.
	 */
	async function publish(
		id: string,
		{ skipUnready = false } = {},
		c: Context | null = null,
	): Promise<{ ok: true } | { ok: false; unready?: ReleaseItem[]; refused?: Refused }> {
		const row = find(id);
		if (!row || row.status !== 'open' || publishing.has(id)) return { ok: false };
		const list = items(id);
		// an entry deleted since it was added is skipped
		const present = list.filter((item) => entry(item.collection, item.entryId));
		const unready = present.filter(
			(item) => item.action === 'publish' && notReady(item.collection, item.entryId) !== null,
		);
		if (unready.length && !skipUnready) return { ok: false, unready };
		const ready = present.filter((item) => !unready.includes(item));
		publishing.add(id);
		let refused: Refused | undefined;
		try {
			refused = await apply(ready, row.name, c, {
				inCommit: () => {
					for (const item of unready) markSkipped.run(id, item.collection, item.entryId);
					db.prepare(
						"UPDATE releases SET status = 'published', published_at = ?, scheduled_at = NULL WHERE id = ?",
					).run(new Date().toISOString(), id);
				},
				onUndo: () => {
					db.prepare('UPDATE release_items SET skipped = 0 WHERE release_id = ?').run(id);
					db.prepare("UPDATE releases SET status = 'open', published_at = NULL, scheduled_at = ? WHERE id = ?").run(
						row.scheduled_at,
						id,
					);
				},
			});
		} finally {
			publishing.delete(id);
		}
		if (refused && !refused.saved) return { ok: false, refused };
		onPublished(toRelease(find(id)!), ready);
		onScheduleChange();
		return refused ? { ok: false, refused } : { ok: true };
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

	const getRoot = handles('/', (c) => {
		const rows = db
			.prepare(
				'SELECT releases.*, (SELECT count(*) FROM release_items WHERE release_id = releases.id) AS items FROM releases ORDER BY status, created_at DESC',
			)
			.all() as unknown as (ReleaseRow & { items: number })[];
		return c.json(rows.map((row) => ({ ...toRelease(row), itemCount: row.items })));
	});

	const postRoot = handles('/', async (c) => {
		const parsed = v.safeParse(v.object({ name }), await c.req.json());
		if (!parsed.success) return c.json(invalid(parsed.issues), 400);
		const id = randomUUID();
		db.prepare("INSERT INTO releases (id, name, status, created_by, created_at) VALUES (?, ?, 'open', ?, ?)").run(
			id,
			parsed.output.name,
			author(c),
			new Date().toISOString(),
		);
		note(c, { action: 'release.create', collection: 'releases', entryId: id, details: { name: parsed.output.name } });
		return c.json(toRelease(find(id)!), 201);
	});

	const getId = handles('/:id', async (c) => {
		const row = find(c.req.param('id'));
		if (!row) return c.json({ error: 'not_found' }, 404);
		const listed = await Promise.all(
			items(row.id).map(async (item) => {
				const found = entry(item.collection, item.entryId);
				return { ...item, entry: found ? { ...(await shown(c, item.collection, item.entryId)), ...found } : null };
			}),
		);
		return c.json({ ...toRelease(row), items: listed });
	});

	const patchId = handles('/:id', async (c) => {
		const row = find(c.req.param('id'));
		if (!row) return c.json({ error: 'not_found' }, 404);
		const parsed = v.safeParse(v.object({ name }), await c.req.json());
		if (!parsed.success) return c.json(invalid(parsed.issues), 400);
		db.prepare('UPDATE releases SET name = ? WHERE id = ?').run(parsed.output.name, row.id);
		note(c, {
			action: 'release.update',
			collection: 'releases',
			entryId: row.id,
			details: { from: row.name, name: parsed.output.name },
		});
		return c.json(toRelease(find(row.id)!));
	});

	const deleteId = handles('/:id', (c) => {
		const row = find(c.req.param('id'));
		if (!row) return c.json({ error: 'not_found' }, 404);
		if (row.status !== 'open')
			return c.json({ error: 'published', message: 'A published release is kept as a record' }, 409);
		transaction(db, () => {
			db.prepare('DELETE FROM release_items WHERE release_id = ?').run(row.id);
			db.prepare('DELETE FROM releases WHERE id = ?').run(row.id);
		});
		note(c, { action: 'release.delete', collection: 'releases', entryId: row.id, details: { name: row.name } });
		onScheduleChange();
		return c.body(null, 204);
	});

	const postIdItems = handles('/:id/items', async (c) => {
		const row = find(c.req.param('id'));
		if (!row) return c.json({ error: 'not_found' }, 404);
		if (row.status !== 'open') return c.json({ error: 'published' }, 409);
		const parsed = v.safeParse(itemInput, await c.req.json());
		if (!parsed.success) return c.json(invalid(parsed.issues), 400);
		const { collection, id, action } = parsed.output;
		if (!collectionExists(collection) || !entry(collection, id)) {
			return c.json({ error: 'invalid', issues: { id: [`No ${collection} entry with id "${id}"`] } }, 400);
		}
		const stage = action === 'publish' ? notReady(collection, id) : null;
		if (stage !== null) return c.json({ error: 'stage', stage }, 409);
		if (!(await mayPublish(c, collection, id))) return c.json({ error: 'forbidden' }, 403);
		// an entry is in a release once; adding it again changes its action
		db.prepare(
			'INSERT INTO release_items (release_id, collection, entry_id, action) VALUES (?, ?, ?, ?) ON CONFLICT (release_id, collection, entry_id) DO UPDATE SET action = excluded.action',
		).run(row.id, collection, id, action);
		note(c, {
			action: 'release.item_add',
			collection: 'releases',
			entryId: row.id,
			details: { name: row.name, item: { collection, id, action } },
		});
		return c.json({ ok: true }, 201);
	});

	const deleteIdItemsCollectionEntry = handles('/:id/items/:collection/:entry', (c) => {
		const item = { collection: c.req.param('collection'), id: c.req.param('entry') };
		note(c, { action: 'release.item_remove', collection: 'releases', entryId: c.req.param('id'), details: { item } });
		const { changes } = db
			.prepare('DELETE FROM release_items WHERE release_id = ? AND collection = ? AND entry_id = ?')
			.run(c.req.param('id'), c.req.param('collection'), c.req.param('entry'));
		return changes ? c.body(null, 204) : c.json({ error: 'not_found' }, 404);
	});

	const postIdPublish = handles('/:id/publish', async (c) => {
		const row = find(c.req.param('id'));
		if (!row) return c.json({ error: 'not_found' }, 404);
		const result = await publish(row.id, {}, c);
		note(c, {
			action: 'release.publish',
			collection: 'releases',
			entryId: row.id,
			details: { name: row.name, items: items(row.id) },
			always: !result.ok && !!result.refused?.saved,
		});
		if (!result.ok && result.refused) return c.json(result.refused.body, result.refused.status);
		if (!result.ok && result.unready) return c.json({ error: 'stage', items: result.unready }, 409);
		if (!result.ok) return c.json({ error: 'published' }, 409);
		return c.json(toRelease(find(row.id)!));
	});

	const postIdSchedule = handles('/:id/schedule', async (c) => {
		const row = find(c.req.param('id'));
		if (!row) return c.json({ error: 'not_found' }, 404);
		if (row.status !== 'open') return c.json({ error: 'published' }, 409);
		const parsed = v.safeParse(at, await c.req.json());
		if (!parsed.success) return c.json(invalid(parsed.issues), 400);
		// the scheduler publishes without a caller, so the publish rules are checked now, as for one entry
		const forbidden = [];
		for (const item of items(row.id)) {
			if (!(await mayPublish(c, item.collection, item.entryId))) forbidden.push({ ...item, error: 'forbidden' });
		}
		if (forbidden.length) return c.json({ error: 'unpublishable', items: forbidden }, 422);
		db.prepare('UPDATE releases SET scheduled_at = ? WHERE id = ?').run(
			new Date(parsed.output.at).toISOString(),
			row.id,
		);
		note(c, {
			action: 'release.schedule',
			collection: 'releases',
			entryId: row.id,
			details: { name: row.name, at: parsed.output.at },
		});
		onScheduleChange();
		return c.json(toRelease(find(row.id)!));
	});

	const deleteIdSchedule = handles('/:id/schedule', (c) => {
		const row = find(c.req.param('id'));
		if (!row) return c.json({ error: 'not_found' }, 404);
		db.prepare('UPDATE releases SET scheduled_at = NULL WHERE id = ?').run(row.id);
		note(c, { action: 'release.unschedule', collection: 'releases', entryId: row.id, details: { name: row.name } });
		onScheduleChange();
		return c.json(toRelease(find(row.id)!));
	});

	routes.get('/', getRoot);
	routes.post('/', postRoot);
	routes.get('/:id', getId);
	routes.patch('/:id', patchId);
	routes.delete('/:id', deleteId);
	routes.post('/:id/items', postIdItems);
	routes.delete('/:id/items/:collection/:entry', deleteIdItemsCollectionEntry);
	routes.post('/:id/publish', postIdPublish);
	routes.post('/:id/schedule', postIdSchedule);
	routes.delete('/:id/schedule', deleteIdSchedule);
	const handlers = {
		getRoot,
		postRoot,
		getId,
		patchId,
		deleteId,
		postIdItems,
		deleteIdItemsCollectionEntry,
		postIdPublish,
		postIdSchedule,
		deleteIdSchedule,
	};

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

	return { routes, handlers, publish, forEntry, removeEntry };
}

export const RELEASES = createToken<ReturnType<typeof createReleases>>('releases');

@Controller('api/releases')
@UseGuards(allow('publishers'))
export class ReleasesController {
	private handlers = inject(RELEASES).handlers;

	@Get()
	getRoot(_: unknown, c: Context) {
		return this.handlers.getRoot(c);
	}

	@Post()
	postRoot(_: unknown, c: Context) {
		return this.handlers.postRoot(c);
	}

	@Get(':id')
	getId(_: unknown, c: Context) {
		return this.handlers.getId(c);
	}

	@Patch(':id')
	patchId(_: unknown, c: Context) {
		return this.handlers.patchId(c);
	}

	@Delete(':id')
	deleteId(_: unknown, c: Context) {
		return this.handlers.deleteId(c);
	}

	@Post(':id/items')
	postIdItems(_: unknown, c: Context) {
		return this.handlers.postIdItems(c);
	}

	@Delete(':id/items/:collection/:entry')
	deleteIdItemsCollectionEntry(_: unknown, c: Context) {
		return this.handlers.deleteIdItemsCollectionEntry(c);
	}

	@Post(':id/publish')
	postIdPublish(_: unknown, c: Context) {
		return this.handlers.postIdPublish(c);
	}

	@Post(':id/schedule')
	postIdSchedule(_: unknown, c: Context) {
		return this.handlers.postIdSchedule(c);
	}

	@Delete(':id/schedule')
	deleteIdSchedule(_: unknown, c: Context) {
		return this.handlers.deleteIdSchedule(c);
	}
}
