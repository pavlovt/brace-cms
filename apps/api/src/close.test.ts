import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { createScheduler } from './schedules.ts';
import { createWebhooks } from './webhooks.ts';

// Closing the app, as `cms.close()` does on a shutdown: no timer may reach for the database afterwards.
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('the scheduler', () => {
	it('stops its timer on stop()', async () => {
		const db = openDb(':memory:');
		const run = vi.fn(async () => {});
		const scheduler = createScheduler(db, run, async () => {});
		scheduler.add('pages', 'p1', 'publish', new Date(Date.now() + 1_000), null);
		scheduler.stop();
		expect(vi.getTimerCount()).toBe(0);
		await vi.advanceTimersByTimeAsync(120_000);
		expect(run).not.toHaveBeenCalled();
		// adding after the stop doesn't start it again
		scheduler.add('pages', 'p2', 'publish', new Date(Date.now() + 1_000), null);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('does nothing when its database was closed under it', async () => {
		const db = openDb(':memory:');
		const run = vi.fn(async () => {});
		const scheduler = createScheduler(db, run, async () => {});
		scheduler.add('pages', 'p1', 'publish', new Date(Date.now() + 1_000), null);
		db.close();
		await vi.advanceTimersByTimeAsync(120_000);
		expect(run).not.toHaveBeenCalled();
	});
});

describe('webhooks', () => {
	it('stop their timer on stop()', () => {
		const webhooks = createWebhooks(openDb(':memory:'), { fetchFn: vi.fn() as never });
		expect(vi.getTimerCount()).toBe(1);
		webhooks.stop();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('send nothing when the database was closed under them', async () => {
		const db = openDb(':memory:');
		const fetchFn = vi.fn();
		createWebhooks(db, { fetchFn: fetchFn as never });
		db.close();
		await vi.advanceTimersByTimeAsync(120_000);
		expect(fetchFn).not.toHaveBeenCalled();
	});
});

describe('createApp', () => {
	it('close() stops the timers, so the database can be closed without errors after it', async () => {
		const db = openDb(':memory:');
		const app = await createApp({
			config: defineConfig({ collections: [{ slug: 'pages', fields: [{ name: 'title', type: 'text' }] }] }),
			db,
		});
		expect(typeof app.close).toBe('function');
		const before = vi.getTimerCount();
		app.close();
		// the scheduler's and the webhooks' timers are gone
		expect(vi.getTimerCount()).toBeLessThan(before);
		db.close();
		await vi.advanceTimersByTimeAsync(120_000);
	});
});
