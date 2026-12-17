import { describe, expect, it } from 'vitest';
import { openDb } from './db.ts';
import { createWebhooks } from './webhooks.ts';

const day = 86_400_000;
// the first look is made when the webhooks are made, so a later one has to be an hour on
const later = () => Date.now() + 2 * 3_600_000;

describe('webhook delivery retention', () => {
	const setup = (options: { keepDays?: number | false } = {}) => {
		const db = openDb(':memory:');
		const webhooks = createWebhooks(db, {
			fetchFn: (async () => new Response(null)) as unknown as typeof fetch,
			...options,
		});
		const add = (status: string, ageDays: number) => {
			const at = new Date(Date.now() - ageDays * day).toISOString();
			const { lastInsertRowid } = db
				.prepare(
					'INSERT INTO webhook_deliveries (webhook_id, event, payload, status, attempts, next_attempt_at, created_at) VALUES (?, ?, ?, ?, 1, NULL, ?)',
				)
				.run('hook', 'ping', '{}', status, at);
			db.prepare(
				'INSERT INTO webhook_attempts (delivery_id, at, status_code, error, duration_ms) VALUES (?, ?, 200, NULL, 5)',
			).run(lastInsertRowid, at);
			return Number(lastInsertRowid);
		};
		const ids = (table: string, column = 'id') =>
			(db.prepare(`SELECT ${column} AS id FROM ${table} ORDER BY id`).all() as { id: number }[]).map((r) => r.id);
		return { db, webhooks, add, ids };
	};

	it('drops finished deliveries and their tries after 30 days, never a pending one', () => {
		const { webhooks, add, ids } = setup();
		add('success', 31);
		add('failed', 45);
		const oldPending = add('pending', 40);
		const recent = add('success', 5);
		webhooks.purge(later());
		expect(ids('webhook_deliveries')).toEqual([oldPending, recent]);
		expect(ids('webhook_attempts', 'delivery_id')).toEqual([oldPending, recent]);
		webhooks.stop();
	});

	it('follows keepDays, and keeps everything with false', () => {
		const few = setup({ keepDays: 2 });
		few.add('success', 3);
		const fresh = few.add('success', 1);
		few.webhooks.purge(later());
		expect(few.ids('webhook_deliveries')).toEqual([fresh]);
		few.webhooks.stop();

		const all = setup({ keepDays: false });
		all.add('success', 400);
		all.webhooks.purge(later());
		expect(all.ids('webhook_deliveries')).toHaveLength(1);
		all.webhooks.stop();
	});

	it('looks at most once an hour', () => {
		const { webhooks, add, ids } = setup();
		add('success', 40);
		webhooks.purge();
		expect(ids('webhook_deliveries')).toHaveLength(1);
		webhooks.purge(later());
		expect(ids('webhook_deliveries')).toHaveLength(0);
		webhooks.stop();
	});
});
