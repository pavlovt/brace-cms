import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { validate, type Collection, type Config, type Issues } from '@brace-cms/schema';
import { bearer, createAuth, type User } from './auth.ts';
import type { Row } from './db.ts';
import { createKeys, keyPrefix, type ApiKey } from './keys.ts';

export type Doc = Record<string, unknown> & { id: string; createdAt: string; updatedAt: string };

const toDoc = (row: Row): Doc => ({
	id: row.id,
	...JSON.parse(row.data),
	createdAt: row.created_at,
	updatedAt: row.updated_at,
});

const maxLimit = 100;

/** Who is calling: a logged-in user, an API key, or anyone (no token). */
export type Principal = { type: 'user'; user: User } | { type: 'key'; key: ApiKey } | { type: 'anonymous' };

type Env = { Variables: { collection: Collection; principal: Principal } };

const canRead = (p: Principal, collection: Collection) =>
	p.type === 'user' ||
	collection.access?.read === 'public' ||
	(p.type === 'key' && (p.key.collections?.includes(collection.slug) ?? true));

const canWrite = (p: Principal, collection: Collection) =>
	p.type === 'user' ||
	(p.type === 'key' && p.key.access === 'write' && (p.key.collections?.includes(collection.slug) ?? true));

export function createApp({ config, db }: { config: Config; db: DatabaseSync }) {
	const bySlug = new Map(config.collections.map((c) => [c.slug, c]));

	const getRow = db.prepare('SELECT * FROM entries WHERE collection = ? AND id = ?');
	const insertRow = db.prepare(
		'INSERT INTO entries (id, collection, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
	);
	const updateRow = db.prepare(
		'UPDATE entries SET data = ?, updated_at = ? WHERE collection = ? AND id = ?',
	);
	const deleteRow = db.prepare('DELETE FROM entries WHERE collection = ? AND id = ?');

	const findDoc = (collection: string, id: string) => {
		const row = getRow.get(collection, id) as Row | undefined;
		return row ? toDoc(row) : undefined;
	};

	/** Adds an issue for every relation id that doesn't name an existing entry. */
	const checkRelations = (collection: Collection, data: Record<string, unknown>): Issues => {
		const issues: Issues = {};
		for (const field of collection.fields) {
			if (field.type !== 'relation' || data[field.name] == null) continue;
			const ids = field.many ? (data[field.name] as string[]) : [data[field.name] as string];
			for (const id of ids) {
				if (!getRow.get(field.to, id)) {
					(issues[field.name] ??= []).push(`No ${field.to} entry with id "${id}"`);
				}
			}
		}
		return issues;
	};

	/**
	 * Replaces relation ids with the entries they point to (one level deep). Ids that point into
	 * a collection the caller can't read stay ids.
	 */
	const populate = (collection: Collection, doc: Doc, principal: Principal): Doc => {
		const out: Doc = { ...doc };
		for (const field of collection.fields) {
			if (field.type !== 'relation' || doc[field.name] == null) continue;
			if (!canRead(principal, bySlug.get(field.to)!)) continue;
			out[field.name] = field.many
				? (doc[field.name] as string[]).map((id) => findDoc(field.to, id) ?? null)
				: (findDoc(field.to, doc[field.name] as string) ?? null);
		}
		return out;
	};

	const app = new Hono<Env>();

	/** 401 when no token was sent, 403 when the token doesn't allow it. */
	const deny = (p: Principal) =>
		p.type === 'anonymous'
			? Response.json({ error: 'unauthorized' }, { status: 401 })
			: Response.json({ error: 'forbidden' }, { status: 403 });

	app.onError((err, c) => {
		if (err instanceof SyntaxError) return c.json({ error: 'invalid_json' }, 400);
		console.error(err);
		return c.json({ error: 'internal' }, 500);
	});

	const auth = createAuth(db);
	app.route('/api/auth', auth.routes);

	const keys = createKeys(db, config.collections.map((c) => c.slug));

	// a token that is sent must be valid; no token at all reaches only public collections
	app.use(
		'/api/*',
		createMiddleware<Env>(async (c, next) => {
			const token = bearer(c.req.header('authorization'));
			let principal: Principal = { type: 'anonymous' };
			if (token?.startsWith(keyPrefix)) {
				const key = keys.keyForToken(token);
				if (key) principal = { type: 'key', key };
			} else if (token) {
				const user = auth.userForToken(token);
				if (user) principal = { type: 'user', user };
			}
			if (token && principal.type === 'anonymous') return c.json({ error: 'unauthorized' }, 401);
			c.set('principal', principal);
			await next();
		}),
	);

	// keys can't manage keys; only someone logged in to the admin can
	app.use('/api/keys/*', async (c, next) => {
		if (c.get('principal').type !== 'user') return deny(c.get('principal'));
		await next();
	});
	app.route('/api/keys', keys.routes);

	app.get('/api/collections', (c) =>
		c.json(config.collections.filter((collection) => canRead(c.get('principal'), collection))),
	);

	const api = new Hono<Env>();

	const withCollection = createMiddleware<Env>(async (c, next) => {
		const collection = bySlug.get(c.req.param('collection') ?? '');
		if (!collection) return c.json({ error: 'not_found' }, 404);
		const principal = c.get('principal');
		const allowed = c.req.method === 'GET' ? canRead(principal, collection) : canWrite(principal, collection);
		if (!allowed) return deny(principal);
		c.set('collection', collection);
		await next();
	});
	api.use('/:collection', withCollection);
	api.use('/:collection/*', withCollection);

	api.get('/:collection', (c) => {
		const collection = c.get('collection');
		const limit = Math.min(Math.max(Number(c.req.query('limit')) || 20, 1), maxLimit);
		const page = Math.max(Number(c.req.query('page')) || 1, 1);
		const q = c.req.query('q')?.trim();

		const where = ['collection = ?'];
		const whereParams: SQLInputValue[] = [collection.slug];
		if (q && collection.useAsTitle) {
			where.push(`json_extract(data, '$.' || ?) LIKE ? ESCAPE '\\'`);
			whereParams.push(collection.useAsTitle, `%${q.replace(/[\\%_]/g, '\\$&')}%`);
		}

		// sort=title or sort=-title; only known names reach the SQL text
		const sortParam = c.req.query('sort') ?? '-updatedAt';
		const desc = sortParam.startsWith('-');
		const sortName = desc ? sortParam.slice(1) : sortParam;
		const system: Record<string, string> = { createdAt: 'created_at', updatedAt: 'updated_at' };
		const orderParams: SQLInputValue[] = [];
		let orderBy: string;
		if (system[sortName]) {
			orderBy = system[sortName];
		} else if (collection.fields.some((f) => f.name === sortName)) {
			orderBy = `json_extract(data, '$.' || ?)`;
			orderParams.push(sortName);
		} else {
			return c.json({ error: 'invalid', issues: { sort: [`Unknown field "${sortName}"`] } }, 400);
		}

		const whereSql = where.join(' AND ');
		const { total } = db
			.prepare(`SELECT count(*) AS total FROM entries WHERE ${whereSql}`)
			.get(...whereParams) as { total: number };
		const rows = db
			.prepare(
				`SELECT * FROM entries WHERE ${whereSql} ORDER BY ${orderBy} ${desc ? 'DESC' : 'ASC'}, id LIMIT ? OFFSET ?`,
			)
			.all(...whereParams, ...orderParams, limit, (page - 1) * limit) as unknown as Row[];

		let docs = rows.map(toDoc);
		if (c.req.query('depth') === '1') docs = docs.map((doc) => populate(collection, doc, c.get('principal')));
		return c.json({ docs, total, page, limit });
	});

	api.get('/:collection/:id', (c) => {
		const collection = c.get('collection');
		const doc = findDoc(collection.slug, c.req.param('id'));
		if (!doc) return c.json({ error: 'not_found' }, 404);
		return c.json(c.req.query('depth') === '1' ? populate(collection, doc, c.get('principal')) : doc);
	});

	api.post('/:collection', async (c) => {
		const collection = c.get('collection');
		const result = validate(collection, await c.req.json());
		if (!result.ok) return c.json({ error: 'invalid', issues: result.issues }, 400);
		const issues = checkRelations(collection, result.data);
		if (Object.keys(issues).length) return c.json({ error: 'invalid', issues }, 400);

		const id = randomUUID();
		const now = new Date().toISOString();
		insertRow.run(id, collection.slug, JSON.stringify(result.data), now, now);
		return c.json(findDoc(collection.slug, id), 201);
	});

	api.patch('/:collection/:id', async (c) => {
		const collection = c.get('collection');
		const existing = findDoc(collection.slug, c.req.param('id'));
		if (!existing) return c.json({ error: 'not_found' }, 404);

		const result = validate(collection, await c.req.json(), { partial: true });
		if (!result.ok) return c.json({ error: 'invalid', issues: result.issues }, 400);
		const issues = checkRelations(collection, result.data);
		if (Object.keys(issues).length) return c.json({ error: 'invalid', issues }, 400);

		const { id, createdAt, updatedAt, ...data } = existing;
		const merged = { ...data, ...result.data };
		// the merged document must still have every required field
		const full = validate(collection, merged);
		if (!full.ok) return c.json({ error: 'invalid', issues: full.issues }, 400);

		updateRow.run(JSON.stringify(full.data), new Date().toISOString(), collection.slug, id);
		return c.json(findDoc(collection.slug, id));
	});

	api.delete('/:collection/:id', (c) => {
		const collection = c.get('collection');
		const { changes } = deleteRow.run(collection.slug, c.req.param('id'));
		if (!changes) return c.json({ error: 'not_found' }, 404);
		return c.body(null, 204);
	});

	app.route('/api', api);
	app.notFound((c) => c.json({ error: 'not_found' }, 404));
	return app;
}
