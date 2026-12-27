import { error, fail, redirect } from '@sveltejs/kit';
import { resolve } from '$app/paths';
import { eachFieldDeep, isMoney, publishStage, type Collection, type Issues, type Money } from '@brace-cms/schema';
import { entryTitle, stageText } from '#lib/fields.js';
import { can } from '#lib/permissions.js';
import { m } from '#lib/paraglide/messages.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import { api, apiOrError, findCollection, serverMessage, type Doc, type ListResult } from '#lib/server/api.js';
import { formToDoc } from '#lib/server/form.js';
import type { Translations } from '#lib/translations.js';
import type { Actions, PageServerLoad } from './$types';

export type RelationOption = { value: string; label: string };

export const load: PageServerLoad = async ({ params, parent }) => {
	const { collections, permissions, user, shop } = await parent();
	const collection = findCollection(collections, params.collection);
	const isNew = !collection.single && params.id === 'new';
	let doc: Doc | null = null;
	// the draft's ETag, its revision: the version the form starts from, which a change sends back as If-Match
	let etag: string | undefined;
	if (collection.single) {
		if (params.id !== 'edit') redirect(307, localizeHref(`/${collection.slug}/edit`));
		// a singleton that was never saved starts empty
		const found = await api<Doc>(`/api/${collection.slug}?draft=1&locale=all`);
		if (found.ok) {
			doc = found.data;
			etag = found.etag;
		} else if (found.status !== 404) error(found.status, `API error ${found.status}`);
	} else if (!isNew) {
		const found = await api<Doc>(`/api/${collection.slug}/${encodeURIComponent(params.id)}?draft=1&locale=all`);
		if (!found.ok && found.status === 401) redirect(303, localizeHref('/login'));
		if (!found.ok) error(found.status, found.status === 404 ? m.not_found() : `API error ${found.status}`);
		doc = found.data;
		etag = found.etag;
	}
	const version = etag?.replaceAll('"', '') ?? '';

	// the entries relation fields can point to, at any depth, by collection
	const targets = new Set<string>();
	eachFieldDeep(collection.fields, (field) => {
		if (field.type === 'relation') targets.add(field.to);
	});
	const relationOptions: Record<string, RelationOption[]> = {};
	for (const slug of targets) {
		// a role that can't read the collection keeps the ids already chosen, with nothing to pick from
		const target = collections.find((c) => c.slug === slug);
		const list = target ? await apiOrError<ListResult>(`/api/${target.slug}?limit=100&draft=1`) : { docs: [] };
		// an entry of a tree can't be its own parent
		const others =
			collection.tree && slug === collection.slug ? list.docs.filter((d) => d.id !== params.id) : list.docs;
		relationOptions[slug] = others.map((d) => ({ value: d.id, label: entryTitle(target!, d, m.untitled()) }));
	}
	// the values tags fields already have, to pick from; without the right to see them, none
	for (const field of collection.fields) {
		if (field.type !== 'tags') continue;
		const tagsRes = await api<string[]>(`/api/${collection.slug}/tags/${field.name}`);
		const used = tagsRes.ok ? tagsRes.data : [];
		relationOptions[`tags:${field.name}`] = used.map((tag) => ({ value: tag, label: tag }));
	}
	// what is set to happen to the entry later
	const entry = collection.single
		? `/api/${collection.slug}`
		: `/api/${collection.slug}/${encodeURIComponent(params.id)}`;
	// how complete the other locales are; without the right to see it, nothing is shown
	const translationsRes =
		doc && collection.fields.some((f) => f.localized) ? await api<Translations>(`${entry}/translations`) : null;
	const translations: Translations = translationsRes?.ok ? translationsRes.data : {};
	const schedules = doc ? await apiOrError<Schedule[]>(`${entry}/schedule`) : [];
	// the open releases, and the ones this entry is in, for roles that may use releases
	const withReleases = doc !== null && (permissions?.releases ?? false);
	const releases = withReleases
		? (await apiOrError<OpenRelease[]>('/api/releases')).filter((r) => r.status === 'open')
		: [];
	// a singleton per site has the site in its id, which the document knows
	const entryId = doc?.id ?? params.id;
	const inReleases = withReleases
		? await apiOrError<(OpenRelease & { action: string })[]>(
				`/api/${collection.slug}/${encodeURIComponent(entryId)}/releases`,
			)
		: [];
	// what the role and the collection's rules allow here
	const access = await apiOrError<EntryAccess>(
		doc && !collection.single
			? `/api/${collection.slug}/${encodeURIComponent(params.id)}/access`
			: `/api/${collection.slug}/access`,
	);
	const allowed = {
		save: doc ? access.update : access.create,
		// a new entry has no rules to ask yet; the role decides, and the API checks the rest on save
		publish: doc ? access.publish : can(permissions, user?.id, collection.slug, 'publish'),
		releases: withReleases,
		translate: !!access.translate,
	};
	// who else has the entry open, so a locked entry is read only from the first paint; the page keeps asking
	const lockRes =
		doc && allowed.save
			? await api<{ lockedBy: { id: string; email: string } | null }>(
					`/api/${collection.slug}/${encodeURIComponent(entryId)}/lock`,
				)
			: null;
	const holder = lockRes?.ok ? lockRes.data.lockedBy : null;
	const lockedBy = holder && holder.id !== user?.id ? holder.email : null;
	// a workflow lets an entry be published only at its publish stage
	const needs = collection.workflow ? publishStage(collection.workflow) : null;
	const workflow = {
		stages: access.stages ?? [],
		needs: needs !== null && (doc?.stage ?? collection.workflow!.stages[0].name) !== needs ? needs : null,
	};
	// the entries that point here; without the right to see them, the section is left out
	const referencesRes = doc && !collection.single ? await api<References>(`${entry}/references`) : null;
	const references = referencesRes?.ok ? referencesRes.data : null;
	// the automations to start by hand; without the right to update, none
	const automationsRes =
		doc && allowed.save
			? await api<{ id: string; name: string }[]>(`/api/automations/manual?collection=${collection.slug}`)
			: null;
	const automations = automationsRes?.ok ? automationsRes.data : [];
	const discussionRes = doc
		? await api<Discussion>(`/api/${collection.slug}/${encodeURIComponent(entryId)}/comments`)
		: null;
	const discussion = discussionRes?.ok ? discussionRes.data : null;
	// an order of the shop: what its panel shows, from the published copy, which the server refunds and cancels by
	// (the draft when the order isn't published)
	let order: OrderRecord | null = null;
	if (doc && shop && collection.slug === shop.orders && !collection.single) {
		const live = await api<Doc>(`/api/${collection.slug}/${encodeURIComponent(params.id)}`);
		const record = live.ok ? live.data : doc;
		order = {
			state: typeof record.state === 'string' ? record.state : null,
			total: isMoney(record.total) ? record.total : null,
			refunded: isMoney(record.refunded) ? record.refunded : null,
			payment: typeof record.paymentIntent === 'string' && record.paymentIntent !== '',
			manage: shop.manage,
		};
	}
	return {
		order,
		discussion,
		automations,
		collection,
		doc,
		version,
		relationOptions,
		schedules,
		releases,
		inReleases,
		allowed,
		lockedBy,
		fields: access.fields,
		workflow,
		translations,
		references,
	};
};

export type Comment = {
	id: string;
	author: { id: string; email: string };
	body: string;
	task: boolean;
	assignee: { id: string; email: string | null } | null;
	doneAt: string | null;
	doneBy: string | null;
	createdAt: string;
};
export type Discussion = { comments: Comment[]; people: { id: string; email: string }[] };

export type References = {
	docs: {
		collection: string;
		id: string;
		title: string;
		status: 'draft' | 'published' | 'changed';
		fields: string[];
	}[];
	total: number;
};

export type EntryAccess = {
	create: boolean;
	update: boolean;
	delete: boolean;
	publish: boolean;
	translate?: boolean;
	fields: Record<string, { read: boolean; update: boolean }>;
	/** The workflow stages the entry may move to. */
	stages?: string[];
};

type OpenRelease = { id: string; name: string; status: string; scheduledAt: string | null };

/** What the order panel shows of an order of the shop; `manage`: the user may refund and cancel, as far as the role says. */
export type OrderRecord = {
	state: string | null;
	total: Money | null;
	refunded: Money | null;
	/** It has a Stripe payment to refund. */
	payment: boolean;
	manage: boolean;
};

/** What to say when the API refused a refund or a cancel. */
function orderMessage(status: number, body: Record<string, unknown>): string {
	const code = typeof body.code === 'string' ? body.code : '';
	switch (body.error) {
		case 'stale':
			return m.entry_stale();
		case 'state':
			return m.order_wrong_state();
		case 'already_restocked':
			return m.order_restocked();
		case 'busy':
			return m.order_busy();
		case 'nothing_to_refund':
			return m.order_nothing_to_refund();
		case 'no_payment':
			return m.order_no_payment();
		case 'amount_too_large':
			return m.order_amount_too_large();
		case 'invalid':
			return m.order_amount_invalid();
		case 'payment_provider_error':
			return code ? m.order_stripe_error_code({ code }) : m.order_stripe_error();
		case 'refund_failed':
		case 'refund_canceled':
		case 'refund_not_finished':
			return m.order_refund_not_made();
	}
	if (status === 401 || status === 403) return m.order_not_allowed();
	return serverMessage(body) ?? m.request_failed();
}

export type Schedule = { id: number; action: 'publish' | 'unpublish'; at: string; author: string | null };

/** The failure of an action: why server code stopped it, if it did, is shown above the form. */
function refused(result: { status: number; body: Record<string, unknown> }) {
	const message = serverMessage(result.body);
	return fail(result.status, { values: null, issues: (message ? { '': [message] } : {}) as Issues, message });
}

/** The If-Match header for what the page loaded: the entry is changed only while it is still that version. */
function ifMatch(form: FormData): Record<string, string> {
	const version = String(form.get('_version') ?? '');
	return version ? { 'if-match': `"${version}"` } : {};
}

/** The API path of the entry an action is for. */
async function entryPath(params: { collection: string; id: string }) {
	const collections = await apiOrError<Collection[]>('/api/collections');
	const single = findCollection(collections, params.collection).single;
	return single ? `/api/${params.collection}` : `/api/${params.collection}/${encodeURIComponent(params.id)}`;
}

/** Saves the form; with `publish`, also makes the saved version the published one. */
async function save(params: { collection: string; id: string }, form: FormData, publish: boolean) {
	// actions get no parent(), so read the config again
	const collections = await apiOrError<Collection[]>('/api/collections');
	const collection = findCollection(collections, params.collection);
	const values = formToDoc(collection, form);
	if (!values) return fail(400, { values: null, issues: {} as Issues, message: m.something_wrong() });
	// what the editor started from: the save is refused if the entry changed since
	const version = String(form.get('_version') ?? '');
	const isNew = !collection.single && params.id === 'new';
	// a singleton is saved, created or not, with PATCH on the collection path
	const path =
		isNew || collection.single ? `/api/${collection.slug}` : `/api/${collection.slug}/${encodeURIComponent(params.id)}`;
	// every locale is sent, as the form holds them
	const result = await api<Doc>(publish ? `${path}?publish=1&locale=all` : `${path}?locale=all`, {
		method: isNew ? 'POST' : 'PATCH',
		body: values,
		headers: version ? { 'if-match': `"${version}"` } : {},
	});
	if (!result.ok && result.status === 412) {
		return fail(412, { values, issues: { '': [m.entry_stale()] } as Issues, message: m.entry_stale() });
	}
	if (!result.ok && result.body.error === 'stage') {
		// saved or not, the workflow stage doesn't allow publishing yet
		const stage = stageText(collection, result.body.stage);
		return fail(result.status, { values, issues: { '': [m.publish_needs_stage({ stage })] } as Issues });
	}
	if (!result.ok) {
		const message = serverMessage(result.body);
		return fail(result.status, {
			values,
			issues: message ? ({ '': [message] } as Issues) : (result.issues ?? ({} as Issues)),
			message,
		});
	}
	if (isNew) {
		redirect(303, localizeHref(resolve('/[collection]/[id]', { collection: collection.slug, id: result.data.id })));
	}
	return { saved: true, published: publish, version: result.etag };
}

/** The language a button of the languages' bar or of one field is for: `field` holds `bg:title`. */
function languageAsked(form: FormData) {
	const field = form.get('field');
	if (typeof field === 'string') {
		const at = field.indexOf(':');
		return { locale: field.slice(0, at), fields: [field.slice(at + 1)] };
	}
	const outdated = form.get('outdated');
	if (typeof outdated === 'string') return { locale: outdated, outdated: true };
	return { locale: String(form.get('to') ?? '') };
}

/** The API path of the comments on the entry an action is for. */
async function commentsPath(params: { collection: string; id: string }) {
	const collections = await apiOrError<Collection[]>('/api/collections');
	// a singleton per site has the site in its id, which the document knows
	const singleDoc = findCollection(collections, params.collection).single
		? await api<Doc>(`/api/${params.collection}?draft=1`)
		: null;
	const id = singleDoc ? (singleDoc.ok ? singleDoc.data.id : undefined) : params.id;
	return `/api/${params.collection}/${encodeURIComponent(String(id))}/comments`;
}

export const actions: Actions = {
	comment: async ({ params, request }) => {
		const form = await request.formData();
		const task = form.get('task') !== null;
		const result = await api(await commentsPath(params), {
			method: 'POST',
			body: {
				body: String(form.get('body') ?? ''),
				task,
				assignee: task ? String(form.get('assignee') ?? '') || null : null,
			},
		});
		return result.ok
			? { commented: true }
			: fail(result.status, { values: null, issues: {} as Issues, message: result.issues?.body?.[0] });
	},
	commentDone: async ({ params, request }) => {
		const form = await request.formData();
		const result = await api(`${await commentsPath(params)}/${encodeURIComponent(String(form.get('comment') ?? ''))}`, {
			method: 'PATCH',
			body: { done: form.get('done') === 'true' },
		});
		return result.ok ? { changed: true } : fail(result.status, { values: null, issues: {} as Issues });
	},
	commentDelete: async ({ params, request }) => {
		const comment = encodeURIComponent(String((await request.formData()).get('comment') ?? ''));
		const result = await api(`${await commentsPath(params)}/${comment}`, { method: 'DELETE' });
		return result.ok ? { changed: true } : fail(result.status, { values: null, issues: {} as Issues });
	},
	save: async ({ params, request }) => save(params, await request.formData(), false),
	publish: async ({ params, request }) => save(params, await request.formData(), true),
	translate: async ({ params, request }) => {
		const form = await request.formData();
		// what is on screen first, so the translation is of it and nothing typed is lost
		const saved = await save(params, form, false);
		if ('status' in saved) return saved;
		const config = await apiOrError<{ defaultLocale: string }>('/api/locales');
		const { locale, ...which } = languageAsked(form);
		const result = await api<{ translated: string[]; warnings?: { expected: string }[] }>(
			`${await entryPath(params)}/translate`,
			{ method: 'POST', body: { from: config.defaultLocale, to: locale, ...which } },
		);
		if (result.ok) {
			const terms = [...new Set(result.data.warnings?.map((w) => w.expected))];
			return { translated: result.data.translated.length, terms };
		}
		const message =
			typeof result.body.message === 'string'
				? result.body.message
				: (serverMessage(result.body) ?? m.translate_failed());
		return fail(result.status, { values: null, issues: { '': [message] } as Issues, message });
	},
	approve: async ({ params, request }) => {
		const form = await request.formData();
		// what is on screen is what the person says is right
		const saved = await save(params, form, false);
		if ('status' in saved) return saved;
		const { locale, fields } = languageAsked(form);
		const result = await api(`${await entryPath(params)}/translations`, {
			method: 'POST',
			body: { locale, fields },
			headers: saved.version ? { 'if-match': saved.version } : {},
		});
		if (result.ok) return { approved: true };
		return refused(result);
	},
	restore: async ({ params, request }) => {
		const form = await request.formData();
		const version = String(form.get('version') ?? '');
		const collections = await apiOrError<Collection[]>('/api/collections');
		const single = findCollection(collections, params.collection).single;
		const entry = single ? `/api/${params.collection}` : `/api/${params.collection}/${encodeURIComponent(params.id)}`;
		const result = await api(`${entry}/versions/${encodeURIComponent(version)}/restore`, {
			method: 'POST',
			headers: ifMatch(form),
		});
		if (!result.ok) {
			const message = serverMessage(result.body);
			return fail(result.status, { values: null, issues: {} as Issues, restoreIssues: result.issues ?? {}, message });
		}
		return { restored: true };
	},
	schedule: async ({ params, request }) => {
		const form = await request.formData();
		const result = await api(`${await entryPath(params)}/schedule`, {
			method: 'POST',
			body: { action: String(form.get('action') ?? ''), at: String(form.get('at') ?? '') },
		});
		if (!result.ok)
			return fail(result.status, { values: null, issues: {} as Issues, scheduleIssues: result.issues ?? {} });
		return { scheduled: true };
	},
	addToRelease: async ({ params, request }) => {
		const form = await request.formData();
		const collections = await apiOrError<Collection[]>('/api/collections');
		const single = findCollection(collections, params.collection).single;
		// a singleton per site has the site in its id, which the document knows
		const singleDoc = single ? await api<Doc>(`/api/${params.collection}?draft=1`) : null;
		const id = singleDoc ? (singleDoc.ok ? singleDoc.data.id : undefined) : params.id;
		const result = await api(`/api/releases/${encodeURIComponent(String(form.get('release') ?? ''))}/items`, {
			method: 'POST',
			body: { collection: params.collection, id, action: String(form.get('action') ?? 'publish') },
		});
		return result.ok ? { addedToRelease: true } : fail(result.status, { values: null, issues: {} as Issues });
	},
	stage: async ({ params, request }) => {
		const form = await request.formData();
		const stage = String(form.get('stage') ?? '');
		const result = await api(`${await entryPath(params)}/stage`, {
			method: 'POST',
			body: { stage },
			headers: ifMatch(form),
		});
		return result.ok ? { moved: true } : refused(result);
	},
	unschedule: async ({ params, request }) => {
		const schedule = encodeURIComponent(String((await request.formData()).get('schedule') ?? ''));
		const result = await api(`${await entryPath(params)}/schedule/${schedule}`, { method: 'DELETE' });
		return result.ok ? { unscheduled: true } : fail(result.status, { values: null, issues: {} as Issues });
	},
	automation: async ({ params, request }) => {
		const automation = String((await request.formData()).get('automation') ?? '');
		const collections = await apiOrError<Collection[]>('/api/collections');
		// a singleton per site has the site in its id, which the document knows
		const singleDoc = findCollection(collections, params.collection).single
			? await api<Doc>(`/api/${params.collection}?draft=1`)
			: null;
		const id = singleDoc ? (singleDoc.ok ? singleDoc.data.id : undefined) : params.id;
		const result = await api(`/api/automations/${encodeURIComponent(automation)}/run`, {
			method: 'POST',
			body: { id },
		});
		if (result.ok) return { started: true };
		const failing = Array.isArray(result.body.failing) ? result.body.failing.join(', ') : '';
		const message =
			result.body.error === 'conditions'
				? m.automation_conditions({ conditions: failing })
				: m.automation_not_started();
		return fail(result.status, { values: null, issues: {} as Issues, message });
	},
	refund: async ({ params, request }) => {
		const form = await request.formData();
		const amount = Number(form.get('amount'));
		const result = await api<{ recorded?: boolean; refund?: { status?: string } }>(
			`/api/shop/orders/${encodeURIComponent(params.id)}/refund`,
			{
				method: 'POST',
				body: Number.isSafeInteger(amount) && amount > 0 ? { amount } : { amount: String(form.get('amount') ?? '') },
				headers: ifMatch(form),
			},
		);
		// a refund Stripe has yet to make is counted once its webhook says it has
		if (result.ok)
			return {
				orderDone: result.data.refund?.status === 'pending' ? ('refund_pending' as const) : ('refund' as const),
			};
		return fail(result.status, {
			values: null,
			issues: {} as Issues,
			orderError: orderMessage(result.status, result.body),
		});
	},
	cancelOrder: async ({ params, request }) => {
		const form = await request.formData();
		const result = await api<{ restocked?: unknown[] }>(`/api/shop/orders/${encodeURIComponent(params.id)}/cancel`, {
			method: 'POST',
			body: {},
			headers: ifMatch(form),
		});
		// the order's note says why no stock went back, when none did
		if (result.ok)
			return { orderDone: result.data.restocked?.length ? ('cancel' as const) : ('cancel_no_stock' as const) };
		return fail(result.status, {
			values: null,
			issues: {} as Issues,
			orderError: orderMessage(result.status, result.body),
		});
	},
	unpublish: async ({ params, request }) => {
		const form = await request.formData();
		const collections = await apiOrError<Collection[]>('/api/collections');
		const single = findCollection(collections, params.collection).single;
		const path = single ? `/api/${params.collection}` : `/api/${params.collection}/${encodeURIComponent(params.id)}`;
		const result = await api(`${path}/unpublish`, { method: 'POST', headers: ifMatch(form) });
		if (!result.ok) return refused(result);
		return { unpublished: true };
	},
};
