// Forms that visitors of a site send, such as a contact form: checking, storing, notifying, and
// reading what came in. Apart from entries, since a submission has no drafts, versions or publishing.
import { allow, chain, handles } from './engine.ts';
import { Controller, createToken, Delete, Get, inject, Post, UseGuards } from 'hino';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
	fieldLabel,
	fillRowIds,
	isEmpty,
	validate,
	validateCustom,
	type Collection,
	type Config,
	type Field,
	type Form,
	type FormHooks,
	type Hook,
	type HookContext,
} from '@brace-cms/schema';
import { note } from './audit.ts';
import type { createMailer } from './email.ts';
import { Cancel, runHook } from './hooks.ts';
import { createSlidingLimiter } from './limits.ts';
import { filterSql, parseWhere } from './where.ts';

const verifyUrls = {
	turnstile: 'https://challenges.cloudflare.com/turnstile/v0/siteverify',
	hcaptcha: 'https://api.hcaptcha.com/siteverify',
};
/** The names the widgets give their token in an HTML form, and one for JSON. */
const captchaKeys = ['captcha', 'cf-turnstile-response', 'h-captcha-response', 'g-recaptcha-response'];
const defaultRate = { max: 5, minutes: 10 };
const maxBody = 100 * 1024;
const maxLimit = 200;
const purgeEveryMs = 3600_000;

type SubmissionRow = { id: string; form: string; site: string | null; data: string; created_at: string };

/** A form's fields as the checks and filters of collections take them. */
const asCollection = (form: Form) => ({ slug: form.slug, fields: form.fields }) as Collection;
const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** An HTML form sends only texts: turn them into what the fields take. */
function fromFormPost(fields: Field[], body: Record<string, unknown>) {
	const data: Record<string, unknown> = {};
	for (const [name, value] of Object.entries(body)) {
		const type = fields.find((f) => f.name === name)?.type;
		// a box left empty is a field left out, not an empty email address
		if (value === '') continue;
		if (type === 'number' && typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)))
			data[name] = Number(value);
		else if (type === 'boolean' && typeof value === 'string') data[name] = ['on', 'true', '1'].includes(value);
		else if (type === 'tags' && typeof value === 'string') data[name] = [value];
		else data[name] = value;
	}
	return data;
}

/** One CSV cell. A text starting like a formula gets a quote, so a spreadsheet won't run it. */
function cell(value: unknown) {
	if (value === undefined || value === null) return '';
	let text = typeof value === 'object' ? JSON.stringify(value) : String(value);
	if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
	return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

const shown = (value: unknown) =>
	isObject(value) || Array.isArray(value) ? JSON.stringify(value) : String(value ?? '');

export function createForms(
	db: DatabaseSync,
	{
		config,
		mail,
		emit,
		addressOf,
		contextFor,
		captchaFetch = fetch,
	}: {
		config: Config;
		mail: ReturnType<typeof createMailer>;
		emit: (data: Record<string, unknown>) => void;
		addressOf: (c: Context) => string | null;
		contextFor: (name: string, site: string | null, signal: AbortSignal) => HookContext;
		captchaFetch?: typeof fetch;
	},
) {
	const forms = new Map((config.forms ?? []).map((f) => [f.slug, f]));
	const siteOf = (c: Context) => (c.get('principal' as never) as { site: string | null }).site;

	const purge = () => {
		for (const { slug, retentionDays } of forms.values()) {
			if (retentionDays === undefined) continue;
			const before = new Date(Date.now() - retentionDays * 86_400_000).toISOString();
			db.prepare('DELETE FROM submissions WHERE form = ? AND created_at < ?').run(slug, before);
		}
	};
	if (forms.size) {
		purge();
		setInterval(() => {
			// the database may have been closed since, as when the app is a part of another
			if (db.isOpen) purge();
		}, purgeEveryMs).unref();
	}

	/** Sends per form and address, in memory, so a restart forgets them. */
	const limitedCount = [...forms.values()].filter((f) => f.rateLimit !== false).length;
	const formCapacity = Math.max(500, Math.floor(10_000 / Math.max(1, limitedCount)));
	const limiters = new Map(
		[...forms.values()]
			.filter((f) => f.rateLimit !== false)
			.map((f) => {
				const { max, minutes } = f.rateLimit ? f.rateLimit : defaultRate;
				return [f.slug, createSlidingLimiter({ max, windowMs: minutes * 60_000, capacity: formCapacity })];
			}),
	);
	/** Counts a try; the seconds to wait when there have been too many. */
	function tooMany(form: Form, address: string) {
		return limiters.get(form.slug)?.hit(address) ?? 0;
	}

	async function passes(captcha: NonNullable<Form['captcha']>, token: unknown, address: string | null) {
		if (typeof token !== 'string' || !token) return false;
		try {
			const res = await captchaFetch(verifyUrls[captcha.provider], {
				method: 'POST',
				body: new URLSearchParams({
					secret: captcha.secret,
					response: token,
					...(address ? { remoteip: address } : {}),
				}),
				signal: AbortSignal.timeout(5000),
			});
			return ((await res.json()) as { success?: boolean }).success === true;
		} catch (e) {
			console.error(`brace-cms: ${captcha.provider} could not be asked:`, e);
			return false;
		}
	}

	const hooksOf = <K extends keyof FormHooks>(form: Form, kind: K) =>
		((form.hooks?.[kind] ?? []) as Hook<never>[])
			.map((hook, i) => {
				const { handler, name, priority, timeout, onError } =
					typeof hook === 'function' ? { handler: hook } : (hook as Exclude<Hook<never>, Function>);
				return {
					name: name ?? `forms.${form.slug}.${kind}[${i}]`,
					priority: priority ?? 100,
					timeout: timeout ?? 5000,
					onError: onError ?? 'abort',
					handler: handler as (args: object) => unknown,
				};
			})
			.sort((a, b) => a.priority - b.priority);

	const run = (form: Form, hook: ReturnType<typeof hooksOf>[number], site: string | null, args: object) =>
		runHook(hook.timeout, (signal) =>
			hook.handler({
				user: null,
				key: null,
				site,
				form: form.slug,
				ctx: contextFor(hook.name, site, signal),
				signal,
				...args,
			}),
		);

	const check = async (form: Form, data: Record<string, unknown>) => {
		const result = validate(asCollection(form), data);
		if (!result.ok) return result;
		fillRowIds(form.fields, result.data);
		const issues = await validateCustom(asCollection(form), result.data);
		return Object.keys(issues).length ? { ok: false as const, issues } : result;
	};

	const submit = new Hono();
	const postSlug = chain(
		bodyLimit({ maxSize: maxBody, onError: (c) => c.json({ error: 'too_large' }, 413) }),
		handles('/:slug', async (c) => {
			const form = forms.get(c.req.param('slug'));
			if (!form) return c.json({ error: 'not_found' }, 404);
			const site = siteOf(c);
			const address = addressOf(c);
			const wait = tooMany(form, address ?? '');
			if (wait) return c.json({ error: 'too_many' }, 429, { 'retry-after': String(wait) });

			const type = c.req.header('content-type') ?? '';
			const posted = /^(application\/x-www-form-urlencoded|multipart\/form-data)/i.test(type);
			let body: unknown;
			try {
				body = posted ? await c.req.parseBody({ all: true }) : await c.req.json();
			} catch {
				body = null;
			}
			if (!isObject(body) || Object.values(body).some((v) => [v].flat().some((one) => one instanceof File))) {
				return c.json(
					{ error: 'invalid', issues: { '': ['Send the fields as JSON or as a form without files'] } },
					400,
				);
			}

			const done = (id: string | null) =>
				posted && form.redirect ? c.redirect(form.redirect, 303) : c.json({ id }, 201);
			const store = form.store !== false;
			// a field people don't see, which programs that fill in everything do
			if (!isEmpty(body._honeypot)) return done(store ? randomUUID() : null);
			if (form.captcha) {
				const token = captchaKeys
					.map((key) => (body as Record<string, unknown>)[key])
					.find((value) => value !== undefined);
				if (!(await passes(form.captcha, token, address))) return c.json({ error: 'captcha' }, 400);
			}
			const fields = Object.fromEntries(
				Object.entries(body).filter(([name]) => !name.startsWith('_') && !captchaKeys.includes(name)),
			);
			const checked = await check(form, posted ? fromFormPost(form.fields, fields) : fields);
			if (!checked.ok) return c.json({ error: 'invalid', issues: checked.issues }, 400);
			let data = checked.data;

			for (const hook of hooksOf(form, 'beforeSubmit')) {
				const copy = structuredClone(data);
				const result = await run(form, hook, site, {
					data: copy,
					cancel: (reason: string) => {
						throw new Cancel(reason);
					},
				});
				if (!result.ok && result.error instanceof Cancel) {
					return c.json({ error: 'cancelled', reason: result.error.message, hook: hook.name }, 422);
				}
				const next = result.ok ? (result.value ?? copy) : undefined;
				if (!isObject(next)) {
					console.error(
						`brace-cms: hook ${hook.name} failed:`,
						result.ok ? 'it must return the data or nothing' : result.error,
					);
					if (hook.onError === 'abort') return c.json({ error: 'hook_failed', hook: hook.name }, 500);
					continue;
				}
				if (JSON.stringify(next) === JSON.stringify(data)) continue;
				const again = await check(form, next);
				if (!again.ok) return c.json({ error: 'invalid', issues: again.issues, hook: hook.name }, 400);
				data = again.data;
			}

			const id = store ? randomUUID() : null;
			const createdAt = new Date().toISOString();
			if (id) {
				// a signed-in visitor's submission is theirs, for their data export
				const principal = c.get('principal' as never) as { type: string; visitor?: { id: string } };
				db.prepare(
					'INSERT INTO submissions (id, form, site, data, created_at, visitor_id) VALUES (?, ?, ?, ?, ?, ?)',
				).run(
					id,
					form.slug,
					site,
					JSON.stringify(data),
					createdAt,
					principal.type === 'visitor' ? principal.visitor!.id : null,
				);
			}
			for (const hook of hooksOf(form, 'afterSubmit')) {
				const result = await run(form, hook, site, { id, data: structuredClone(data) });
				if (result.ok) continue;
				console.error(`brace-cms: hook ${hook.name} failed:`, result.error);
				if (hook.onError === 'continue') continue;
				if (id) db.prepare('DELETE FROM submissions WHERE id = ?').run(id);
				return c.json({ error: 'hook_failed', hook: hook.name }, 500);
			}

			if (form.notify) {
				const replyTo = form.fields
					.filter((f) => f.type === 'email')
					.map((f) => data[f.name])
					.find((v) => typeof v === 'string' && v);
				const lines = form.fields
					.filter((f) => !isEmpty(data[f.name]))
					.map((f) => `${fieldLabel(f)}: ${shown(data[f.name])}`);
				mail(
					{
						to: form.notify.to,
						subject: form.notify.subject ?? `New submission: ${form.label ?? form.slug}`,
						text: lines.join('\n'),
						replyTo: replyTo as string | undefined,
					},
					form.slug,
				);
			}
			const reply = form.autoReply;
			// a fixed text only, so the form can't be used to send someone else's words to any address
			if (reply && typeof data[reply.field] === 'string' && data[reply.field]) {
				mail({ to: [data[reply.field] as string], subject: reply.subject, text: reply.text }, form.slug);
			}
			emit({ form: form.slug, submission: { id, data, createdAt } });
			return done(id);
		}),
	);

	submit.post('/:slug', postSlug);
	const submitHandlers = { postSlug };

	const toDoc = (row: SubmissionRow) => ({
		id: row.id,
		createdAt: row.created_at,
		...(config.sites ? { site: row.site } : {}),
		...(JSON.parse(row.data) as Record<string, unknown>),
	});

	/** Reading and deleting; the caller mounts this for those who may. */
	const routes = new Hono();
	const getRoot = handles('/', (c) =>
		c.json(
			[...forms.values()].map((form) => ({
				slug: form.slug,
				label: form.label ?? null,
				fields: form.fields,
				store: form.store !== false,
				retentionDays: form.retentionDays ?? null,
				count: (
					db
						.prepare('SELECT count(*) AS n FROM submissions WHERE form = ? AND site IS ?')
						.get(form.slug, siteOf(c)) as { n: number }
				).n,
			})),
		),
	);

	const getSlugSubmissions = handles('/:slug/submissions', (c) => {
		const form = forms.get(c.req.param('slug'));
		if (!form) return c.json({ error: 'not_found' }, 404);
		const parsed = parseWhere(asCollection(form), c.req.query());
		const known = (name: string) => form.fields.some((f) => f.name === name) || name === 'id' || name === 'createdAt';
		for (const { field } of parsed.filters)
			if (!known(field)) parsed.issues[`where[${field}]`] = [`Unknown field "${field}"`];
		const sort = c.req.query('sort') ?? '-createdAt';
		const sortName = sort.replace(/^-/, '');
		if (!known(sortName)) parsed.issues.sort = [`Unknown field "${sortName}"`];
		if (Object.keys(parsed.issues).length) return c.json({ error: 'invalid', issues: parsed.issues }, 400);
		// only names of the form's fields reach the SQL text
		const expr = (name: string) =>
			name === 'id' ? 'id' : name === 'createdAt' ? 'created_at' : `json_extract(data, '$.${name}')`;
		const filtered = filterSql(parsed.filters, expr);
		const where = ['form = ?', 'site IS ?', ...filtered.where].join(' AND ');
		const params: SQLInputValue[] = [form.slug, siteOf(c), ...filtered.params];
		const select = `SELECT * FROM submissions WHERE ${where} ORDER BY ${expr(sortName)} ${sort.startsWith('-') ? 'DESC' : 'ASC'}, id`;

		if (c.req.query('format') === 'csv') {
			const columns = ['id', 'createdAt', ...(config.sites ? ['site'] : []), ...form.fields.map((f) => f.name)];
			const rows = (db.prepare(select).all(...params) as unknown as SubmissionRow[]).map(toDoc) as Record<
				string,
				unknown
			>[];
			const csv = [columns, ...rows.map((doc) => columns.map((name) => doc[name]))]
				.map((row) => row.map(cell).join(','))
				.join('\r\n');
			return c.body(`${csv}\r\n`, 200, {
				'content-type': 'text/csv; charset=utf-8',
				'content-disposition': `attachment; filename="${form.slug}.csv"`,
			});
		}
		const limit = Math.min(Math.max(Math.trunc(Number(c.req.query('limit'))) || 20, 1), maxLimit);
		const page = Math.max(Math.trunc(Number(c.req.query('page'))) || 1, 1);
		const { total } = db.prepare(`SELECT count(*) AS total FROM submissions WHERE ${where}`).get(...params) as {
			total: number;
		};
		const rows = db
			.prepare(`${select} LIMIT ? OFFSET ?`)
			.all(...params, limit, (page - 1) * limit) as unknown as SubmissionRow[];
		return c.json({ docs: rows.map(toDoc), total, page, limit });
	});

	const find = (c: Context) =>
		db
			.prepare('SELECT * FROM submissions WHERE id = ? AND form = ? AND site IS ?')
			.get(c.req.param('id')!, c.req.param('slug')!, siteOf(c)) as SubmissionRow | undefined;

	const getSlugSubmissionsId = handles('/:slug/submissions/:id', (c) => {
		const row = find(c);
		return row ? c.json(toDoc(row)) : c.json({ error: 'not_found' }, 404);
	});
	const deleteSlugSubmissionsId = handles('/:slug/submissions/:id', (c) => {
		const row = find(c);
		if (!row) return c.json({ error: 'not_found' }, 404);
		db.prepare('DELETE FROM submissions WHERE id = ?').run(row.id);
		note(c, { action: 'submission.delete', collection: 'forms', entryId: row.id, details: { form: row.form } });
		return c.body(null, 204);
	});

	routes.get('/', getRoot);
	routes.get('/:slug/submissions', getSlugSubmissions);
	routes.get('/:slug/submissions/:id', getSlugSubmissionsId);
	routes.delete('/:slug/submissions/:id', deleteSlugSubmissionsId);
	const handlers = { getRoot, getSlugSubmissions, getSlugSubmissionsId, deleteSlugSubmissionsId };

	return { submit, submitHandlers, routes, handlers };
}

export const FORMS = createToken<ReturnType<typeof createForms>>('forms');

@Controller('api/forms')
@UseGuards(allow('caller'))
export class FormSubmitController {
	private handlers = inject(FORMS).submitHandlers;

	@Post(':slug')
	postSlug(_: unknown, c: Context) {
		return this.handlers.postSlug(c);
	}
}

@Controller('api/forms')
@UseGuards(allow('formReaders'))
export class FormsController {
	private handlers = inject(FORMS).handlers;

	@Get()
	getRoot(_: unknown, c: Context) {
		return this.handlers.getRoot(c);
	}

	@Get(':slug/submissions')
	getSlugSubmissions(_: unknown, c: Context) {
		return this.handlers.getSlugSubmissions(c);
	}

	@Get(':slug/submissions/:id')
	getSlugSubmissionsId(_: unknown, c: Context) {
		return this.handlers.getSlugSubmissionsId(c);
	}

	@Delete(':slug/submissions/:id')
	deleteSlugSubmissionsId(_: unknown, c: Context) {
		return this.handlers.deleteSlugSubmissionsId(c);
	}
}
