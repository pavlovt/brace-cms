import { allow, handles } from './engine.ts';
import { Controller, createToken, inject, UseGuards, Delete, Get, Patch, Post } from 'hino';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { type Context, Hono } from 'hono';
import * as v from 'valibot';
import { note } from './audit.ts';
import { batchSize, inBatches, transaction } from './db.ts';
import { safeFetch, type SafeInit } from './safe-fetch.ts';

export const webhookEvents = [
	'entry.publish',
	'entry.unpublish',
	'entry.delete',
	'entry.stage',
	'release.publish',
	'form.submit',
] as const;
export type WebhookEvent = (typeof webhookEvents)[number] | 'ping';

/** Waits before the 2nd, 3rd, 4th and 5th tries; after the 5th the delivery has failed. */
export const retryDelaysMs = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3600_000];
const timeoutMs = 10_000;
const checkEveryMs = 30_000;
/** How long finished deliveries are kept unless `keepDays` says otherwise. */
export const defaultKeepDays = 30;

type WebhookRow = {
	id: string;
	name: string;
	url: string;
	events: string;
	secret: string;
	enabled: number;
	created_at: string;
};
type DeliveryRow = {
	id: number;
	webhook_id: string;
	event: string;
	payload: string;
	status: 'pending' | 'success' | 'failed';
	attempts: number;
	next_attempt_at: string | null;
	created_at: string;
	/** Where an automation's delivery goes; null for a webhook's, which has its own address. */
	url: string | null;
};
type AttemptRow = { at: string; status_code: number | null; error: string | null; duration_ms: number };

/** The request of a delivery made by someone other than a webhook, built when it is sent so no secret is stored. */
export type CustomRequest = (delivery: {
	event: string;
	payload: string;
}) => { url: string; init: SafeInit; allowPrivate: boolean } | undefined;

const toWebhook = (row: WebhookRow) => ({
	id: row.id,
	name: row.name,
	url: row.url,
	events: JSON.parse(row.events) as string[],
	secret: row.secret,
	enabled: row.enabled === 1,
	createdAt: row.created_at,
});

const isWebUrl = (url: string) => {
	try {
		return ['http:', 'https:'].includes(new URL(url).protocol);
	} catch {
		return false;
	}
};

const webhookInput = v.object({
	name: v.pipe(v.string('Required'), v.trim(), v.nonEmpty('Required'), v.maxLength(100)),
	url: v.pipe(v.string('Required'), v.trim(), v.check(isWebUrl, 'Must be a URL starting with http:// or https://')),
	events: v.pipe(
		v.array(v.picklist(webhookEvents, 'Unknown event'), 'Must be a list of events'),
		v.minLength(1, 'Pick at least one event'),
	),
	enabled: v.optional(v.boolean(), true),
});

/** The signature a receiver checks: HMAC-SHA256 of the raw body with the webhook's secret. */
export const sign = (secret: string, body: string) =>
	`sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

/**
 * Webhooks: who to call on which events, and the calls themselves with every try, retried with
 * waits that grow. A call to a private address is refused unless `allowPrivate`. Deliveries that have
 * finished are dropped with their tries after `keepDays`, `false` keeping them. `fetchFn` is for tests.
 * `custom` makes the request of a delivery that isn't a webhook's or an automation's, such as a cache purge,
 * when it is sent; it returns undefined for the others. What it throws is recorded as a failed try.
 */
export function createWebhooks(
	db: DatabaseSync,
	{
		fetchFn,
		allowPrivate = false,
		keepDays = defaultKeepDays,
		custom,
	}: { fetchFn?: typeof fetch; allowPrivate?: boolean; keepDays?: number | false; custom?: CustomRequest } = {},
) {
	const send = (url: string, init: SafeInit, allow = allowPrivate) =>
		fetchFn ? fetchFn(url, init as RequestInit) : safeFetch(url, { ...init, allowPrivate: allow });
	const listRows = db.prepare('SELECT * FROM webhooks ORDER BY created_at');
	const getRow = db.prepare('SELECT * FROM webhooks WHERE id = ?');
	const insertDelivery = db.prepare(
		"INSERT INTO webhook_deliveries (webhook_id, event, payload, status, attempts, next_attempt_at, created_at, url) VALUES (?, ?, ?, 'pending', 0, ?, ?, ?)",
	);
	const dueRows = db.prepare(
		"SELECT * FROM webhook_deliveries WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY id LIMIT 20",
	);
	const insertAttempt = db.prepare(
		'INSERT INTO webhook_attempts (delivery_id, at, status_code, error, duration_ms) VALUES (?, ?, ?, ?, ?)',
	);
	const finishDelivery = db.prepare(
		'UPDATE webhook_deliveries SET status = ?, attempts = ?, next_attempt_at = ? WHERE id = ?',
	);

	const oldFinished = db.prepare(
		"SELECT id FROM webhook_deliveries WHERE status != 'pending' AND created_at < ? LIMIT ?",
	);
	const dropAttempts = db.prepare('DELETE FROM webhook_attempts WHERE delivery_id = ?');
	const dropDelivery = db.prepare('DELETE FROM webhook_deliveries WHERE id = ?');
	let prunedAt = 0;

	/** Drops the finished deliveries that are too old, and their tries; looks at most once an hour. */
	function purge(now = Date.now()) {
		if (keepDays === false || now - prunedAt < 3_600_000) return;
		prunedAt = now;
		const before = new Date(now - keepDays * 86_400_000).toISOString();
		inBatches(db, () => {
			const ids = (oldFinished.all(before, batchSize) as { id: number }[]).map((r) => r.id);
			transaction(db, () => {
				for (const id of ids) {
					dropAttempts.run(id);
					dropDelivery.run(id);
				}
			});
			return ids.length;
		});
	}

	/** Deliveries being sent now, so the timer doesn't send one twice. */
	const sending = new Set<number>();

	async function attempt(delivery: DeliveryRow) {
		const started = Date.now();
		let statusCode: number | null = null;
		let error: string | null = null;
		let request: ReturnType<CustomRequest> = undefined;
		try {
			request = custom?.({ event: delivery.event, payload: delivery.payload });
		} catch (e) {
			error = (e as Error).message;
		}
		if (!request && !error) {
			// an automation's delivery has its own address and no secret to sign with
			const hook = delivery.url ? undefined : (getRow.get(delivery.webhook_id) as WebhookRow | undefined);
			const url = delivery.url ?? hook?.url;
			if (!url) return;
			const headers = {
				'content-type': 'application/json',
				'user-agent': 'brace-cms',
				'x-brace-event': delivery.event,
				'x-brace-delivery': String(delivery.id),
				...(hook ? { 'x-brace-signature': sign(hook.secret, delivery.payload) } : {}),
			};
			request = { url, init: { method: 'POST', headers, body: delivery.payload }, allowPrivate };
		}
		if (request) {
			try {
				const res = await send(
					request.url,
					{ ...request.init, signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' },
					request.allowPrivate,
				);
				statusCode = res.status;
				if (!res.ok) error = `HTTP ${res.status}`;
				await res.body?.cancel(); // the answer isn't read
			} catch (e) {
				error = (e as Error).name === 'TimeoutError' ? `No answer within ${timeoutMs / 1000} s` : (e as Error).message;
			}
		}
		// the database may have been closed while the call was under way
		if (!db.isOpen) return;
		const now = new Date();
		insertAttempt.run(delivery.id, now.toISOString(), statusCode, error, now.getTime() - started);
		const attempts = delivery.attempts + 1;
		if (!error) finishDelivery.run('success', attempts, null, delivery.id);
		else if (attempts > retryDelaysMs.length) finishDelivery.run('failed', attempts, null, delivery.id);
		else
			finishDelivery.run(
				'pending',
				attempts,
				new Date(now.getTime() + retryDelaysMs[attempts - 1]).toISOString(),
				delivery.id,
			);
	}

	/** Sends every delivery that is due. Returns when they have all been tried. */
	async function sendDue(now = new Date()) {
		if (!db.isOpen) return;
		const due = (dueRows.all(now.toISOString()) as unknown as DeliveryRow[]).filter((d) => !sending.has(d.id));
		await Promise.all(
			due.map(async (delivery) => {
				sending.add(delivery.id);
				try {
					await attempt(delivery);
				} finally {
					sending.delete(delivery.id);
				}
			}),
		);
	}

	/** Queues a call to every enabled webhook that listens for the event, and starts sending. */
	function emit(event: WebhookEvent, data: Record<string, unknown>, onlyWebhook?: string) {
		const payload = JSON.stringify({ event, ...data, occurredAt: new Date().toISOString() });
		const now = new Date().toISOString();
		for (const row of listRows.all() as unknown as WebhookRow[]) {
			const hook = toWebhook(row);
			const wanted = onlyWebhook ? hook.id === onlyWebhook : hook.enabled && hook.events.includes(event);
			if (wanted) insertDelivery.run(hook.id, event, payload, now, now, null);
		}
		// once the caller's transaction is done, as none spans an await: one that is rolled back sends nothing
		queueMicrotask(() => {
			if (db.isOpen) void sendDue();
		});
	}

	/** Queues a call to an address of its own, as automations make them, and returns the delivery's number. */
	function enqueue(url: string, body: unknown, owner: string) {
		const now = new Date().toISOString();
		const { lastInsertRowid } = insertDelivery.run(owner, 'automation', JSON.stringify(body), now, now, url);
		setImmediate(() => {
			if (db.isOpen) void sendDue();
		});
		return Number(lastInsertRowid);
	}

	/**
	 * Queues a delivery that `custom` makes the request of when it is sent, such as a cache purge, and returns
	 * its number. The payload is stored and shown in the log, so it must hold no secret.
	 */
	function enqueueCustom(owner: string, event: string, payload: unknown) {
		const now = new Date().toISOString();
		const { lastInsertRowid } = insertDelivery.run(owner, event, JSON.stringify(payload), now, now, null);
		setImmediate(() => {
			if (db.isOpen) void sendDue();
		});
		return Number(lastInsertRowid);
	}

	// deliveries waiting for a retry, or left over from before a restart
	const timer = setInterval(() => {
		void sendDue();
		purge();
	}, checkEveryMs);
	timer.unref();
	void sendDue();
	purge();

	/** The newest `limit` deliveries of a webhook or owner (such as `cache-purge`), each with its tries. */
	const deliveriesOf = (owner: string, limit = 50) => {
		const rows = db
			.prepare('SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY id DESC LIMIT ?')
			.all(owner, limit) as unknown as DeliveryRow[];
		const attemptsOf = db.prepare(
			'SELECT at, status_code, error, duration_ms FROM webhook_attempts WHERE delivery_id = ? ORDER BY id',
		);
		return rows.map((d) => ({
			id: d.id,
			event: d.event,
			status: d.status,
			attempts: (attemptsOf.all(d.id) as unknown as AttemptRow[]).map((a) => ({
				at: a.at,
				statusCode: a.status_code,
				error: a.error,
				durationMs: a.duration_ms,
			})),
			nextAttemptAt: d.next_attempt_at,
			createdAt: d.created_at,
			payload: JSON.parse(d.payload),
		}));
	};

	/** Managing webhooks and reading their deliveries; mounted for logged-in users only. */
	const routes = new Hono();

	const getRoot = handles('/', (c) => c.json((listRows.all() as unknown as WebhookRow[]).map(toWebhook)));

	const postRoot = handles('/', async (c) => {
		const parsed = v.safeParse(webhookInput, await c.req.json());
		if (!parsed.success) return c.json({ error: 'invalid', issues: v.flatten(parsed.issues).nested }, 400);
		const { name, url, events, enabled } = parsed.output;
		const id = randomUUID();
		db.prepare(
			'INSERT INTO webhooks (id, name, url, events, secret, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
		).run(
			id,
			name,
			url,
			JSON.stringify(events),
			randomBytes(24).toString('base64url'),
			enabled ? 1 : 0,
			new Date().toISOString(),
		);
		note(c, { action: 'webhook.create', collection: 'webhooks', entryId: id, details: { name, url, events, enabled } });
		return c.json(toWebhook(getRow.get(id) as WebhookRow), 201);
	});

	const patchId = handles('/:id', async (c) => {
		const row = getRow.get(c.req.param('id')) as WebhookRow | undefined;
		if (!row) return c.json({ error: 'not_found' }, 404);
		const parsed = v.safeParse(v.partial(webhookInput), await c.req.json());
		if (!parsed.success) return c.json({ error: 'invalid', issues: v.flatten(parsed.issues).nested }, 400);
		const next = { ...toWebhook(row), ...parsed.output };
		db.prepare('UPDATE webhooks SET name = ?, url = ?, events = ?, enabled = ? WHERE id = ?').run(
			next.name,
			next.url,
			JSON.stringify(next.events),
			next.enabled ? 1 : 0,
			row.id,
		);
		note(c, {
			action: 'webhook.update',
			collection: 'webhooks',
			entryId: row.id,
			details: { name: next.name, fields: Object.keys(parsed.output) },
		});
		return c.json(toWebhook(getRow.get(row.id) as WebhookRow));
	});

	const deleteId = handles('/:id', (c) => {
		const id = c.req.param('id');
		const found = getRow.get(id) as WebhookRow | undefined;
		note(c, {
			action: 'webhook.delete',
			collection: 'webhooks',
			entryId: id,
			details: { name: found?.name, url: found?.url },
		});
		const { changes } = transaction(db, () => {
			db.prepare(
				'DELETE FROM webhook_attempts WHERE delivery_id IN (SELECT id FROM webhook_deliveries WHERE webhook_id = ?)',
			).run(id);
			db.prepare('DELETE FROM webhook_deliveries WHERE webhook_id = ?').run(id);
			return db.prepare('DELETE FROM webhooks WHERE id = ?').run(id);
		});
		return changes ? c.body(null, 204) : c.json({ error: 'not_found' }, 404);
	});

	const postIdTest = handles('/:id/test', (c) => {
		const id = c.req.param('id');
		if (!getRow.get(id)) return c.json({ error: 'not_found' }, 404);
		emit('ping', {}, id);
		note(c, { action: 'webhook.test', collection: 'webhooks', entryId: id });
		return c.json({ ok: true }, 202);
	});

	/** The newest 50 deliveries of a webhook, each with its tries. */
	const getIdDeliveries = handles('/:id/deliveries', (c) => c.json(deliveriesOf(c.req.param('id'))));

	/** Sends a delivery's payload again, as a new delivery. */
	const postDeliveriesDeliveryResend = handles('/deliveries/:delivery/resend', (c) => {
		const old = db.prepare('SELECT * FROM webhook_deliveries WHERE id = ?').get(Number(c.req.param('delivery'))) as
			| DeliveryRow
			| undefined;
		if (!old) return c.json({ error: 'not_found' }, 404);
		const now = new Date().toISOString();
		insertDelivery.run(old.webhook_id, old.event, old.payload, now, now, old.url);
		note(c, {
			action: 'webhook.resend',
			collection: 'webhooks',
			entryId: old.webhook_id,
			details: { event: old.event },
		});
		void sendDue();
		return c.json({ ok: true }, 202);
	});

	routes.get('/', getRoot);
	routes.post('/', postRoot);
	routes.patch('/:id', patchId);
	routes.delete('/:id', deleteId);
	routes.post('/:id/test', postIdTest);
	routes.get('/:id/deliveries', getIdDeliveries);
	routes.post('/deliveries/:delivery/resend', postDeliveriesDeliveryResend);
	const handlers = { getRoot, postRoot, patchId, deleteId, postIdTest, getIdDeliveries, postDeliveriesDeliveryResend };

	/** Stops the timer that sends what waits for a retry. */
	const stop = () => clearInterval(timer);

	return { routes, handlers, emit, enqueue, enqueueCustom, deliveriesOf, sendDue, purge, stop };
}

export const WEBHOOKS = createToken<ReturnType<typeof createWebhooks>>('webhooks');

@Controller('api/webhooks')
@UseGuards(allow('admins'))
export class WebhooksController {
	private handlers = inject(WEBHOOKS).handlers;

	@Get()
	getRoot(_: unknown, c: Context) {
		return this.handlers.getRoot(c);
	}

	@Post()
	postRoot(_: unknown, c: Context) {
		return this.handlers.postRoot(c);
	}

	@Patch(':id')
	patchId(_: unknown, c: Context) {
		return this.handlers.patchId(c);
	}

	@Delete(':id')
	deleteId(_: unknown, c: Context) {
		return this.handlers.deleteId(c);
	}

	@Post(':id/test')
	postIdTest(_: unknown, c: Context) {
		return this.handlers.postIdTest(c);
	}

	@Get(':id/deliveries')
	getIdDeliveries(_: unknown, c: Context) {
		return this.handlers.getIdDeliveries(c);
	}

	@Post('deliveries/:delivery/resend')
	postDeliveriesDeliveryResend(_: unknown, c: Context) {
		return this.handlers.postDeliveriesDeliveryResend(c);
	}
}
