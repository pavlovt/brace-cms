import { allow, handles } from './engine.ts';
import { Controller, createToken, inject, UseGuards, Get } from 'hino';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { getConnInfo } from '@hono/node-server/conninfo';
import { Hono, type Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { batchSize, inBatches } from './db.ts';
import { forwardedHop, trustedHops } from './proxy.ts';

/** What a handler notes for the audit log; the middleware adds who, when and from where. */
export type AuditNote = {
	/** Such as `entry.update`, `user.invite` or `auth.login_failed`. */
	action: string;
	collection?: string | null;
	entryId?: string | null;
	details?: Record<string, unknown> | null;
	/** Who did it, when the request carries no session or key yet, as for logging in. */
	actor?: string;
	/** Written even when the response is an error, as for a failed login. */
	always?: boolean;
	/** Without the address and browser of the request: a guest's, which isn't kept longer than its purpose needs. */
	withoutAddress?: boolean;
};

/** Who made a change: a user, an API key, the server itself (schedules, releases), or no one known. */
export type Actor = { type: 'user' | 'key' | 'system' | 'anonymous'; name: string | null; id: string | null };

type AuditRow = {
	id: number;
	at: string;
	actor_type: Actor['type'];
	actor: string | null;
	actor_id: string | null;
	action: string;
	collection: string | null;
	entry_id: string | null;
	details: string | null;
	ip: string | null;
	user_agent: string | null;
};

const toEntry = (row: AuditRow) => ({
	id: row.id,
	at: row.at,
	actor: { type: row.actor_type, name: row.actor, id: row.actor_id },
	action: row.action,
	collection: row.collection,
	entryId: row.entry_id,
	details: row.details ? (JSON.parse(row.details) as Record<string, unknown>) : null,
	ip: row.ip,
	userAgent: row.user_agent,
});

/** Notes an action for the audit log; the middleware writes it once the response is known. */
export const note = (c: Context, value: AuditNote) => c.set('audit' as never, value as never);

const maxLimit = 200;

/**
 * The audit log: who changed what, when and from where. Reads aren't logged. A run of autosaves
 * by one person on one entry stays one row, whose time moves forward.
 */
export function createAudit(
	db: DatabaseSync,
	{
		days = 365,
		trustProxy = false,
		actorOf,
	}: { days?: number; trustProxy?: boolean | number; actorOf: (c: Context) => Actor },
) {
	const insert = db.prepare(
		'INSERT INTO audit_log (at, actor_type, actor, actor_id, action, collection, entry_id, details, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
	);
	const lastForEntry = db.prepare(
		'SELECT * FROM audit_log WHERE collection = ? AND entry_id = ? ORDER BY id DESC LIMIT 1',
	);
	const touch = db.prepare('UPDATE audit_log SET at = ?, details = ? WHERE id = ?');
	const prune = db.prepare('DELETE FROM audit_log WHERE id IN (SELECT id FROM audit_log WHERE at < ? LIMIT ?)');
	let prunedAt = 0;

	/** Writes one row. `from` is where the request came from, when there was one. */
	function write(
		actor: Actor,
		value: AuditNote,
		from: { ip: string | null; userAgent: string | null } = { ip: null, userAgent: null },
	) {
		const now = Date.now();
		const at = new Date(now).toISOString();
		if (now - prunedAt > 86_400_000) {
			const before = new Date(now - days * 86_400_000).toISOString();
			inBatches(db, () => Number(prune.run(before, batchSize).changes));
			prunedAt = now;
		}
		if (value.action === 'entry.autosave' && value.collection && value.entryId) {
			const last = lastForEntry.get(value.collection, value.entryId) as AuditRow | undefined;
			if (last?.action === 'entry.autosave' && last.actor_type === actor.type && last.actor === actor.name) {
				// the run goes on: the same row, with every field changed in it
				const before = (last.details ? JSON.parse(last.details).fields : []) as string[];
				const fields = [...new Set([...before, ...((value.details?.fields as string[]) ?? [])])];
				touch.run(at, JSON.stringify({ ...value.details, fields }), last.id);
				return;
			}
		}
		insert.run(
			at,
			actor.type,
			actor.name,
			actor.id,
			value.action,
			value.collection ?? null,
			value.entryId ?? null,
			value.details ? JSON.stringify(value.details) : null,
			from.ip,
			from.userAgent,
		);
	}

	/**
	 * The client's address. An in-process call from the admin (`braceAdmin`) sends the browser's
	 * address in `X-Forwarded-For`. Direct HTTP calls ignore `X-Forwarded-For` unless `trustProxy`
	 * is enabled: `true` uses the rightmost hop, and an integer `n` uses the `n`-th hop from the right.
	 */
	function addressOf(c: Context): string | null {
		let remote: string | null = null;
		try {
			remote = getConnInfo(c).remote.address?.trim() || null;
		} catch {
			// no socket, as in tests
		}
		const header = c.req.header('x-forwarded-for');
		// a call from the admin in the same process has no socket, and sends the browser's address itself
		const fromAdmin = (c.env as { braceAdmin?: boolean } | undefined)?.braceAdmin === true;
		if (fromAdmin) {
			const client = header
				?.split(',')
				.map((s) => s.trim())
				.filter(Boolean)[0];
			return client ?? remote;
		}
		return forwardedHop(header, trustedHops(trustProxy)) ?? remote;
	}

	/** Writes what the handler noted, once the change has been made; requests that change something without a note get a plain row. */
	const middleware = createMiddleware(async (c, next) => {
		await next();
		const method = c.req.method;
		// reads aren't logged, but an action that must be (a visitor's data export) asks to be
		const asked = c.get('audit' as never) as AuditNote | undefined;
		if ((method === 'GET' || method === 'HEAD' || method === 'OPTIONS') && !(asked?.always && c.res.status < 400))
			return;
		// every MCP message is a POST, and the changes one makes are requests of their own
		if (c.req.path === '/api/mcp') return;
		// asks what a change would do, and changes nothing
		if (c.req.path === '/api/builder/preview') return;
		// nothing about a visitor who sends a form is kept but what they sent, not even that they did
		if (method === 'POST' && /^\/api\/forms\/[^/]+$/.test(c.req.path)) return;
		// a lock, renewed every half minute while an entry is open, changes no content
		if (/^\/api\/[^/]+\/[^/]+\/lock$/.test(c.req.path)) return;
		const noted = c.get('audit' as never) as AuditNote | undefined;
		const ok = c.res.status < 400;
		if (!noted && !ok) return;
		if (noted && !ok && !noted.always) return;
		const value: AuditNote = noted ?? { action: `${method} ${c.req.path}` };
		const actor = actorOf(c);
		const who: Actor =
			value.actor && actor.type === 'anonymous' ? { type: 'anonymous', name: value.actor, id: null } : actor;
		write(
			who,
			value,
			value.withoutAddress
				? undefined
				: { ip: addressOf(c), userAgent: c.req.header('user-agent')?.slice(0, 300) ?? null },
		);
	});

	/** Reading the log; the caller mounts this for admins only. */
	const routes = new Hono();
	const getRoot = handles('/', (c) => {
		const where: string[] = [];
		const params: SQLInputValue[] = [];
		const filters: [string, string][] = [
			['collection', 'collection = ?'],
			['entry', 'entry_id = ?'],
			['actor', 'actor = ?'],
			['from', 'at >= ?'],
			['to', 'at < ?'],
		];
		for (const [query, sql] of filters) {
			const value = c.req.query(query);
			if (value) {
				where.push(sql);
				params.push(value);
			}
		}
		// `entry` matches every action on entries, `entry.publish` just that one
		const action = c.req.query('action');
		if (action) {
			where.push(action.includes('.') ? 'action = ?' : "action LIKE ? || '.%'");
			params.push(action);
		}
		const limit = Math.min(Math.max(Number(c.req.query('limit')) || 50, 1), maxLimit);
		const page = Math.max(Number(c.req.query('page')) || 1, 1);
		const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
		const { total } = db.prepare(`SELECT count(*) AS total FROM audit_log ${whereSql}`).get(...params) as {
			total: number;
		};
		const rows = db
			.prepare(`SELECT * FROM audit_log ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`)
			.all(...params, limit, (page - 1) * limit) as unknown as AuditRow[];
		return c.json({ docs: rows.map(toEntry), total, page, limit });
	});

	routes.get('/', getRoot);
	const handlers = { getRoot };

	return { write, middleware, routes, handlers, addressOf };
}

export const AUDIT = createToken<ReturnType<typeof createAudit>>('audit');

@Controller('api/audit')
@UseGuards(allow('admins'))
export class AuditController {
	private handlers = inject(AUDIT).handlers;

	@Get()
	getRoot(_: unknown, c: Context) {
		return this.handlers.getRoot(c);
	}
}
