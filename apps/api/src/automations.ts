// Automations: when something happens, check the conditions, then run the actions one by one. The
// conditions are checked as it happens; the actions run afterwards, from a table, so a restart
// doesn't lose them.
import { allow, handles } from './engine.ts';
import { Controller, createToken, inject, UseGuards, Delete, Get, Patch, Post } from 'hino';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { Hono, type Context } from 'hono';
import {
	checkAutomation,
	emailAllowed,
	kindOf,
	localeInfo,
	slugify,
	type Automation,
	type AutomationAction,
	type AutomationEvent,
	type Collection,
	type Config,
	type FilterKind,
} from '@brace-cms/schema';
import { note } from './audit.ts';
import { collectionTag, listTag, tagPattern } from './cache.ts';
import { batchSize, inBatches, transaction } from './db.ts';
import type { User } from './auth.ts';

/**
 * Whether a call to another server (a webhook, or an automation's) leaves an entry of the collection out whole. It
 * has no reader whose rights could be checked, so a collection with an `access.read` rule is left out whatever the
 * rule says, as a field with one is; and so are the shop's orders, which hold customers' details whatever rules they
 * were given. Only the collection and the id are sent.
 */
export const sealedForWebhooks = (config: Pick<Config, 'shop'>, collection: Pick<Collection, 'slug' | 'access'>) =>
	typeof collection.access?.read === 'function' || collection.slug === config.shop?.orders;

/** An automation never starts one more than this many in a row. */
const maxChain = 3;
const keptRuns = 1000;
const checkEveryMs = 60_000;

/** What happened, as the actions and the placeholders see it. */
export type Trigger = {
	event: AutomationEvent;
	site: string | null;
	/** Who made the change; null for a schedule, a visitor or the system. */
	user: { email: string; role: string } | null;
	collection?: string;
	id?: string;
	entry?: Record<string, unknown>;
	form?: string;
	submission?: { id: string | null; data: Record<string, unknown>; createdAt: string };
	release?: { id: string; name: string };
	stage?: string;
	from?: string;
	/** The names of the fields this change touched. Not stored. */
	changed?: string[];
};

/** Set on changes an automation makes, to keep them from going round in circles. */
export type Chain = { depth: number; chain: boolean };

export type Actor = Chain & { user: User };

type Found = { id: string; source: 'config' | 'db'; definition: Automation };
type RunStatus = 'pending' | 'success' | 'failed' | 'skipped';
type RunRow = {
	id: number;
	automation_id: string;
	source: 'config' | 'db';
	trigger: string;
	status: RunStatus;
	step: number;
	log: string;
	created_at: string;
	finished_at: string | null;
};
type DefinitionRow = { id: string; definition: string; created_at: string };
type LogLine = { action: string; ok: boolean; error?: string; delivery?: number };
type Stored = Trigger & { depth: number; at: string };

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
const isEmpty = (value: unknown) =>
	value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length);
const lower = (text: string) => text.replace(/[A-Z]+/g, (part) => part.toLowerCase());

/** One condition, with the meaning the same operator has in `where`. */
export function holds(kind: FilterKind, op: string, value: unknown, wanted: unknown): boolean {
	if (op === 'exists') return !isEmpty(value) === wanted;
	const list = Array.isArray(wanted) ? wanted : [wanted];
	if (kind === 'ids') {
		const found = Array.isArray(value) && value.some((one) => list.includes(one));
		return op === 'nin' ? !found : found;
	}
	const missing = value === undefined || value === null;
	if (op === 'ne') return value !== wanted;
	if (op === 'nin') return missing || !list.includes(value);
	if (missing) return false;
	if (op === 'contains') return typeof value === 'string' && lower(value).includes(lower(String(wanted)));
	if (kind === 'datetime') {
		const at = Date.parse(String(value));
		const times = list.map((one) => Date.parse(String(one)));
		if (op === 'eq' || op === 'in') return times.includes(at);
		value = at;
		wanted = times[0];
	}
	if (op === 'eq' || op === 'in') return list.includes(value);
	const [a, b] = [value as number | string, wanted as number | string];
	return op === 'lt' ? a < b : op === 'lte' ? a <= b : op === 'gt' ? a > b : a >= b;
}

/** The text of a placeholder replaced by what it names; a text that is only a placeholder keeps the value's type. */
export function render(input: unknown, values: Record<string, unknown>): unknown {
	const lookup = (path: string) =>
		path
			.split('.')
			.reduce<unknown>((at, key) => (isObject(at) && Object.hasOwn(at, key) ? at[key] : undefined), values);
	const text = (value: unknown) =>
		value === undefined || value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
	if (typeof input === 'string') {
		const whole = input.match(/^\{\{\s*([\w.-]+)\s*\}\}$/);
		if (whole) return lookup(whole[1]) ?? '';
		return input.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, path: string) => text(lookup(path)));
	}
	if (Array.isArray(input)) return input.map((one) => render(one, values));
	if (isObject(input))
		return Object.fromEntries(Object.entries(input).map(([key, value]) => [key, render(value, values)]));
	return input;
}

/** The start of the newest hour, day or week of a schedule that has begun by `now`, in UTC. */
export function slotOf({ every, at = '00:00' }: Automation['on'], now: Date): string {
	const slot = new Date(now);
	slot.setUTCSeconds(0, 0);
	if (every === 'hour') slot.setUTCMinutes(0);
	else {
		const [hours, minutes] = at.split(':').map(Number);
		slot.setUTCHours(hours, minutes);
		// back to Monday
		if (every === 'week') slot.setUTCDate(slot.getUTCDate() - ((slot.getUTCDay() + 6) % 7));
		if (slot > now) slot.setUTCDate(slot.getUTCDate() - (every === 'week' ? 7 : 1));
	}
	return slot.toISOString();
}

export function createAutomations(
	db: DatabaseSync,
	{
		config,
		mail,
		enqueueWebhook,
		call,
		entry,
		mayRun,
		roleMay,
		mayPurge,
		purge,
		audit,
	}: {
		config: Config;
		mail: (message: { to: string[]; subject: string; text: string }, about: string) => void;
		/** Queues a webhook delivery and returns its number. */
		enqueueWebhook: (url: string, payload: unknown, owner: string) => number;
		/** A request to the API from inside the process, made as the automation. */
		call: (path: string, init: RequestInit, as: Actor) => Promise<Response>;
		/** An entry as its draft is, with its stage and site. */
		entry: (collection: string, id: string) => { doc: Record<string, unknown>; site: string | null } | undefined;
		/** Whether this caller may run an automation on this entry by hand, or, without an id, see which there are. */
		mayRun: (c: Context, collection: string, id: string | null) => Promise<boolean>;
		/** Whether a role may do this to the entries of a collection. */
		roleMay: (role: string, collection: string, action: 'create' | 'update' | 'publish') => boolean;
		/** Whether a role may purge the CDN's cache: the `cache` permission. */
		mayPurge: (role: string) => boolean;
		/** Queues the purge of these cache tags and returns the numbers of its deliveries. */
		purge: (tags: string[]) => number[];
		audit: (name: string, status: RunStatus, trigger: Trigger, automationId: string) => void;
	},
) {
	const defaultLocale = localeInfo(config)?.defaultLocale;
	const inConfig: Found[] = (config.automations ?? []).map((definition) => ({
		id: `config:${slugify(definition.name)}`,
		source: 'config',
		definition,
	}));
	const rows = db.prepare('SELECT * FROM automations ORDER BY created_at');
	const rowById = db.prepare('SELECT * FROM automations WHERE id = ?');
	const insertRun = db.prepare(
		"INSERT INTO automation_runs (automation_id, source, trigger, status, step, log, created_at) VALUES (?, ?, ?, 'pending', 0, '[]', ?)",
	);
	const nextRun = db.prepare("SELECT * FROM automation_runs WHERE status = 'pending' ORDER BY id LIMIT 1");
	const saveRun = db.prepare('UPDATE automation_runs SET step = ?, log = ? WHERE id = ?');
	const endRun = db.prepare(
		'UPDATE automation_runs SET status = ?, step = ?, log = ?, trigger = ?, finished_at = ? WHERE id = ?',
	);
	const runsOf = db.prepare('SELECT * FROM automation_runs WHERE automation_id = ? ORDER BY id DESC LIMIT ?');

	const fromRow = (row: DefinitionRow): Found => ({ id: row.id, source: 'db', definition: JSON.parse(row.definition) });
	const all = (): Found[] => [...inConfig, ...(rows.all() as unknown as DefinitionRow[]).map(fromRow)];
	const find = (id: string): Found | undefined => {
		const row = rowById.get(id) as DefinitionRow | undefined;
		return row ? fromRow(row) : inConfig.find((a) => a.id === id);
	};
	const enabled = () => all().filter((a) => a.definition.enabled !== false);

	/** A document with each localized value replaced by that of the default locale. */
	const flat = (doc: Record<string, unknown>, fields: { name: string; localized?: boolean }[]) => {
		const out = { ...doc };
		for (const field of fields) {
			const value = out[field.name];
			if (field.localized && defaultLocale && isObject(value)) out[field.name] = value[defaultLocale];
		}
		return out;
	};
	const fieldsOf = (trigger: Trigger) =>
		(trigger.form
			? config.forms?.find((f) => f.slug === trigger.form)?.fields
			: config.collections.find((c) => c.slug === trigger.collection)?.fields) ?? [];

	/** Each condition of an automation with whether it holds for what happened. */
	function conditions(definition: Automation, trigger: Trigger) {
		const checks: { name: string; ok: boolean }[] = [];
		const fields = fieldsOf(trigger);
		const doc = flat((trigger.form ? trigger.submission?.data : trigger.entry) ?? {}, fields);
		for (const [name, condition] of Object.entries(definition.if ?? {})) {
			const field = fields.find((f) => f.name === name);
			const kind = field ? kindOf(field) : name === 'id' ? 'id' : 'select';
			for (const [op, wanted] of Object.entries(condition)) {
				checks.push({ name: `${name} ${op} ${JSON.stringify(wanted)}`, ok: holds(kind, op, doc[name], wanted) });
			}
		}
		if (definition.changed) {
			checks.push({
				name: `changed: ${definition.changed.join(', ')}`,
				ok: definition.changed.some((n) => trigger.changed?.includes(n)),
			});
		}
		if (definition.roles) {
			checks.push({
				name: `by: ${definition.roles.join(', ')}`,
				ok: !!trigger.user && definition.roles.includes(trigger.user.role),
			});
		}
		if (definition.sites)
			checks.push({
				name: `site: ${definition.sites.join(', ')}`,
				ok: !!trigger.site && definition.sites.includes(trigger.site),
			});
		return checks;
	}

	const wants = ({ on }: Automation, trigger: Trigger) =>
		on.event === trigger.event &&
		(on.collection === undefined || on.collection === trigger.collection) &&
		(on.form === undefined || on.form === trigger.form);

	function add({ id, source }: Found, trigger: Trigger, depth: number) {
		const { changed, ...kept } = trigger;
		const stored: Stored = { ...kept, depth, at: new Date().toISOString() };
		return Number(insertRun.run(id, source, JSON.stringify(stored), stored.at).lastInsertRowid);
	}

	/**
	 * Queues the automations that what happened starts. Called where it happened and right away, so
	 * the conditions see the entry as it was then. It never throws: the change is already made.
	 */
	function trigger(what: Trigger, by?: Chain) {
		if (by && (!by.chain || by.depth >= maxChain)) return;
		try {
			let queued = false;
			for (const found of enabled()) {
				if (!wants(found.definition, what) || !conditions(found.definition, what).every((c) => c.ok)) continue;
				add(found, what, (by?.depth ?? 0) + 1);
				queued = true;
			}
			// after the caller has finished with the change
			if (queued) setImmediate(() => void drain());
		} catch (e) {
			console.error('brace-cms: automations could not be started:', e);
		}
	}

	/** What placeholders can name. */
	function valuesOf(trigger: Stored | (Trigger & { at?: string })) {
		const fields = fieldsOf(trigger);
		return {
			entry: trigger.entry ? flat(trigger.entry, fields) : undefined,
			form: trigger.submission ? flat(trigger.submission.data, fields) : undefined,
			collection: trigger.collection,
			user: trigger.user,
			site: trigger.site,
			stage: trigger.stage,
			from: trigger.from,
			release: trigger.release,
			now: new Date().toISOString(),
		};
	}

	const usersWith = db.prepare('SELECT email FROM users WHERE role = ?');

	/** An action with its placeholders filled in, and why it may not run, if it may not. */
	function prepare(definition: Automation, action: AutomationAction, trigger: Trigger) {
		const values = valuesOf(trigger);
		const [type] = Object.keys(action);
		const as = definition.as;
		const target = 'create' in action ? action.create.collection : trigger.collection!;
		const mayNot = (what: 'create' | 'update' | 'publish') =>
			roleMay(as, target, what) ? undefined : `the role "${as}" may not ${what} "${target}"`;

		if ('email' in action) {
			const to = new Set<string>();
			let reason: string | undefined;
			for (const one of [action.email.to].flat()) {
				if (one.startsWith('role:'))
					for (const user of usersWith.all(one.slice(5)) as { email: string }[]) to.add(user.email);
				else if (emailAllowed(one, config.automationTargets?.emails)) to.add(one);
				else reason = `"${one}" is not an allowed address`;
			}
			if (!to.size) reason ??= 'there is nobody to send to';
			// a subject is one line, whatever the entry says
			const subject = String(render(action.email.subject, values)).replace(/[\r\n]+/g, ' ');
			return { type, reason, rendered: { to: [...to], subject, text: String(render(action.email.text, values)) } };
		}
		if ('webhook' in action) {
			const { changed, depth, ...data } = trigger as Stored;
			// a call to another server has no reader whose rights could be checked: fields with an access.read rule stay
			// out, and the whole entry of a collection with one (sealedForWebhooks)
			const collection = trigger.entry ? config.collections.find((c) => c.slug === trigger.collection) : undefined;
			const guarded = collection?.fields.filter((f) => f.access?.read).map((f) => f.name);
			const sealed = collection !== undefined && sealedForWebhooks(config, collection);
			if (sealed) values.entry = {};
			else if (guarded?.length) {
				const entry = Object.fromEntries(Object.entries(trigger.entry!).filter(([name]) => !guarded.includes(name)));
				data.entry = entry;
				values.entry = flat(entry, fieldsOf(trigger));
			}
			const body =
				action.webhook.body === undefined
					? { automation: definition.name, ...data, ...(sealed ? { entry: null } : {}) }
					: render(action.webhook.body, values);
			return { type, reason: undefined, rendered: { url: action.webhook.url, body } };
		}
		if ('purge' in action) {
			const { tags = [], collections = [] } = action.purge;
			// the tags are checked once the placeholders are filled in, as an entry's field may say anything
			const named = [
				...collections.flatMap((slug) => [collectionTag(slug), listTag(slug)]),
				...tags.map((tag) => String(render(tag, values))),
			];
			const bad = named.find((tag) => !tagPattern.test(tag));
			const reason = !config.cache?.purge
				? 'purge needs cache.purge in the config'
				: !mayPurge(as)
					? `the role "${as}" may not purge the cache`
					: bad !== undefined
						? `"${bad.slice(0, 60)}" is not a cache tag`
						: undefined;
			return { type, reason, rendered: { tags: [...new Set(named)] } };
		}
		if ('set' in action) return { type, reason: mayNot('update'), rendered: render(action.set, values) };
		if ('create' in action) {
			return {
				type,
				reason: mayNot('create'),
				rendered: { collection: target, data: render(action.create.data, values) },
			};
		}
		if ('publish' in action || 'unpublish' in action) return { type, reason: mayNot('publish'), rendered: true };
		return { type, reason: mayNot('update'), rendered: { stage: action.stage } };
	}

	/** Runs one action; what went wrong is thrown. */
	async function perform(found: Found, action: AutomationAction, trigger: Stored): Promise<LogLine> {
		const { definition } = found;
		const ready = prepare(definition, action, trigger);
		if ('email' in action) {
			if (ready.reason) throw new Error(ready.reason);
			mail(ready.rendered as { to: string[]; subject: string; text: string }, `automation: ${definition.name}`);
			return { action: ready.type, ok: true };
		}
		if ('webhook' in action) {
			const { url, body } = ready.rendered as { url: string; body: unknown };
			return { action: ready.type, ok: true, delivery: enqueueWebhook(url, body, `automation:${found.id}`) };
		}
		if ('purge' in action) {
			if (ready.reason) throw new Error(ready.reason);
			// one delivery per request the CDN needs; the log names the first
			const [delivery] = purge((ready.rendered as { tags: string[] }).tags);
			return { action: ready.type, ok: true, delivery };
		}
		// the rest are requests to the API, so they meet the same checks and hooks as anyone's
		const collection = config.collections.find(
			(c) => c.slug === ('create' in action ? action.create.collection : trigger.collection),
		)!;
		const site = config.sites && trigger.site ? `?site=${encodeURIComponent(trigger.site)}` : '';
		const base = `/api/${collection.slug}`;
		const one = collection.single ? base : `${base}/${trigger.id}`;
		const [method, path, body] =
			'set' in action
				? ['PATCH', one, ready.rendered]
				: 'create' in action
					? ['POST', base, (ready.rendered as { data: unknown }).data]
					: 'stage' in action
						? ['POST', `${one}/stage`, ready.rendered]
						: ['POST', `${one}/${ready.type}`, undefined];
		const actor: Actor = {
			user: { id: `automation:${found.id}`, email: `Automation: ${definition.name}`, role: definition.as },
			depth: trigger.depth,
			chain: definition.chain === true,
		};
		const res = await call(
			`${path as string}${site}`,
			{
				method: method as string,
				headers: { 'content-type': 'application/json' },
				body: body === undefined ? undefined : JSON.stringify(body),
			},
			actor,
		);
		if (!res.ok) {
			const answer = (await res.json().catch(() => ({}))) as { error?: string; issues?: unknown; reason?: string };
			const detail = answer.reason ?? (answer.issues ? JSON.stringify(answer.issues) : '');
			throw new Error(`${res.status} ${answer.error ?? ''} ${detail}`.trim());
		}
		return { action: ready.type, ok: true };
	}

	async function run(row: RunRow) {
		const found = find(row.automation_id);
		const stored = JSON.parse(row.trigger) as Stored;
		const log = JSON.parse(row.log) as LogLine[];
		let step = row.step;
		let status: RunStatus = 'success';
		if (!found || found.definition.enabled === false) {
			status = 'skipped';
			log.push({ action: 'start', ok: false, error: 'the automation was removed or turned off' });
		} else {
			// again, as the config, which has the allow-lists, may have changed
			const [problem] = checkAutomation(found.definition, config);
			if (problem) {
				status = 'failed';
				log.push({ action: 'start', ok: false, error: problem });
			}
			for (; status === 'success' && step < found.definition.do.length; ) {
				const action = found.definition.do[step];
				try {
					log.push(await perform(found, action, stored));
					step++;
					if (!db.isOpen) return;
					saveRun.run(step, JSON.stringify(log), row.id);
				} catch (e) {
					status = 'failed';
					log.push({ action: Object.keys(action)[0], ok: false, error: (e as Error).message });
				}
			}
		}
		if (!db.isOpen) return;
		// what the entry or the form said isn't kept once the run is over
		const { entry: _, submission, ...rest } = stored;
		const kept = {
			...rest,
			...(submission ? { submission: { id: submission.id, createdAt: submission.createdAt } } : {}),
		};
		const now = new Date().toISOString();
		endRun.run(status, step, JSON.stringify(log), JSON.stringify(kept), now, row.id);
		db.prepare(
			`DELETE FROM automation_runs WHERE automation_id = ? AND status != 'pending' AND id NOT IN
			 (SELECT id FROM automation_runs WHERE automation_id = ? ORDER BY id DESC LIMIT ${keptRuns})`,
		).run(row.automation_id, row.automation_id);
		audit(found?.definition.name ?? row.automation_id, status, stored, row.automation_id);
	}

	let running = false;
	/** Runs what is waiting, one run at a time, in the order it happened. */
	async function drain() {
		if (running) return;
		running = true;
		try {
			while (db.isOpen) {
				const row = nextRun.get() as RunRow | undefined;
				if (!row) break;
				await run(row);
			}
		} catch (e) {
			console.error('brace-cms: automations stopped:', e);
		} finally {
			running = false;
		}
	}

	const slotRow = db.prepare('SELECT slot FROM automation_schedules WHERE automation_id = ?');
	const setSlot = db.prepare(
		'INSERT INTO automation_schedules (automation_id, slot) VALUES (?, ?) ON CONFLICT (automation_id) DO UPDATE SET slot = excluded.slot',
	);

	/** Starts the scheduled automations that are due. One that was missed several times runs once. */
	function tick(now = new Date()) {
		if (!db.isOpen) return;
		for (const found of enabled()) {
			if (found.definition.on.event !== 'schedule') continue;
			const slot = slotOf(found.definition.on, now);
			const last = (slotRow.get(found.id) as { slot: string } | undefined)?.slot;
			if (last === slot) continue;
			setSlot.run(found.id, slot);
			// the first time it is seen only notes where it stands
			if (last !== undefined && slot > last) add(found, { event: 'schedule', site: null, user: null }, 1);
		}
		void drain();
	}

	/** To be called once the API's routes are all there, as the actions use them. */
	function start() {
		const days = config.audit?.days ?? 365;
		const before = new Date(Date.now() - days * 86_400_000).toISOString();
		const prune = db.prepare(
			"DELETE FROM automation_runs WHERE id IN (SELECT id FROM automation_runs WHERE status != 'pending' AND created_at < ? LIMIT ?)",
		);
		inBatches(db, () => Number(prune.run(before, batchSize).changes));
		setInterval(() => tick(), checkEveryMs).unref();
		setImmediate(() => tick());
	}

	const lastRun = (id: string) => {
		const [row] = runsOf.all(id, 1) as unknown as RunRow[];
		return row ? { status: row.status, at: row.created_at } : null;
	};
	const view = ({ id, source, definition }: Found) => ({
		id,
		readOnly: source === 'config',
		definition,
		issues: checkAutomation(definition, config),
		lastRun: lastRun(id),
	});

	/** What is wrong with a definition sent to be saved by someone with this role; its name must be its own. */
	function problems(input: unknown, own: string | null, role: string | undefined) {
		const issues = checkAutomation(input, config);
		const purging = isObject(input) && Array.isArray(input.do) && input.do.some((a) => isObject(a) && 'purge' in a);
		if (purging && !(role !== undefined && mayPurge(role)))
			issues.push('purge needs the cache permission, which your role does not have');
		const name = isObject(input) && typeof input.name === 'string' ? slugify(input.name) : null;
		if (name !== null && all().some((a) => a.id !== own && slugify(a.definition.name) === name)) {
			issues.push('there is already an automation with this name');
		}
		return issues;
	}
	const invalid = (c: Context, issues: string[]) => c.json({ error: 'invalid', issues: { '': issues } }, 400);

	/** Managing automations, for admins, and running one by hand; app.ts checks who may. */
	const routes = new Hono();

	const getRoot = handles('/', (c) => c.json(all().map(view)));

	/** The automations someone can start on an entry of this collection. */
	const getManual = handles('/manual', async (c) => {
		const collection = c.req.query('collection') ?? '';
		if (!(await mayRun(c, collection, null))) return c.json({ error: 'forbidden' }, 403);
		const manual = enabled().filter(
			(a) => a.definition.on.event === 'manual' && a.definition.on.collection === collection,
		);
		return c.json(manual.map((a) => ({ id: a.id, name: a.definition.name })));
	});

	const postRoot = handles('/', async (c) => {
		const input = await c.req.json();
		const user = (c.get('principal' as never) as { user?: User }).user;
		const issues = problems(input, null, user?.role);
		if (issues.length) return invalid(c, issues);
		const id = randomUUID();
		const now = new Date().toISOString();
		db.prepare(
			'INSERT INTO automations (id, definition, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
		).run(id, JSON.stringify(input), user?.id ?? null, now, now);
		note(c, { action: 'automation.create', collection: 'automations', entryId: id, details: { definition: input } });
		tick();
		return c.json(view(find(id)!), 201);
	});

	/** Tries a definition against an entry or submission data: what would happen, with nothing done. */
	const postTest = handles('/test', async (c) => {
		const body: any = await c.req.json();
		const definition = (typeof body?.automation === 'string' ? find(body.automation)?.definition : body?.automation) as
			| Automation
			| undefined;
		if (!definition) return c.json({ error: 'not_found' }, 404);
		const issues = checkAutomation(definition, config);
		if (issues.length) return invalid(c, issues);
		const { on } = definition;
		const user = (c.get('principal' as never) as { user?: User }).user ?? null;
		let what: Trigger = {
			event: on.event,
			site: null,
			user: user && { email: user.email, role: user.role },
			changed: definition.changed,
		};
		if (on.collection) {
			const found = entry(on.collection, typeof body.id === 'string' ? body.id : '');
			if (!found) return c.json({ error: 'not_found' }, 404);
			const stage = found.doc.stage as string | undefined;
			what = {
				...what,
				collection: on.collection,
				id: String(found.doc.id),
				entry: found.doc,
				site: found.site,
				stage,
				from: stage,
			};
		}
		if (on.form) {
			const data = isObject(body.form) ? body.form : {};
			what = { ...what, form: on.form, submission: { id: null, data, createdAt: new Date().toISOString() } };
		}
		return c.json({
			conditions: conditions(definition, what),
			actions: definition.do.map((action) => {
				const { type, reason, rendered } = prepare(definition, action, what);
				return { type, rendered, allowed: !reason, ...(reason ? { reason } : {}) };
			}),
		});
	});

	const patchId = handles('/:id', async (c) => {
		const found = find(c.req.param('id'));
		if (!found) return c.json({ error: 'not_found' }, 404);
		if (found.source === 'config') return c.json({ error: 'read_only' }, 409);
		const input = await c.req.json();
		const issues = problems(input, found.id, (c.get('principal' as never) as { user?: User }).user?.role);
		if (issues.length) return invalid(c, issues);
		db.prepare('UPDATE automations SET definition = ?, updated_at = ? WHERE id = ?').run(
			JSON.stringify(input),
			new Date().toISOString(),
			found.id,
		);
		// a changed schedule starts counting from now
		db.prepare('DELETE FROM automation_schedules WHERE automation_id = ?').run(found.id);
		note(c, {
			action: 'automation.update',
			collection: 'automations',
			entryId: found.id,
			details: { definition: input },
		});
		tick();
		return c.json(view(find(found.id)!));
	});

	const deleteId = handles('/:id', (c) => {
		const found = find(c.req.param('id'));
		if (!found) return c.json({ error: 'not_found' }, 404);
		if (found.source === 'config') return c.json({ error: 'read_only' }, 409);
		const owner = `automation:${found.id}`;
		transaction(db, () => {
			db.prepare(
				'DELETE FROM webhook_attempts WHERE delivery_id IN (SELECT id FROM webhook_deliveries WHERE webhook_id = ?)',
			).run(owner);
			db.prepare('DELETE FROM webhook_deliveries WHERE webhook_id = ?').run(owner);
			db.prepare('DELETE FROM automation_runs WHERE automation_id = ?').run(found.id);
			db.prepare('DELETE FROM automation_schedules WHERE automation_id = ?').run(found.id);
			db.prepare('DELETE FROM automations WHERE id = ?').run(found.id);
		});
		note(c, {
			action: 'automation.delete',
			collection: 'automations',
			entryId: found.id,
			details: { name: found.definition.name },
		});
		return c.body(null, 204);
	});

	/** The definition as a file for cms.config.ts or another installation. */
	const getIdExport = handles('/:id/export', (c) => {
		const found = find(c.req.param('id'));
		if (!found) return c.json({ error: 'not_found' }, 404);
		c.header('content-disposition', `attachment; filename="${slugify(found.definition.name) || 'automation'}.json"`);
		return c.json(found.definition);
	});

	/** The newest 50 runs. */
	const getIdRuns = handles('/:id/runs', (c) => {
		const found = find(c.req.param('id'));
		if (!found) return c.json({ error: 'not_found' }, 404);
		return c.json(
			(runsOf.all(found.id, 50) as unknown as RunRow[]).map((row) => {
				const trigger = JSON.parse(row.trigger) as Stored;
				return {
					id: row.id,
					status: row.status,
					event: trigger.event,
					collection: trigger.collection ?? null,
					entryId: trigger.id ?? null,
					log: JSON.parse(row.log) as LogLine[],
					createdAt: row.created_at,
					finishedAt: row.finished_at,
				};
			}),
		);
	});

	const postIdRun = handles('/:id/run', async (c) => {
		const found = find(c.req.param('id'));
		if (!found || found.definition.on.event !== 'manual' || found.definition.enabled === false)
			return c.json({ error: 'not_found' }, 404);
		const collection = found.definition.on.collection!;
		const body: any = await c.req.json().catch(() => ({}));
		const target = entry(collection, typeof body?.id === 'string' ? body.id : '');
		if (!target) return c.json({ error: 'not_found' }, 404);
		const id = String(target.doc.id);
		if (!(await mayRun(c, collection, id))) return c.json({ error: 'forbidden' }, 403);
		const user = (c.get('principal' as never) as { user: User }).user;
		const stage = target.doc.stage as string | undefined;
		const what: Trigger = {
			event: 'manual',
			collection,
			id,
			entry: target.doc,
			site: target.site,
			stage,
			user: { email: user.email, role: user.role },
		};
		const failing = conditions(found.definition, what).filter((one) => !one.ok);
		if (failing.length) return c.json({ error: 'conditions', failing: failing.map((one) => one.name) }, 409);
		const runId = add(found, what, 1);
		note(c, { action: 'automation.start', collection, entryId: id, details: { automation: found.definition.name } });
		setImmediate(() => void drain());
		return c.json({ run: runId }, 202);
	});

	routes.get('/', getRoot);
	routes.get('/manual', getManual);
	routes.post('/', postRoot);
	routes.post('/test', postTest);
	routes.patch('/:id', patchId);
	routes.delete('/:id', deleteId);
	routes.get('/:id/export', getIdExport);
	routes.get('/:id/runs', getIdRuns);
	routes.post('/:id/run', postIdRun);
	const handlers = { getRoot, getManual, postRoot, postTest, patchId, deleteId, getIdExport, getIdRuns, postIdRun };

	return { routes, handlers, trigger, start, tick };
}

export const AUTOMATIONS = createToken<ReturnType<typeof createAutomations>>('automations');

@Controller('api/automations')
@UseGuards(allow('automationUsers'))
export class AutomationsController {
	private handlers = inject(AUTOMATIONS).handlers;

	@Get()
	getRoot(_: unknown, c: Context) {
		return this.handlers.getRoot(c);
	}

	@Get('manual')
	getManual(_: unknown, c: Context) {
		return this.handlers.getManual(c);
	}

	@Post()
	postRoot(_: unknown, c: Context) {
		return this.handlers.postRoot(c);
	}

	@Post('test')
	postTest(_: unknown, c: Context) {
		return this.handlers.postTest(c);
	}

	@Patch(':id')
	patchId(_: unknown, c: Context) {
		return this.handlers.patchId(c);
	}

	@Delete(':id')
	deleteId(_: unknown, c: Context) {
		return this.handlers.deleteId(c);
	}

	@Get(':id/export')
	getIdExport(_: unknown, c: Context) {
		return this.handlers.getIdExport(c);
	}

	@Get(':id/runs')
	getIdRuns(_: unknown, c: Context) {
		return this.handlers.getIdRuns(c);
	}

	@Post(':id/run')
	postIdRun(_: unknown, c: Context) {
		return this.handlers.postIdRun(c);
	}
}
