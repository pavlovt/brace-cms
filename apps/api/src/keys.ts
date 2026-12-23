import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { Controller, createToken, Delete, Get, inject, Post, UseGuards } from 'hino';
import { type Context, Hono } from 'hono';
import * as v from 'valibot';
import { note } from './audit.ts';
import { hashToken } from './auth.ts';
import { allow } from './engine.ts';

export type ApiKey = {
	id: string;
	name: string;
	/** `read` can only read; `write` can also create, change and delete. */
	access: 'read' | 'write';
	/** The collections it may use, or null for all of them. */
	collections: string[] | null;
	/** Reads the status of the environment (variable names, set or missing, non-secret values) and nothing more. */
	environment: boolean;
};

type KeyRow = {
	id: string;
	name: string;
	prefix: string;
	access: 'read' | 'write';
	collections: string | null;
	created_at: string;
	last_used_at: string | null;
	environment: number;
};

export const keyPrefix = 'bk_';

const toKey = (row: KeyRow) => ({
	id: row.id,
	name: row.name,
	prefix: row.prefix,
	access: row.access,
	collections: row.collections ? (JSON.parse(row.collections) as string[]) : null,
	createdAt: row.created_at,
	lastUsedAt: row.last_used_at,
	environment: row.environment === 1,
});

export function createKeys(db: DatabaseSync, collectionSlugs: string[]) {
	const listRows = db.prepare('SELECT * FROM api_keys ORDER BY created_at DESC');
	const insertRow = db.prepare(
		'INSERT INTO api_keys (id, name, prefix, key_hash, access, collections, created_at, environment) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
	);
	const deleteRow = db.prepare('DELETE FROM api_keys WHERE id = ?');
	const rowByHash = db.prepare('SELECT * FROM api_keys WHERE key_hash = ?');
	// at most one write a minute per key, so reads don't each cost a write
	const touch = db.prepare(
		'UPDATE api_keys SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)',
	);

	const newKey = v.object({
		name: v.pipe(v.string('Required'), v.trim(), v.nonEmpty('Required'), v.maxLength(100)),
		access: v.picklist(['read', 'write'], 'Must be read or write'),
		collections: v.nullish(
			v.pipe(
				v.array(v.picklist(collectionSlugs, 'Unknown collection')),
				v.minLength(1, 'Pick at least one collection, or none for all'),
			),
		),
		environment: v.nullish(v.boolean('Must be true or false')),
	});

	/** The key a token belongs to, or undefined when it is unknown or revoked. */
	const keyForToken = (token: string): ApiKey | undefined => {
		const row = rowByHash.get(hashToken(token)) as KeyRow | undefined;
		if (!row) return undefined;
		const now = Date.now();
		touch.run(new Date(now).toISOString(), row.id, new Date(now - 60_000).toISOString());
		const { id, name, access, collections, environment } = toKey(row);
		return { id, name, access, collections, environment };
	};

	/** Managing keys; the caller only mounts these for logged-in users. */
	const routes = new Hono();

	const list = (c: Context) => c.json((listRows.all() as unknown as KeyRow[]).map(toKey));

	const create = async (c: Context) => {
		const parsed = v.safeParse(newKey, await c.req.json());
		if (!parsed.success) return c.json({ error: 'invalid', issues: v.flatten(parsed.issues).nested }, 400);
		const { name, access, collections } = parsed.output;
		const environment = parsed.output.environment === true;
		const secret = keyPrefix + randomBytes(32).toString('base64url');
		const row: KeyRow = {
			id: randomUUID(),
			name,
			prefix: secret.slice(0, keyPrefix.length + 6),
			access,
			collections: collections ? JSON.stringify(collections) : null,
			created_at: new Date().toISOString(),
			last_used_at: null,
			environment: environment ? 1 : 0,
		};
		insertRow.run(
			row.id,
			row.name,
			row.prefix,
			hashToken(secret),
			row.access,
			row.collections,
			row.created_at,
			row.environment,
		);
		note(c, {
			action: 'key.create',
			collection: 'keys',
			entryId: row.id,
			details: { name, access, collections: collections ?? null, environment },
		});
		// the only time the key itself is returned
		return c.json({ ...toKey(row), key: secret }, 201);
	};

	const revoke = (c: Context<object, '/:id'>) => {
		const key = (listRows.all() as unknown as KeyRow[]).find((row) => row.id === c.req.param('id'));
		note(c, { action: 'key.revoke', collection: 'keys', entryId: c.req.param('id'), details: { name: key?.name } });
		const { changes } = deleteRow.run(c.req.param('id'));
		return changes ? c.body(null, 204) : c.json({ error: 'not_found' }, 404);
	};

	routes.get('/', list);
	routes.post('/', create);
	routes.delete('/:id', revoke);

	return { routes, keyForToken, handlers: { list, create, revoke } };
}

export const KEYS = createToken<ReturnType<typeof createKeys>>('keys');

@Controller('api/keys')
@UseGuards(allow('admins'))
export class KeysController {
	private keys = inject(KEYS).handlers;

	@Get()
	list(_: unknown, c: Context) {
		return this.keys.list(c);
	}

	@Post()
	create(_: unknown, c: Context) {
		return this.keys.create(c);
	}

	@Delete(':id')
	revoke(_: unknown, c: Context) {
		return this.keys.revoke(c);
	}
}
