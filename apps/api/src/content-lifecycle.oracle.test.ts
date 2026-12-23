// Trial of @tanstack/oracles: generated sequences of content operations, checked against a small model.
import fc from 'fast-check';
import { differs, oracleProperty, pass, type Observation } from '@tanstack/oracles';
import { defineConfig } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

// No unique fields, so a restore can never clash with a newer entry.
const config = defineConfig({
	collections: [{ slug: 'posts', useAsTitle: 'title', fields: [{ name: 'title', type: 'text' }] }],
});

const title = fc.constantFrom('Alpha', 'Beta', 'Gamma', 'Delta');
// `pick` names an earlier created entry by position (modulo how many exist); with none, it names a missing id.
const step = fc.oneof(
	fc.record({ op: fc.constant('create' as const), title }),
	fc.record({ op: fc.constant('update' as const), pick: fc.nat(5), title }),
	fc.record({ op: fc.constant('delete' as const), pick: fc.nat(5) }),
	fc.record({ op: fc.constant('restore' as const), pick: fc.nat(5) }),
	fc.record({ op: fc.constant('read' as const), pick: fc.nat(5) }),
	fc.record({ op: fc.constant('list' as const) }),
	fc.record({ op: fc.constant('trash' as const) }),
);
type Step = typeof step extends fc.Arbitrary<infer S> ? S : never;
type History = ReadonlyArray<Step>;

type Seen = { status: number; title?: string; titles?: string[]; total?: number };
type Expected = { steps: Seen[]; restored: boolean };

const at = (n: number, pick: number) => (n === 0 ? -1 : pick % n);

oracleProperty({
	id: 'content-lifecycle',
	law: {
		statement:
			'An entry is live after create or restore and trashed after delete. Live entries can be read, updated, deleted and listed; trashed or missing ones answer 404 to all of these, and only trashed ones can be restored, coming back with their last title. The trash lists exactly the trashed entries, by their last title.',
		authority: 'apps/api/src/trash.test.ts and the trash section of the API docs',
		limits:
			'One collection, drafts only, an admin caller; no publishing, versions, unique fields, purge or permanent delete.',
	},
	histories: {
		arbitrary: fc.array(step, { minLength: 1, maxLength: 12 }),
		runs: 25,
		fixedSeeds: [1],
		states: ['restored'],
		constructed: [
			{
				name: 'delete then restore',
				enters: ['restored'],
				build: (generated) => [
					{ op: 'create', title: 'Alpha' },
					{ op: 'delete', pick: 0 },
					{ op: 'restore', pick: 0 },
					// stays within the arbitrary's 12 steps, so failures can still shrink
					...generated.slice(0, 9),
				],
			},
		],
	},
	owns: ['src/trash.ts'],
	model: (history: History): Expected => {
		const entries: { title: string; live: boolean }[] = [];
		let restored = false;
		const steps = history.map((s): Seen => {
			if (s.op === 'create') {
				entries.push({ title: s.title, live: true });
				return { status: 201, title: s.title };
			}
			if (s.op === 'list') {
				const titles = entries
					.filter((e) => e.live)
					.map((e) => e.title)
					.sort();
				return { status: 200, titles, total: titles.length };
			}
			if (s.op === 'trash')
				return {
					status: 200,
					titles: entries
						.filter((e) => !e.live)
						.map((e) => e.title)
						.sort(),
				};
			const e = entries[at(entries.length, s.pick)];
			if (s.op === 'restore') {
				if (!e || e.live) return { status: 404 };
				e.live = true;
				restored = true;
				return { status: 200 };
			}
			if (!e || !e.live) return { status: 404 };
			if (s.op === 'update') e.title = s.title;
			if (s.op === 'delete') {
				e.live = false;
				return { status: 204 };
			}
			return { status: 200, title: e.title };
		});
		return { steps, restored };
	},
	reached: (_history, _trace, expected) => (expected.restored ? ['restored'] : []),
	driver: async (history, observe) => {
		const app = await createApp({ config, db: openDb(':memory:') });
		let token = '';
		const send = async (method: string, path: string, body?: unknown) => {
			const res = await app.request(path, {
				method,
				headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
				body: body === undefined ? undefined : JSON.stringify(body),
			});
			return { status: res.status, body: res.status === 204 ? null : ((await res.json()) as any) };
		};
		token = (await send('POST', '/api/auth/setup', { email: 'admin@example.com', password: 'correct horse' })).body
			.token;

		const ids: string[] = [];
		const idOf = (pick: number) => ids[at(ids.length, pick)] ?? 'missing';
		for (const [i, s] of history.entries()) {
			const checkpoint = `step ${i}`;
			if (s.op === 'create') {
				const res = await send('POST', '/api/posts', { title: s.title });
				if (res.status === 201) ids.push(res.body.id);
				observe(checkpoint, { status: res.status, title: res.body?.title });
			} else if (s.op === 'list') {
				const res = await send('GET', '/api/posts?draft=1&limit=100');
				const titles = (res.body.docs as { title: string }[]).map((d) => d.title).sort();
				observe(checkpoint, { status: res.status, titles, total: res.body.total });
			} else if (s.op === 'trash') {
				const res = await send('GET', '/api/trash');
				const titles = Array.isArray(res.body)
					? (res.body as { title: string }[]).map((t) => t.title).sort()
					: undefined;
				observe(checkpoint, { status: res.status, titles });
			} else if (s.op === 'update') {
				const res = await send('PATCH', `/api/posts/${idOf(s.pick)}`, { title: s.title });
				observe(checkpoint, { status: res.status });
			} else if (s.op === 'delete') {
				observe(checkpoint, { status: (await send('DELETE', `/api/posts/${idOf(s.pick)}`)).status });
			} else if (s.op === 'restore') {
				observe(checkpoint, { status: (await send('POST', `/api/trash/posts/${idOf(s.pick)}/restore`)).status });
			} else {
				const res = await send('GET', `/api/posts/${idOf(s.pick)}?draft=1`);
				observe(checkpoint, res.status === 200 ? { status: 200, title: res.body.title } : { status: res.status });
			}
		}
	},
	check: (history, observations: ReadonlyArray<Observation>, expected) => {
		for (const [i, s] of history.entries()) {
			const checkpoint = `step ${i}`;
			const seen = observations.find((o) => o.checkpoint === checkpoint)?.value as Seen | undefined;
			const owed = expected.steps[i]!;
			// an update's answer body is not part of the law, only its status
			const actual = s.op === 'update' && seen ? { status: seen.status } : seen;
			const verdict = differs(checkpoint, s.op, actual, s.op === 'update' ? { status: owed.status } : owed);
			if (verdict) return verdict;
		}
		return pass;
	},
	calibrations: [
		{
			name: 'a restore that answers 404',
			law: 'restore',
			history: { constructed: 'delete then restore' },
			corrupt: (trace) => trace.map((o) => (o.checkpoint === 'step 2' ? { ...o, value: { status: 404 } } : o)),
		},
	],
});
