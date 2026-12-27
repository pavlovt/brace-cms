import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import {
	type AccessArgs,
	type AccessDoc,
	type Action,
	type AutomationEvent,
	adminLinksFor,
	aiKeyEnv,
	aiLimitBounds,
	builtInRoles,
	type Collection,
	type Config,
	coded,
	conditionMet,
	defaultAiRoles,
	detailsOf,
	type Field,
	fillRowIds,
	flagsSlug,
	type GroupField,
	type HookInfo,
	type HookKind,
	type HookOperation,
	type Issues,
	isEmpty,
	isPerSite,
	isShopAdmin,
	isUnique,
	listEndpoints,
	listHooks,
	localeInfo,
	localize,
	type Permissions,
	publishStage,
	richTextFiles,
	rowFields,
	type SettingKey,
	shopSecretKeyEnv,
	shopWebhookSecretEnv,
	seededBug,
	siteInfo,
	slugify,
	slugSource,
	textDirection,
	themeCss,
	validate,
	validateCustom,
	type WorkflowStage,
	withSystemCollections,
} from '@brace-cms/schema';
import { labelOf, userRealm } from 'brace-auth';
import { createAuth, createOAuth, createPasskeys } from 'brace-auth/hono';
import type { Class, ErrorMapper, Mount, Provider, Token } from 'hinojs';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { cors } from 'hono/cors';
import { createMiddleware } from 'hono/factory';
import { routePath } from 'hono/route';
import { streamSSE } from 'hono/streaming';
import * as v from 'valibot';
import {
	type AiAnswer,
	type AiAsk,
	AiFailed,
	type AiFetch,
	aiLimitsKey,
	altAnswer,
	altAsk,
	contentFits,
	contentForAi,
	createAiClient,
	createAiLimiter,
	draftAnswer,
	draftAsk,
	draftFields,
	effectiveLimits,
	maxContentChars,
	maxContentJson,
	maxDraftPrompt,
	parseLimits,
	seoAnswer,
	seoAsk,
	seoParts,
	storedLimits,
} from './ai.ts';
import { type Actor, AUDIT, AuditController, createAudit, note } from './audit.ts';
import { bearer, noteEvent, twoFactorRequiredKey, type User } from './auth.ts';
import {
	AUTOMATIONS,
	AutomationsController,
	type Chain,
	createAutomations,
	sealedForWebhooks,
	type Trigger,
} from './automations.ts';
import { BACKUPS, BackupsController, createBackups } from './backup.ts';
import { BUILDER, BuilderController, createBuilder } from './builder.ts';
import { collectionTag, createPurger, entryTag, listTag, purgeSender, tagHeaders } from './cache.ts';
import { commentChange, createComments, newComment } from './comments.ts';
import {
	CORE,
	type CoreHandlers,
	coreControllers,
	endpointController,
	FlagsController,
	lastController,
} from './core.ts';
import {
	jsonPath,
	type Row,
	requestWork,
	singleId,
	syncFieldIndexes,
	syncLocalizedFields,
	syncSites,
	syncUniqueIndexes,
	transaction,
	uniqueIndexName,
	type Work,
} from './db.ts';
import { createDownloads } from './downloads.ts';
import { createMailer, type SendEmail } from './email.ts';
import { createEmbeds } from './embeds.ts';
import { ACCESS, bootHino, handles, routesOf } from './engine.ts';
import { ENTRIES, ENTRY_GATE, EntriesController, type EntryHandlers } from './entries.ts';
import { assertEnv, checkEnv, configValues, type Env as ProcessEnv } from './env.ts';
import { createFlags } from './flags.ts';
import { createFlagReads, createFlagsAdmin } from './flags-admin.ts';
import { createForms, FORMS, FormSubmitController, FormsController } from './forms.ts';
import { Cancel, createContext, runHook } from './hooks.ts';
import { type ApiKey, createKeys, KEYS, KeysController, keyPrefix } from './keys.ts';
import { pageOf } from './limits.ts';
import { createLocks } from './locks.ts';
import { handleMcp } from './mcp.ts';
import { createMedia, MEDIA, MediaController, typeAllowed, UploadsController } from './media.ts';
import { createVisitorOAuth, type OAuthClient, VISITOR_OAUTH, VisitorOAuthController } from './oauth.ts';
import { generateOpenApi } from './openapi.ts';
import { inCycle, loadTree, move, pathIn, placeLast, syncOrder, type TreeRows, treePath } from './order.ts';
import { createOutside } from './outside.ts';
import type { WebAuthn } from './passkeys.ts';
import { createPreview, previewPrefix } from './preview.ts';
import { forwardedHop, trustedHops } from './proxy.ts';
import { type ChangeEvent, createRealtime } from './realtime.ts';
import { createRedirects, hasPaths } from './redirects.ts';
import { createReferences, relationsIn, syncReferences, uploadsIn } from './references.ts';
import { createReleases, RELEASES, ReleasesController } from './releases.ts';
import { checkRenames } from './renames.ts';
import { allows, coveredByAll, createRoles } from './roles.ts';
import { createScheduler } from './schedules.ts';
import { searchMatch, syncSearch } from './search.ts';
import { createSettings } from './settings.ts';
import { createShop, SHOP, ShopController } from './shop.ts';
import { createShopOrders, SHOP_ORDERS, ShopOrdersController } from './shop-orders.ts';
import { createShopPrivacy } from './shop-privacy.ts';
import { createShopWebhook, SHOP_WEBHOOK, type ShopEntries, ShopWebhookController } from './shop-webhook.ts';
import { createTokens, upgradeTables } from './tokens.ts';
import { approve } from 'brace-i18n';
import {
	countedFields,
	localeStates,
	type Segment,
	segmentsOf,
	type Status as LocaleStatus,
	statuses,
	TranslationFailed,
	translate,
} from './translate.ts';
import { createTrash, type TrashRow } from './trash.ts';
import { createUsers, USERS, UsersController } from './users.ts';
import { createVersions, type VersionKind } from './versions.ts';
import { createViews } from './views.ts';
import { createVisitors, VISITORS, type Visitor, VisitorsController, visitorPrefix, visitorRealm } from './visitors.ts';
import { createWebhooks, WEBHOOKS, WebhooksController } from './webhooks.ts';
import { filterSql, moneyPart, parseWhere } from './where.ts';

export type Doc = Record<string, unknown> & { id: string; createdAt: string; updatedAt: string };

/**
 * Which copy of an entry a request sees. `published` is what websites get; `draft` is the latest
 * saved version, which the admin edits.
 */
type View = 'published' | 'draft';

/** `draft`: never published; `published`: live and unchanged since; `changed`: live, with newer edits. */
export type Status = 'draft' | 'published' | 'changed';

const statusOf = (row: Row): Status =>
	row.published === null ? 'draft' : row.published === row.data ? 'published' : 'changed';

/** An entry's row as a document, without its workflow stage, which needs the config. */
const rowToDoc = (row: Row, view: View): Doc =>
	view === 'draft'
		? {
				id: row.id,
				...JSON.parse(row.data),
				status: statusOf(row),
				publishedAt: row.published_at,
				createdBy: row.created_by,
				createdAt: row.created_at,
				updatedAt: row.updated_at,
			}
		: {
				id: row.id,
				...JSON.parse(row.published!),
				publishedAt: row.published_at,
				createdAt: row.created_at,
				// when the published content last changed
				updatedAt: row.published_at!,
			};

const maxLimit = 100;
const slowRequestMs = 100;

/** Who is calling: a logged-in user, an API key, or anyone (no token). */
export type Principal = (
	| { type: 'user'; user: User }
	| { type: 'key'; key: ApiKey }
	/** A signed-in visitor of the site: reads what a read rule lets them, and nothing else. */
	| { type: 'visitor'; visitor: Visitor }
	/** A preview link's token: reads drafts of one scoped entry and published entries normal visibility allows, nothing else. */
	| { type: 'preview'; collection: string; id: string; site: string | null }
	| { type: 'anonymous' }
	/** A hook or endpoint, calling the API from inside the process. */
	| { type: 'system'; name: string; depth: number }
) & {
	/** Set while an automation's change is made, also by the hooks it sets off. */
	automation?: Chain;
	/** The site the request is for; null when the config has no `sites`. */
	site: string | null;
};

/**
 * Who may read the status of the environment: users whose role is admin, and API keys made with
 * `environment`. Not anonymous callers, visitors, other keys or editors; the flag opens nothing else.
 */
export const mayReadEnvironment = (principal: Principal, roleOf: (role: string) => Permissions) =>
	(principal.type === 'user' && roleOf(principal.user.role).admin) ||
	(principal.type === 'key' && principal.key.environment === true);

/**
 * The locale a request asks for, or null when the content isn't localized. `code` is a locale or
 * `all`, which keeps every locale's value; `fallback` is used where the locale has no value.
 */
type Loc = { code: string; fallback: string | null } | null;

/** Set on requests made from inside the process (`braceCall`, `braceAdmin`); a request over HTTP can't carry it. */
type InProcess = { name: string; depth: number; automation?: Chain; user?: User };

type Env = {
	Bindings: { braceCall?: InProcess; braceAdmin?: boolean };
	Variables: {
		collection: Collection;
		principal: Principal;
		view: View;
		locale: Loc;
		/** How many levels of relations a GET fills in. */
		depth: number;
		/** The fields a GET asks for; null for all of them. */
		select: Set<string> | null;
		/** The cache tags of what a GET puts in its body, sent when the response is public and cached. */
		cacheTags: Set<string>;
	};
};

/** The keys of a document that aren't fields, which `select` can name too. */
const systemKeys = ['id', 'createdAt', 'updatedAt', 'publishedAt', 'status', 'createdBy', 'stage'];

export async function createApp({
	config,
	db,
	uploadsDir,
	webhookFetch,
	embedFetch,
	schemaFile,
	sendEmail,
	oauthClient,
	webauthn,
	captchaFetch,
	translateFetch,
	storageFetch,
	aiFetch,
	stripeFetch,
	env = process.env,
	now = Date.now,
	version,
}: {
	config: Config;
	db: DatabaseSync;
	/** Where uploads are stored. Default: `uploads` next to the database file. */
	uploadsDir?: string;
	/** How webhooks are called; for tests. */
	webhookFetch?: typeof fetch;
	/** How embed providers are asked; for tests. */
	embedFetch?: typeof fetch;
	/** The cms.schema.json the builder may write; `brace-cms dev` sets it. */
	schemaFile?: string;
	/** How email is sent; for tests. */
	sendEmail?: SendEmail;
	/** What talks to sign-in providers; `oauth4webapi` unless a test passes its own. */
	oauthClient?: OAuthClient;
	/** What talks WebAuthn; `@simplewebauthn/server` unless a test passes its own. */
	webauthn?: WebAuthn;
	/** How captcha providers are asked; for tests. */
	captchaFetch?: typeof fetch;
	/** How DeepL is called; for tests. */
	translateFetch?: typeof fetch;
	/** How the media bucket is called, when `media.storage` is set; for tests. */
	storageFetch?: typeof fetch;
	/** How the AI provider of `ai` is called; for tests. Default: `safeFetch`. */
	aiFetch?: AiFetch;
	/** How Stripe is called, when `shop` is set; for tests. Default: `fetch`, to Stripe's fixed address. */
	stripeFetch?: typeof fetch;
	/** The environment the declared variables are checked in. Default: `process.env`. */
	env?: ProcessEnv;
	/**
	 * The clock of the record of when flags were read, which decides which are stale, of the AI limits, and of the
	 * shop's checkouts and reservations; for tests.
	 */
	now?: () => number;
	/** The brace-cms version the environment page shows. Default: none. */
	version?: string;
}) {
	const controllers: Class[] = [];
	const provided: Provider[] = [];
	const mappers: ErrorMapper[] = [];
	// the routers that are not controllers: Hino mounts them, open, in front of the controllers
	const mounts: Mount[] = [];
	/** The handlers of the routes this file defines itself, which core.ts has as controllers. */
	const core = {} as CoreHandlers;
	const on = <P extends string>(
		path: P,
		handler: (c: Context<Env, P>) => Response | undefined | Promise<Response | undefined>,
	) => handles<P, Env>(path, handler as (c: Context<Env, P>) => Response | Promise<Response>);
	/** The routes of a module: what its controllers ask for, and the controllers. */
	const wire = <T>(token: Token<T>, value: T, with_: Class[]) => {
		provided.push({ provide: token, useValue: value });
		controllers.push(...with_);
	};
	// before anything is opened: a missing or malformed variable stops the boot, with every problem in one error
	assertEnv(config, env);
	/** The config as written, for what writes it back (the builder): without the system collections. */
	const configAsWritten = config;
	// the collections brace-cms keeps for itself, such as the feature flags, are served like any other
	config = withSystemCollections(config);
	const bySlug = new Map(config.collections.map((c) => [c.slug, c]));
	const isObject = (value: unknown): value is Record<string, unknown> =>
		typeof value === 'object' && value !== null && !Array.isArray(value);
	const roles = createRoles(config);
	/** Who may change media, and so see the private files: a role with media in this site, or a write key for every collection. */
	const mayManageMedia = (p: Principal) =>
		p.type === 'user'
			? roles.of(p.user.role).media && roles.mayUseSite(p.user.role, p.site)
			: p.type === 'key' && p.key.access === 'write' && !p.key.collections;
	const loc = localeInfo(config);
	const sites = siteInfo(config);
	const perSite = (collection: Collection) => isPerSite(config, collection);
	/** The id of a singleton's entry: one per site when the singleton is per site. */
	const singleIdOf = (collection: Collection, site: string | null) =>
		singleId(collection.slug, perSite(collection) ? site : null);
	/** The languages a site uses: its own, or all of them. */
	const siteLocales = (site: string | null) =>
		loc ? (sites?.sites.find((s) => s.name === site)?.locales ?? loc.locales) : [];
	/** The site of a webhook or log entry, when the config has sites. */
	const siteField = (row: Pick<Row, 'site'> | undefined) => (sites ? { site: row?.site ?? null } : {});

	/** A document with its localized fields flattened to the locale asked for; maps for `all`. */
	const flatten = <T extends Record<string, unknown>>(collection: Collection, doc: T, locale: Loc): T =>
		!locale || locale.code === 'all' ? doc : (localize(collection, doc, locale.code, locale.fallback) as T);

	/** The value of a localized field in one locale of a stored document. */
	const inLocale = (doc: Record<string, unknown> | null | undefined, name: string, code: string) => {
		const value = doc?.[name];
		return isObject(value) ? value[code] : undefined;
	};

	/**
	 * A field's value as SQL: its own JSON path, or for a localized one the locale asked for, then
	 * its fallback. Locale codes and field names are checked, so they go into the SQL text, where
	 * SQLite can match them to the unique indexes.
	 */
	const fieldExpr = (column: string, field: Field, locale: Loc): string => {
		if (!field.localized || !loc) return `json_extract(${column}, '${jsonPath(field.name)}')`;
		const code = !locale || locale.code === 'all' ? loc.defaultLocale : locale.code;
		const own = `json_extract(${column}, '${jsonPath(field.name, code)}')`;
		if (locale?.fallback == null || locale.fallback === code) return own;
		return `coalesce(nullif(${own}, ''), json_extract(${column}, '${jsonPath(field.name, locale.fallback)}'))`;
	};

	/**
	 * The search index's columns for the copy being read: the text that isn't localized, and the
	 * localized text in the locale asked for, or in every locale for `all`.
	 */
	const searchColumns = (view: View, locale: Loc) => {
		const column = view === 'draft' ? 'd' : 'p';
		const indexes = !loc
			? []
			: !locale || locale.code === 'all'
				? loc.locales.map((_, i) => i)
				: [loc.locales.indexOf(locale.code)];
		return [column, ...indexes.map((i) => `${column}${i}`)];
	};

	/** The stage an entry is at; null when its collection has no workflow. */
	const stageOf = (row: Pick<Row, 'collection' | 'stage'>) => {
		const workflow = bySlug.get(row.collection)?.workflow;
		return workflow ? (row.stage ?? workflow.stages[0].name) : null;
	};

	/** The stage an entry must reach before it can be published, or null when it may be published now. */
	const notReady = (row: Pick<Row, 'collection' | 'stage'>) => {
		const workflow = bySlug.get(row.collection)?.workflow;
		if (!workflow) return null;
		const needed = publishStage(workflow);
		return stageOf(row) === needed ? null : needed;
	};

	/** An entry as a document; a draft of a collection with a workflow also has its `stage`. */
	const toDoc = (row: Row, view: View): Doc => {
		const doc = rowToDoc(row, view);
		const stage = view === 'draft' ? stageOf(row) : null;
		return stage === null ? doc : { ...doc, stage };
	};

	/** Whether the caller may move an entry into a stage, beyond being allowed to update it. */
	const mayEnter = (p: Principal, stage: WorkflowStage) =>
		!stage.roles || (p.type === 'user' && (p.user.role === 'admin' || stage.roles.includes(p.user.role)));

	/** Whether a user's role allows an action in a collection, to this entry if one is given. */
	const userMay = (user: User, collection: string, action: Action, row?: Row) =>
		allows(roles.of(user.role), user.id, collection, action, row);

	/** Who is asking, as access rules see it. */
	const argsOf = (p: Principal): AccessArgs => ({
		user: p.type === 'user' ? p.user : null,
		visitor: p.type === 'visitor' ? p.visitor : null,
		key: p.type === 'key' ? { name: p.key.name, access: p.key.access } : null,
		site: p.site,
	});

	/** Whether `p` is a preview token scoped to this collection entry (site was matched on arrival). */
	const isPreviewFor = (p: Principal, collection: Collection, id?: string) =>
		p.type === 'preview' && p.collection === collection.slug && id !== undefined && p.id === id;

	/** The collection's read rule: true without one, and for a preview token reading its own entry. */
	const readRule = async (p: Principal, collection: Collection, previewId?: string) => {
		const rule = collection.access?.read;
		return (
			typeof rule !== 'function' ||
			p.type === 'system' ||
			isPreviewFor(p, collection, previewId) ||
			(await rule(argsOf(p)))
		);
	};

	/**
	 * Reading entries. A public collection is open to everyone, users of any role too; a read rule
	 * narrows what the role or key allows, and decides alone for requests without a token or with a
	 * preview token (except when reading its own target entry, named by `previewId`).
	 */
	const canRead = async (p: Principal, collection: Collection, previewId?: string) => {
		const rule = collection.access?.read;
		const base =
			rule === 'public' ||
			p.type === 'system' ||
			isPreviewFor(p, collection, previewId) ||
			((p.type === 'anonymous' || p.type === 'visitor' || p.type === 'preview') && typeof rule === 'function') ||
			(p.type === 'user' && userMay(p.user, collection.slug, 'read')) ||
			(p.type === 'key' && (p.key.collections?.includes(collection.slug) ?? true));
		return base && (await readRule(p, collection, previewId));
	};

	type FieldRights = Record<string, { read: boolean; update: boolean }>;

	/**
	 * What the caller may do with each field that has rules; fields without rules aren't listed. A
	 * field that can't be read can't be changed either, so a form that never got it can't clear it.
	 */
	const fieldRights = async (p: Principal, collection: Collection, doc: AccessDoc | null): Promise<FieldRights> => {
		const rights: FieldRights = {};
		for (const field of collection.fields) {
			if (!field.access || p.type === 'system') continue;
			const args = { ...argsOf(p), doc };
			const read = !field.access.read || (await field.access.read(args));
			const update = read && (!field.access.update || (await field.access.update(args)));
			rights[field.name] = { read, update };
		}
		return rights;
	};

	/** A copy of the document without the fields the caller can't read. */
	const hideFields = async <T extends Record<string, unknown>>(
		p: Principal,
		collection: Collection,
		doc: T,
	): Promise<T> => {
		const rights = await fieldRights(p, collection, doc as unknown as AccessDoc);
		const hidden = Object.keys(rights).filter((name) => !rights[name].read);
		if (!hidden.length) return doc;
		const out = { ...doc };
		for (const name of hidden) delete out[name];
		return out;
	};

	/**
	 * A document for a webhook payload. A webhook has no reader whose rights could be checked, so every field
	 * with an `access.read` rule is left out, and so is the whole entry (null) of a collection with an `access.read`
	 * rule, and of the shop's orders, which hold customers' details whatever rules they were given.
	 */
	const forWebhook = (collection: Collection, doc: Doc): Doc | null => {
		if (sealedForWebhooks(config, collection)) return null;
		const out = { ...doc };
		for (const field of collection.fields) if (field.access?.read) delete out[field.name];
		return out;
	};

	/** Drops the values sent for fields the caller can't change, so the stored ones stay. */
	const dropLocked = async (p: Principal, collection: Collection, input: unknown, doc: AccessDoc | null) => {
		if (!isObject(input)) return;
		const rights = await fieldRights(p, collection, doc);
		for (const name of Object.keys(rights)) if (!rights[name].update) delete input[name];
	};

	/**
	 * Writing, for API keys; a user's role is checked per action with `userMay`. A key for every collection
	 * doesn't write a system one (`coveredByAll`); a key that names it does.
	 */
	const keyCanWrite = (p: Principal, collection: Collection) =>
		p.type === 'key' &&
		p.key.access === 'write' &&
		(p.key.collections?.includes(collection.slug) ?? coveredByAll(collection));

	/**
	 * The view an entry reached through a relation is read in. A draft is for those who may read the drafts of its
	 * collection, as `withCollection` asks for `?draft=1`, whatever the collection's read rule: everyone else gets the
	 * published copy, which a public collection shows to all. Callers check `canRead` first, which applies the read rule.
	 */
	const viewOf = (p: Principal, collection: Collection, view: View): View =>
		view === 'draft' &&
		(p.type === 'system' ||
			(p.type === 'user' && userMay(p.user, collection.slug, 'read')) ||
			keyCanWrite(p, collection))
			? 'draft'
			: 'published';
	// first: the others would take a renamed field for a new one
	checkRenames(db, config);
	syncSites(db, config);
	syncLocalizedFields(db, config);
	syncUniqueIndexes(db, config);
	syncFieldIndexes(db, config);
	syncOrder(db, config);
	// after the migrations above, which rewrite entries; a change they make also changes what is indexed
	syncSearch(db, config);
	syncReferences(db, config);
	// the shop's digital downloads: which files an order gives, and how often
	const downloads = config.shop
		? createDownloads(db, {
				shop: config.shop,
				products: bySlug.get(config.shop.products)!,
				orders: bySlug.get(config.shop.orders)!,
			})
		: undefined;
	const media = createMedia(db, {
		uploadsDir,
		maxSize: config.media?.maxSize,
		storage: config.media?.storage,
		storageFetch,
		siteOf: (c) => (c as unknown as Context<Env>).get('principal').site,
		usedBy: (c, id) => filesUsedIn(c as unknown as Context<Env>, id),
		mayManage: (c) => mayManageMedia((c as unknown as Context<Env>).get('principal')),
		now,
		grant: downloads?.grant,
	});
	/**
	 * The files an order gives its buyer now, each with a link that asks the order again when it is opened. The
	 * link stops working at `expires` (seconds), or within two hours.
	 */
	const orderFiles = (order: string, expires?: number) => {
		const ids = downloads?.filesOf(order) ?? [];
		const found = media.findMany(ids);
		return ids.flatMap((id) => {
			const file = found.get(id);
			if (!file) return [];
			const url = media.link(file, { order, expires });
			const until = Number(new URLSearchParams(url.split('?')[1] ?? '').get('expires'));
			return [
				{
					filename: file.filename,
					mimeType: file.mimeType,
					size: file.size,
					url,
					expiresAt: until ? new Date(until * 1000).toISOString() : null,
					remaining: downloads!.left(order, id),
				},
			];
		});
	};
	const versions = createVersions(db, config.versions);
	versions.purge();
	const webhooks = createWebhooks(db, {
		fetchFn: webhookFetch,
		allowPrivate: config.webhooks?.allowPrivate,
		keepDays: config.webhooks?.keepDays,
		custom: purgeSender(config.cache?.purge),
	});
	/** Queues purges of cached reads at the CDN of `cache.purge`. */
	const purgeCache = createPurger({ webhooks, config });
	/** While a bulk change runs, the tags its changes make stale, purged once at its end. */
	const purgeBatch = new AsyncLocalStorage<{ tags: Set<string>; open: boolean }>();
	/**
	 * Purges the tags, or adds them to those of the bulk change this is part of. Called once a change is in, never
	 * inside its transaction; a purge that can't be queued is logged, as the change stays all the same. Without
	 * `cache.purge` the tags aren't even worked out.
	 */
	const purgeLater = (tags: () => Iterable<string>) => {
		if (!config.cache?.purge) return;
		try {
			const batch = purgeBatch.getStore();
			if (batch?.open) for (const tag of tags()) batch.tags.add(tag);
			else purgeCache([...tags()]);
		} catch (e) {
			console.error('brace-cms: a cache purge could not be queued:', e);
		}
	};
	/**
	 * The tags of what a reader without a token sees that change when these entries go live, change live or stop
	 * being live: each entry, the lists of its collection, the published entries that point to it, 3 levels deep
	 * (past 500 of them, all of their collections), and the redirects when its collection has paths.
	 */
	const staleTags = (entries: { collection: Collection; id: string }[]) => {
		const tags = new Set<string>();
		for (const { collection, id } of entries) {
			tags.add(entryTag(collection.slug, id)).add(listTag(collection.slug));
			if (hasPaths(collection)) tags.add('redirects');
			// what GET /api/flags answers is made from these
			if (collection.system === 'flags') tags.add('flags');
		}
		const found = references.embedders(entries.map(({ collection, id }) => ({ collection: collection.slug, id })));
		if ('entries' in found)
			for (const one of found.entries) {
				tags.add(entryTag(one.collection, one.id));
				// a response with a shortened tag header (tagHeaders) has lost its entry tags, and keeps these
				tags.add(collectionTag(one.collection)).add(listTag(one.collection));
			}
		else for (const slug of found.collections) tags.add(collectionTag(slug)).add(listTag(slug));
		return tags;
	};
	// other locales or sites change every path and list, so everything goes, at the first start with them
	if (config.cache?.purge) {
		const settings = createSettings(db);
		const layout = createHash('sha256')
			.update(JSON.stringify({ localization: config.localization ?? null, sites: config.sites ?? null }))
			.digest('base64url');
		const was = settings.get('cache_purge_layout');
		if (was !== layout) {
			// the first start with a purge has nothing to compare with
			if (was !== undefined) purgeLater(() => ['brace']);
			settings.set('cache_purge_layout', layout);
		}
	}
	const preview = createPreview(db);
	const references = createReferences(db, config);
	const redirects = createRedirects(db, config);
	const views = createViews(db);
	const comments = createComments(db);
	const locks = createLocks(db);
	const trash = createTrash(db, config.trash);
	trash.purge();
	const resolveEmbeds = createEmbeds({
		mastodon: config.embeds?.mastodon ?? ['mastodon.social'],
		fetchFn: embedFetch,
		allowPrivate: config.webhooks?.allowPrivate,
	});
	const realtime = createRealtime();

	const getRow = db.prepare('SELECT * FROM entries WHERE collection = ? AND id = ?');
	const insertRow = db.prepare(
		'INSERT INTO entries (id, collection, data, created_at, updated_at, created_by, locale_changes, site) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
	);
	// a write of the draft raises its revision, which the ETag names
	const updateRow = db.prepare(
		'UPDATE entries SET data = ?, updated_at = ?, locale_changes = ?, revision = revision + 1 WHERE collection = ? AND id = ?',
	);
	const deleteRow = db.prepare('DELETE FROM entries WHERE collection = ? AND id = ?');
	const setReview = db.prepare('UPDATE entries SET locale_review = ? WHERE collection = ? AND id = ?');
	const setLocaleRecord = db.prepare(
		'UPDATE entries SET locale_changes = ?, locale_review = ? WHERE collection = ? AND id = ?',
	);
	// for the list's `translation` filter; the names and codes come from the config
	db.function('brace_translation', (slug, data, changes, review, code) => {
		const collection = config.collections.find((other) => other.slug === slug);
		if (!collection || !loc) return null;
		const record = {
			data: String(data),
			locale_changes: changes as string | null,
			locale_review: review as string | null,
		};
		return (
			localeStates(record, countedFields(collection), loc.defaultLocale, [String(code)])[String(code)]?.status ?? null
		);
	});
	const undoUpdate = db.prepare(
		'UPDATE entries SET data = ?, updated_at = ?, published = ?, published_at = ?, stage = ?, locale_changes = ?, revision = ? WHERE collection = ? AND id = ?',
	);
	const reinsertRow = db.prepare(
		'INSERT INTO entries (id, collection, data, created_at, updated_at, published, published_at, created_by, stage, locale_changes, site, sort_order, revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
	);
	const setPublished = db.prepare('UPDATE entries SET published = ?, published_at = ? WHERE collection = ? AND id = ?');
	// a live copy of its own (the stock the shop takes) is no publish: the time it was published stays
	const setLiveCopy = db.prepare('UPDATE entries SET published = ? WHERE collection = ? AND id = ?');
	const setStage = db.prepare('UPDATE entries SET stage = ? WHERE collection = ? AND id = ?');

	/** The entry as the view sees it; an entry that was never published doesn't exist for `published`. */
	const findDoc = (collection: string, id: string, view: View) => {
		const row = getRow.get(collection, id) as Row | undefined;
		if (!row || (view === 'published' && row.published === null)) return undefined;
		return toDoc(row, view);
	};

	const scheduler = createScheduler(
		db,
		async ({ collection, entryId, action, author }) => {
			// the entry or its collection may have gone since the time was set
			const row = bySlug.has(collection) ? (getRow.get(collection, entryId) as Row | undefined) : undefined;
			if (!row) return;
			const by = author ? `Scheduled by ${author}` : 'Scheduled';
			const system: Actor = { type: 'system', name: by, id: null };
			if (action === 'publish' && notReady(row) !== null) {
				console.warn(
					`brace-cms: skipped the scheduled publish of ${collection}/${entryId}: it isn't at stage "${notReady(row)}"`,
				);
				audit.write(system, { action: 'entry.publish_skipped', collection, entryId, details: { stage: stageOf(row) } });
				return;
			}
			const outcome = await change(
				[{ collection: bySlug.get(collection)!, id: entryId, operation: action, data: JSON.parse(row.data) }],
				{ principal: null, author: by },
			);
			if (!outcome.ok && !outcome.saved) {
				console.warn(`brace-cms: skipped the scheduled ${action} of ${collection}/${entryId}:`, outcome.body);
				audit.write(system, { action: `entry.${action}_skipped`, collection, entryId, details: outcome.body });
				return;
			}
			audit.write(system, { action: `entry.${action}`, collection, entryId });
		},
		async (id) => {
			const result = await releases.publish(id, { skipUnready: true });
			const system: Actor = { type: 'system', name: 'Scheduled', id: null };
			if (!result.ok && result.refused && !result.refused.saved) {
				audit.write(system, {
					action: 'release.publish_failed',
					collection: 'releases',
					entryId: id,
					details: result.refused.body,
				});
				// the scheduler leaves it open, without a time
				throw new Error(JSON.stringify(result.refused.body));
			}
			if (result.ok || result.refused)
				audit.write(system, { action: 'release.publish', collection: 'releases', entryId: id });
		},
	);

	/** An entry's title for lists outside its collection, such as a release. Pass the document through `hideFields` first. */
	const titleOf = (collection: Collection, doc: Doc) => {
		const field = collection.useAsTitle ?? collection.fields.find((f) => f.type === 'text')?.name;
		let value = field ? doc[field] : undefined;
		if (loc && isObject(value)) value = value[loc.defaultLocale];
		return typeof value === 'string' && value ? value : doc.id;
	};

	/** The collection's publish rule for the caller: true without one, without a caller (the scheduler) and for the system. */
	const publishRule = async (principal: Principal | null, collection: Collection, row: Row) => {
		const fn = collection.access?.publish;
		if (typeof fn !== 'function' || !principal || principal.type === 'system') return true;
		return fn({ ...argsOf(principal), doc: toDoc(row, 'draft') });
	};

	/** The collections a release may hold: not the system ones, whose changes go live on their own. */
	const releasable = (slug: string) => {
		const collection = bySlug.get(slug);
		return collection !== undefined && coveredByAll(collection);
	};
	const releases = createReleases(db, {
		collectionExists: releasable,
		mayPublish: async (c, collection, id) => {
			const row = getRow.get(collection, id) as Row | undefined;
			return !row || publishRule((c as unknown as C).get('principal'), bySlug.get(collection)!, row);
		},
		entry: (collection, id) => {
			const row = releasable(collection) ? (getRow.get(collection, id) as Row | undefined) : undefined;
			return row ? { ready: notReady(row) === null } : undefined;
		},
		shown: async (c, collection, id) => {
			const p = (c as unknown as C).get('principal');
			const target = bySlug.get(collection)!;
			const row = getRow.get(collection, id) as Row | undefined;
			// an entry the caller may not read is listed by its id, with no status
			if (!row || !(await canRead(p, target))) return { title: id, status: null };
			return { title: titleOf(target, await hideFields(p, target, toDoc(row, 'draft'))), status: statusOf(row) };
		},
		notReady: (collection, id) => {
			const row = getRow.get(collection, id) as Row | undefined;
			return row ? notReady(row) : null;
		},
		apply: async (items, name, c, transaction) => {
			const principal = c ? (c as unknown as C).get('principal') : null;
			const changes = [];
			// every item passes the checks a single publish runs, or nothing is published
			const failing = [];
			for (const item of items) {
				const row = getRow.get(item.collection, item.entryId) as Row | undefined;
				// deleted while an earlier item's rule ran
				if (!row) continue;
				const collection = bySlug.get(item.collection)!;
				const data = JSON.parse(row.data);
				changes.push({ collection, id: item.entryId, operation: item.action, data, base: row.revision });
				if (!(await publishRule(principal, collection, row))) {
					failing.push({ ...item, error: 'forbidden' });
					continue;
				}
				if (item.action !== 'publish') continue;
				const full = validate(collection, data, { locales: loc });
				const site = row.site ?? principal?.site ?? null;
				const issues = full.ok
					? { ...checkRelations(collection, full.data, site), ...(await validateCustom(collection, full.data)) }
					: full.issues;
				if (Object.keys(issues).length) failing.push({ ...item, error: 'invalid', issues });
			}
			if (failing.length) return { saved: false, status: 422, body: { error: 'unpublishable', items: failing } };
			const outcome = await change(changes, { principal, author: `Release: ${name}` }, transaction);
			return outcome.ok ? undefined : outcome;
		},
		onPublished: (release, items) => {
			webhooks.emit('release.publish', { release, items });
			automations.trigger({
				event: 'release.published',
				release: { id: release.id, name: release.name },
				site: null,
				user: null,
			});
		},
		onScheduleChange: () => scheduler.arm(),
		author: (c) => authorOf((c as unknown as C).get('principal')),
	});

	/**
	 * A slug made from `source`, with -2, -3… added while it is taken, in one locale of a localized
	 * field. The path is written into the SQL, as in the unique index, so SQLite uses that index;
	 * names are checked by defineConfig.
	 */
	const freeSlug = (
		collection: Collection,
		field: Field,
		source: unknown,
		id: string | null,
		site: string | null,
		locale?: string,
	) => {
		const base = typeof source === 'string' ? slugify(source) : '';
		let slug = base;
		if (!slug || !isUnique(field)) return slug;
		// in a collection that is per site, a slug is taken only in the same site
		const own = perSite(collection);
		const taken = db.prepare(
			`SELECT 1 FROM entries WHERE collection = ? AND json_extract(data, '${jsonPath(field.name, locale)}') = ? AND id IS NOT ?${own ? ' AND site IS ?' : ''}`,
		);
		for (let n = 2; own ? taken.get(collection.slug, slug, id, site) : taken.get(collection.slug, slug, id); n++)
			slug = `${base}-${n}`;
		return slug;
	};

	/**
	 * Fills in empty slug fields from their source field, adding -2, -3… while the slug is taken.
	 * An empty string counts as empty, so a client can ask for a new slug by clearing it. A
	 * localized slug is made per locale from the source field in that locale. Returns the paths of the
	 * slugs it made, `name` or `name.locale`, so the write can make them again.
	 */
	const fillSlugs = (collection: Collection, doc: Record<string, unknown>, id: string | null, site: string | null) => {
		const filled: string[] = [];
		for (const field of collection.fields) {
			if (field.type !== 'slug') continue;
			const from = slugSource(collection, field)!;
			if (field.localized && loc) {
				const map: Record<string, unknown> = isObject(doc[field.name]) ? { ...(doc[field.name] as object) } : {};
				for (const code of loc.locales) {
					if (map[code] != null && map[code] !== '') continue;
					const slug = freeSlug(collection, field, inLocale(doc, from, code), id, site, code);
					if (slug) {
						map[code] = slug;
						filled.push(`${field.name}.${code}`);
					} else delete map[code];
				}
				doc[field.name] = Object.keys(map).length ? map : null;
				continue;
			}
			if (doc[field.name] != null && doc[field.name] !== '') continue;
			doc[field.name] = freeSlug(collection, field, doc[from], id, site) || null;
			if (doc[field.name] !== null) filled.push(field.name);
		}
		return filled;
	};

	/**
	 * Turns the values sent for localized fields into per-locale maps, merged into the ones
	 * stored. With `locale=all` the body holds maps; otherwise it holds plain values for the one
	 * locale asked for (the default without `?locale`). A null clears a locale. Changes `input`.
	 */
	const toMaps = (collection: Collection, input: unknown, current: Record<string, unknown> | null, locale: Loc) => {
		if (!loc || !locale || !isObject(input)) return;
		for (const field of collection.fields) {
			if (!field.localized || input[field.name] === undefined) continue;
			const sent = input[field.name];
			const before = isObject(current?.[field.name]) ? (current![field.name] as Record<string, unknown>) : {};
			let next: Record<string, unknown>;
			if (locale.code === 'all') {
				// null clears the field, and anything else that isn't an object is left to validation
				if (!isObject(sent)) continue;
				next = { ...before, ...sent };
			} else next = { ...before, [locale.code]: sent };
			// an empty slug means "make one"
			for (const [code, value] of Object.entries(next)) {
				if (value == null || (field.type === 'slug' && value === '')) delete next[code];
			}
			input[field.name] = Object.keys(next).length ? next : null;
		}
	};

	/**
	 * When each localized value last changed: the record so far, with `now` for every locale whose
	 * value differs between `before` and `after`. Null for content without localized fields.
	 */
	const changesOf = (
		collection: Collection,
		before: Record<string, unknown> | null,
		after: Record<string, unknown>,
		record: string | null,
		now: string,
	) => {
		const fields = collection.fields.filter((f) => f.localized);
		if (!loc || !fields.length) return record;
		const changes: Record<string, Record<string, string>> = record ? JSON.parse(record) : {};
		for (const field of fields) {
			for (const code of loc.locales) {
				if (
					JSON.stringify(inLocale(before, field.name, code) ?? null) !==
					JSON.stringify(inLocale(after, field.name, code) ?? null)
				) {
					(changes[field.name] ??= {})[code] = now;
				}
			}
		}
		return JSON.stringify(changes);
	};

	/**
	 * The machine-translated values that no person has looked at: those of the record whose value
	 * stayed, and the ones `machine` names that this write filled in.
	 */
	const reviewOf = (
		collection: Collection,
		before: Record<string, unknown>,
		after: Record<string, unknown>,
		record: string | null,
		machine?: Machine,
	) => {
		const review: Record<string, string[]> = record ? JSON.parse(record) : {};
		for (const field of collection.fields) {
			if (!field.localized || !loc) continue;
			const codes = new Set(review[field.name]);
			for (const code of loc.locales) {
				if (
					JSON.stringify(inLocale(before, field.name, code) ?? null) ===
					JSON.stringify(inLocale(after, field.name, code) ?? null)
				)
					continue;
				if (machine?.fields.includes(field.name) && machine.locale === code) codes.add(code);
				else codes.delete(code);
			}
			if (codes.size) review[field.name] = [...codes];
			else delete review[field.name];
		}
		return Object.keys(review).length ? JSON.stringify(review) : null;
	};

	/** The names of the fields that differ between two documents; `title.bg` for a locale of a localized one. */
	const changedFields = (collection: Collection, before: Record<string, unknown>, after: Record<string, unknown>) =>
		collection.fields.flatMap((f) => {
			if (f.localized && loc) {
				return loc.locales
					.filter(
						(code) =>
							JSON.stringify(inLocale(before, f.name, code) ?? null) !==
							JSON.stringify(inLocale(after, f.name, code) ?? null),
					)
					.map((code) => `${f.name}.${code}`);
			}
			return JSON.stringify(before[f.name] ?? null) !== JSON.stringify(after[f.name] ?? null) ? [f.name] : [];
		});

	/** A clash with a unique index as an issue on that field; undefined for any other error. */
	const clashOf = (collection: Collection, e: unknown): Issues | undefined => {
		const message = String((e as Error).message);
		if (!message.includes('UNIQUE constraint failed')) return undefined;
		// the index name is quoted, so `title` isn't taken for the start of `title2`
		for (const field of collection.fields) {
			for (const locale of field.localized && loc ? loc.locales : [undefined]) {
				if (message.includes(`'${uniqueIndexName(collection.slug, field.name, locale, perSite(collection))}'`)) {
					return {
						[locale ? `${field.name}.${locale}` : field.name]: [
							coded('Another entry already has this value', { code: 'not_unique' }),
						],
					};
				}
			}
		}
		return { '': [coded('Another entry already has this value', { code: 'not_unique' })] };
	};

	/** Adds an issue for every relation id, file id and image in a text, at any depth, that doesn't name an existing entry or file. */
	const checkRelations = (collection: Collection, data: Record<string, unknown>, site: string | null): Issues => {
		const issues: Issues = {};
		const check = (field: Field, value: unknown, path: string) => {
			if (field.type === 'group') visit(field.fields, value as Record<string, unknown>, `${path}.`);
			if (field.type === 'array' || field.type === 'blocks') {
				(value as Record<string, unknown>[]).forEach((row, i) => visit(rowFields(field, row)!, row, `${path}.${i}.`));
			}
			if (field.type === 'upload') {
				for (const id of field.many ? (value as string[]) : [value as string]) {
					const file = media.find(id);
					// a file of another site isn't there for this one; shared files are
					const problem =
						!file || (file.site !== null && file.site !== site)
							? coded(`No file with id "${id}"`, { code: 'no_file', id })
							: !typeAllowed(file.mimeType, field.mimeTypes)
								? coded(`${file.filename} isn't one of: ${field.mimeTypes!.join(', ')}`, {
										code: 'file_type',
										filename: file.filename,
										types: field.mimeTypes!.join(', '),
									})
								: file.mimeType.startsWith('image/') && !file.alt
									? coded(`${file.filename} needs alt text first`, { code: 'needs_alt', filename: file.filename })
									: field.private && !file.private
										? coded(`${file.filename} isn't private`, { code: 'not_private', filename: file.filename })
										: undefined;
					if (problem) (issues[path] ??= []).push(problem);
				}
			}
			// an image in a text is a public image of the library, at the file's own address: a private file opens
			// only through links that expire, which a stored text can't hold
			if (field.type === 'richText') {
				for (const image of richTextFiles(value).images) {
					const file = media.find(image.media);
					const problem =
						!file || (file.site !== null && file.site !== site) || file.url !== image.src
							? coded(`No file with id "${image.media}"`, { code: 'no_file', id: image.media })
							: !file.mimeType.startsWith('image/')
								? coded(`${file.filename} isn't one of: image/*`, {
										code: 'file_type',
										filename: file.filename,
										types: 'image/*',
									})
								: file.private
									? coded(`${file.filename} is private, and can't be shown in a text`, {
											code: 'private_file',
											filename: file.filename,
										})
									: undefined;
					if (problem) (issues[path] ??= []).push(problem);
				}
			}
			if (field.type !== 'relation') return;
			const ids = field.many ? (value as string[]) : [value as string];
			for (const id of ids) {
				const row = getRow.get(field.to, id) as Row | undefined;
				// an entry of another site doesn't exist for this one
				if (!row || (perSite(bySlug.get(field.to)!) && row.site !== site)) {
					(issues[path] ??= []).push(
						coded(`No ${field.to} entry with id "${id}"`, { code: 'no_entry', collection: field.to, id }),
					);
				}
			}
		};
		const visit = (fields: Field[], values: Record<string, unknown>, prefix: string) => {
			for (const field of fields) {
				const value = values[field.name];
				const path = prefix + field.name;
				if (value == null) continue;
				if (field.localized && isObject(value)) {
					for (const [code, localeValue] of Object.entries(value))
						if (localeValue != null) check(field, localeValue, `${path}.${code}`);
				} else check(field, value, path);
			}
		};
		visit(collection.fields, data, '');
		return issues;
	};

	/** The value with every text of nothing but white space filled in, for a check that must not refuse it. */
	const unblanked = (value: unknown): any => {
		if (typeof value === 'string') return value !== '' && value.trim() === '' ? '-' : value;
		if (Array.isArray(value)) return value.map(unblanked);
		if (!isObject(value)) return value;
		return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, unblanked(each)]));
	};

	/**
	 * An issue for every required relation that names an entry that is gone: a forced delete leaves the id behind.
	 * A save checks every relation (`checkRelations`), but a publish takes the stored data as it is, which may no
	 * longer fit the fields. A relation the caller may not read is only said to be required, without the id.
	 */
	const deletedRelations = (collection: Collection, data: Record<string, unknown>): Issues => {
		const issues: Issues = {};
		const visit = (fields: Field[], values: Record<string, unknown>, prefix: string, guarded: boolean) => {
			for (const field of fields) {
				if (!conditionMet(field.condition, values)) continue;
				const value = values[field.name];
				const hidden = guarded || !!field.access?.read;
				const perLocale: [string, unknown][] =
					field.localized && isObject(value)
						? Object.entries(value).map(([code, each]) => [`${prefix}${field.name}.${code}`, each])
						: [[prefix + field.name, value]];
				for (const [path, each] of perLocale) {
					if (field.type === 'group' && isObject(each)) visit(field.fields, each, `${path}.`, hidden);
					if ((field.type === 'array' || field.type === 'blocks') && Array.isArray(each)) {
						each.forEach((row, i) => {
							if (isObject(row)) visit(rowFields(field, row) ?? [], row, `${path}.${i}.`, hidden);
						});
					}
					if (field.type !== 'relation' || !field.required) continue;
					for (const id of [each].flat()) {
						if (typeof id !== 'string' || getRow.get(field.to, id)) continue;
						(issues[path] ??= []).push(
							hidden
								? coded('Required', { code: 'required' })
								: coded(`No ${field.to} entry with id "${id}"`, { code: 'no_entry', collection: field.to, id }),
						);
					}
				}
			}
		};
		visit(collection.fields, data, '', false);
		return issues;
	};

	const rowsByIds = db.prepare('SELECT * FROM entries WHERE collection = ? AND id IN (SELECT value FROM json_each(?))');
	/**
	 * What a `depth` request will look up: `rows` by `collection\nid`, null for an id with no entry, `visible`
	 * the entries of those that the caller sees, with their hidden fields left out (so the field rules run once
	 * for each), and `files` by id, null for an id with no file.
	 */
	type Fetched = {
		rows: Map<string, Row | null>;
		visible: Map<string, Doc>;
		files: Map<string, ReturnType<typeof media.find> | null>;
	};

	/**
	 * Looks up the entries and files that relations and uploads point to, one query per collection for each
	 * level of `depth` (and one for all the files) instead of one per id. `docs` are what the caller may see
	 * of the entries: a field hidden from the caller is gone from them, so what it points to is never looked
	 * up, and neither is anything in a collection the caller can't read. Sites and the view are still decided
	 * by `populate`, which also returns nothing the caller may not see.
	 */
	const prefetch = async (
		collection: Collection,
		docs: Doc[],
		principal: Principal,
		view: View,
		depth: number,
		select: Set<string> | null,
	): Promise<Fetched> => {
		const rows: Fetched['rows'] = new Map();
		const visible: Fetched['visible'] = new Map();
		const wantedFiles = new Set<string>();
		// the view each collection is shown in, null for one the caller can't read
		const readable = new Map<string, View | null>();
		let level = [
			{
				fields: select ? collection.fields.filter((f) => select.has(f.name)) : collection.fields,
				docs: docs as Record<string, unknown>[],
			},
		];
		for (let d = 0; d < depth && level.length; d++) {
			const wanted = new Map<string, Set<string>>();
			for (const { fields, docs } of level) {
				for (const doc of docs) {
					for (const id of uploadsIn(fields, doc)) wantedFiles.add(id);
					for (const [to, id] of relationsIn(fields, doc)) {
						if (rows.has(`${to}\n${id}`) || !bySlug.has(to)) continue;
						if (!readable.has(to)) {
							const target = bySlug.get(to)!;
							readable.set(to, (await canRead(principal, target)) ? viewOf(principal, target, view) : null);
						}
						if (readable.get(to)) wanted.set(to, (wanted.get(to) ?? new Set()).add(id));
					}
				}
			}
			level = [];
			for (const [to, ids] of wanted) {
				const target = bySlug.get(to)!;
				const shown = readable.get(to)!;
				for (const id of ids) rows.set(`${to}\n${id}`, null);
				for (const row of rowsByIds.all(to, JSON.stringify([...ids])) as unknown as Row[]) {
					rows.set(`${to}\n${row.id}`, row);
					// what `populate` goes on with: an entry of this site, in this view
					if (
						(perSite(target) && row.site !== principal.site) ||
						(shown === 'published' ? row.published : row.data) === null
					)
						continue;
					const doc = await hideFields(principal, target, toDoc(row, shown));
					visible.set(`${to}\n${row.id}`, doc);
					level.push({ fields: target.fields, docs: [doc] });
				}
			}
		}
		const found = media.findMany(wantedFiles);
		return { rows, visible, files: new Map([...wantedFiles].map((id) => [id, found.get(id) ?? null])) };
	};

	/**
	 * Replaces relation ids with the entries they point to, `depth` levels deep, in the same view.
	 * Ids that point into a collection the caller can't read stay ids, and the entries filled in
	 * leave out the fields the caller can't read.
	 */
	const populate = async (
		collection: Collection,
		doc: Doc,
		principal: Principal,
		view: View,
		locale: Loc,
		depth: number,
		select: Set<string> | null = null,
		fetched?: Fetched,
		seen?: Set<string>,
	): Promise<Doc> => {
		const got = fetched ?? (await prefetch(collection, [doc], principal, view, depth, select));
		const related = async (to: string, id: string) => {
			const target = bySlug.get(to)!;
			const key = `${to}\n${id}`;
			const row = got.rows.has(key) ? got.rows.get(key) : (getRow.get(to, id) as Row | undefined);
			// an entry of another site isn't related to this one
			if (row && perSite(target) && row.site !== principal.site) return null;
			// a draft only for a caller who may read the drafts of the target
			const shown = viewOf(principal, target, view);
			if (!row || (shown === 'published' && row.published === null)) return null;
			// hidden fields go first, so what they point to is never looked up
			const visible = got.visible.get(key) ?? (await hideFields(principal, target, toDoc(row, shown)));
			// the tag of an entry that is in the body, so a relation left out leaves none
			seen?.add(entryTag(to, row.id));
			return flatten(
				target,
				depth > 1 ? await populate(target, visible, principal, view, locale, depth - 1, null, got, seen) : visible,
				locale,
			);
		};
		const fillField = async (field: Field, value: unknown): Promise<unknown> => {
			if (field.type === 'group') return fill(field.fields, value as Record<string, unknown>);
			if (field.type === 'array' || field.type === 'blocks') {
				return Promise.all((value as Record<string, unknown>[]).map((row) => fill(rowFields(field, row) ?? [], row)));
			}
			// a public file is always filled in. A private one only for a signed-in caller, with a link that opens it
			// for a while: to anyone else it isn't there, so no answer a cache may keep holds a link
			if (field.type === 'upload') {
				const signedIn = ['user', 'key', 'visitor', 'system'].includes(principal.type);
				const file = (id: string) => {
					const found = (got.files.has(id) ? got.files.get(id) : media.find(id)) ?? null;
					if (!found?.private) return found;
					return signedIn ? { ...found, url: media.link(found) } : null;
				};
				return field.many ? (value as string[]).map(file) : file(value as string);
			}
			if (field.type !== 'relation' || !(await canRead(principal, bySlug.get(field.to)!))) return value;
			return field.many
				? Promise.all((value as string[]).map((id) => related(field.to, id)))
				: related(field.to, value as string);
		};
		const fill = async (fields: Field[], values: Record<string, unknown>): Promise<Record<string, unknown>> => {
			const out = { ...values };
			for (const field of fields) {
				const value = values[field.name];
				if (value == null) continue;
				if (field.localized && isObject(value)) {
					out[field.name] = Object.fromEntries(
						await Promise.all(
							Object.entries(value).map(async ([code, v]) => [code, v == null ? v : await fillField(field, v)]),
						),
					);
				} else out[field.name] = await fillField(field, value);
			}
			return out;
		};
		return (await fill(select ? collection.fields.filter((f) => select.has(f.name)) : collection.fields, doc)) as Doc;
	};

	/** An entry as the caller may see it: relations filled in with `depth`, hidden fields left out. */
	const present = async (c: C, doc: Doc) =>
		presentVisible(c, await hideFields(c.get('principal'), c.get('collection'), doc));

	/**
	 * `present` for an entry whose hidden fields are already left out. They go first, so that what they point
	 * to is never looked up. `fetched` and `tree` are what a list looked up for all its entries at once.
	 */
	const presentVisible = async (c: C, visible: Doc, fetched?: Fetched, tree?: TreeRows) => {
		const p = c.get('principal');
		const collection = c.get('collection');
		const locale = c.get('locale');
		const depth = c.get('depth');
		const select = c.get('select');
		// a preview token may only see published data (never drafts) for related entries
		const filled =
			depth > 0
				? await populate(
						collection,
						visible,
						p,
						p.type === 'preview' ? 'published' : c.get('view'),
						locale,
						depth,
						select,
						fetched,
						c.get('cacheTags'),
					)
				: visible;
		c.get('cacheTags').add(entryTag(collection.slug, visible.id));
		const out = flatten(collection, filled, locale);
		await addPath(c, visible, out, tree);
		return select
			? (Object.fromEntries(Object.entries(out).filter(([key]) => key === 'id' || select.has(key))) as Doc)
			: out;
	};

	/**
	 * The `path` of an entry of a tree, in the locale asked for (an object per locale with
	 * `locale=all`). None when the caller can't see the slug it ends with.
	 */
	const addPath = async (c: C, doc: Doc, out: Doc, tree?: TreeRows) => {
		const collection = c.get('collection');
		if (!collection.tree) return;
		const slugField = collection.fields.find((f) => f.type === 'slug')!;
		if (!(slugField.name in doc)) return;
		const locale = c.get('locale');
		const p = c.get('principal');
		const view = c.get('view');
		const ancestorView =
			p.type === 'preview' && view === 'draft' ? ((await canRead(p, collection)) ? 'published' : 'none') : view;
		const of = (codes: (string | null)[]) =>
			tree ? pathIn(tree, collection, doc.id, codes) : treePath(db, collection, doc.id, view, codes, ancestorView);
		out.path =
			locale?.code === 'all' && slugField.localized
				? Object.fromEntries(siteLocales(p.site).map((code) => [code, of([code])]))
				: of(locale ? [locale.code === 'all' ? null : locale.code, locale.fallback] : [null]);
	};

	/** One change to one entry. `data` is the draft it should have. */
	type Change = {
		collection: Collection;
		id: string;
		operation: HookOperation | 'delete';
		data: Record<string, unknown>;
		/** For `create` and `update`: make it live too. */
		publish?: boolean;
		/**
		 * For `update` of a published entry, without `publish`: its new live copy, checked as a save is and written while
		 * the draft stays a draft, as for the stock the shop takes. Ignored when the entry isn't published. It is no
		 * publish: `published_at` stays, no publish version is kept, and automations hear of the draft's change only;
		 * the `entry.publish` webhook, the CDN and realtime are told, as the public copy changed.
		 */
		live?: Record<string, unknown>;
		/** A stock count the shop took or put back is no edit: no `save` version is kept, so sales don't fill the history. */
		stock?: boolean;
		autosave?: boolean;
		stage?: string;
		/** The site of a new entry. */
		site?: string | null;
		/** What of `data` a machine translated. */
		machine?: Machine;
		/** The revision the caller read before awaiting its checks; a change made since refuses this one. */
		base?: number;
		/**
		 * What the caller checked against other entries, done again in the transaction: the slugs it made
		 * (`name` or `name.locale`) are made again, and the relations and files in `relations` looked up.
		 */
		recheck?: { site: string | null; slugs: string[]; relations: Record<string, unknown> };
	};
	type Machine = { locale: string; fields: string[] };
	/** `ifMatch`: the request's If-Match, which every entry it changes must still meet. */
	type Who = { principal: Principal | null; author: string | null; ifMatch?: string };
	type Refusal = {
		ok: false;
		saved: boolean;
		status: 400 | 404 | 409 | 412 | 422 | 500;
		body: Record<string, unknown>;
	};
	/** `rows`: the rows as the changes wrote them, in order; none for a delete. */
	type Outcome = { ok: true; rows: (Row | undefined)[] } | Refusal;
	/** What else belongs in the transaction that writes the changes, or undoes them. */
	type Transaction = { inCommit?: () => void; onUndo?: () => void };

	const publishes = (ch: Change) =>
		ch.operation === 'publish' || (!!ch.publish && (ch.operation === 'create' || ch.operation === 'update'));
	/** Whether the change writes the live copy: a publish, or a live copy of its own. */
	const goesLive = (ch: Change) => publishes(ch) || ch.live !== undefined;

	/**
	 * Whether an If-Match header names the draft of an entry: a tag names the revision. The `updatedAt` tags of
	 * 0.18 and before are not accepted any more (since 0.21.0).
	 */
	const matches = (header: string, row: Row) =>
		header
			.split(',')
			.some((tag) => ['*', String(row.revision)].includes(tag.trim().replace(/^W\//, '').replaceAll('"', '')));

	/**
	 * One SQLite transaction, or part of the one open already. node:sqlite is synchronous and `fn` mustn't
	 * await, so no other request runs inside it.
	 */
	const atomically = (fn: () => void) => transaction(db, fn);
	/** Whether the shop's order `id` had its stock put back by a cancel (shop-orders.ts). */
	const restockedOrder = db.prepare('SELECT 1 FROM checkouts WHERE order_id = ? AND restocked_at IS NOT NULL');

	const hooks = listHooks(config);
	const hooksOf = (collection: Collection, kind: HookKind) =>
		hooks
			.filter((h) => h.kind === kind && h.collections.includes(collection.slug))
			.sort((a, b) => a.priority - b.priority);

	const moduleOf = (name: string | null) => config.modules?.find((m) => m.name === name) ?? null;
	const contextFor = (
		name: string,
		module: string | null,
		principal: Principal | null,
		site: string | null,
		signal: AbortSignal,
	) => {
		const depth = (principal?.type === 'system' ? principal.depth : 0) + 1;
		return createContext({
			call: async (path, init) =>
				app.request(path, init, { braceCall: { name, depth, automation: principal?.automation } }),
			config,
			name,
			site,
			signal,
			depth,
			module: moduleOf(module),
		});
	};

	const runOne = (hook: HookInfo, ch: Change, who: Who, site: string | null, args: () => object) =>
		runHook(hook.timeout, (signal) => {
			const principal = who.principal;
			return (hook.handler as (a: object) => unknown)({
				...(principal ? argsOf(principal) : { user: null, key: null }),
				site,
				collection: ch.collection.slug,
				id: ch.id,
				ctx: contextFor(hook.name, hook.module, principal, site, signal),
				signal,
				...args(),
			});
		});

	const failed = (hook: HookInfo, ch: Change, saved: boolean): Refusal => ({
		ok: false,
		saved,
		status: 500,
		body: { error: 'hook_failed', hook: hook.name, saved, collection: ch.collection.slug, id: ch.id },
	});

	/**
	 * Every change to entries goes through here, one or several at once, as for a release:
	 *
	 * 1. `beforeChange` hooks, which may change the data (then checked like a request) or stop it all.
	 * 2. The writes, in one transaction, with the versions, redirects and webhook deliveries that follow them.
	 * 3. `afterChange` and `afterDelete` hooks. One that fails with `abort` puts the rows back. When there are
	 *    any, the versions, redirects and webhook deliveries wait for them, in a transaction of their own.
	 * 4. Automations and realtime events, only for changes that stayed.
	 *
	 * No transaction spans an await, since every request shares one connection.
	 */
	const change = async (list: Change[], who: Who, transaction: Transaction = {}): Promise<Outcome> => {
		const changes = list.map((ch) => ({ ...ch, writesDraft: ['create', 'update', 'restore'].includes(ch.operation) }));
		const sites: (string | null)[] = [];
		/** The rows the before hooks saw, for the changes that have them. */
		const seen: (string | undefined)[] = [];

		for (const [i, ch] of changes.entries()) {
			const row = getRow.get(ch.collection.slug, ch.id) as Row | undefined;
			const site = (ch.operation === 'create' ? ch.site : row?.site) ?? who.principal?.site ?? null;
			sites[i] = site;
			// a live copy of its own is checked as a save is, and written as checked. The before hooks see the draft
			// alone: what they work out from it reaches the live copy at the next publish
			if (ch.live !== undefined) {
				// a sale is not refused for a text of spaces that was stored before such a text counted as missing:
				// the write changes the count alone, and leaves the rest as it is stored
				const checked = structuredClone(ch.live);
				const live = validate(ch.collection, ch.stock ? unblanked(checked) : checked, { locales: loc });
				if (!live.ok) {
					const body = { error: 'invalid', issues: live.issues, collection: ch.collection.slug, id: ch.id };
					return { ok: false, saved: false, status: 400, body };
				}
				if (!ch.stock) ch.live = live.data;
			}
			const before = ch.operation === 'delete' ? [] : hooksOf(ch.collection, 'beforeChange');
			if (!before.length) continue;
			seen[i] = JSON.stringify(row ?? null);
			let data = ch.data;
			let changedBy: string | undefined;
			for (const hook of before) {
				const copy = structuredClone(data);
				const result = await runOne(hook, ch, who, site, () => ({
					operation: ch.operation,
					data: copy,
					doc: row ? toDoc(row, 'draft') : null,
					publish: publishes(ch),
					autosave: !!ch.autosave,
					stage: ch.stage ?? null,
					cancel: (reason: string) => {
						throw new Cancel(reason);
					},
				}));
				const next = result.ok ? (result.value ?? copy) : undefined;
				if (!result.ok && result.error instanceof Cancel) {
					const body = {
						error: 'cancelled',
						reason: result.error.message,
						hook: hook.name,
						collection: ch.collection.slug,
						id: ch.id,
					};
					return { ok: false, saved: false, status: 422, body };
				}
				if (!isObject(next)) {
					console.error(
						`brace-cms: hook ${hook.name} failed:`,
						result.ok ? 'it must return the data or nothing' : result.error,
					);
					if (hook.onError === 'abort') return failed(hook, ch, false);
					continue;
				}
				if (JSON.stringify(next) !== JSON.stringify(data)) {
					changedBy = hook.name;
					data = next;
				}
			}
			if (!changedBy) continue;
			const refuse = (issues: Issues): Refusal => ({
				ok: false,
				saved: false,
				status: 400,
				body: { error: 'invalid', issues, hook: changedBy, collection: ch.collection.slug, id: ch.id },
			});
			const next = structuredClone(data);
			const slugs = fillSlugs(ch.collection, next, ch.operation === 'create' ? null : ch.id, site);
			// the caller's own slugs stay to be made again, unless a hook set them
			const valueAt = (doc: Record<string, unknown>, path: string) => {
				const [name, locale] = path.split('.');
				const value = doc[name];
				return JSON.stringify(locale === undefined ? value : isObject(value) ? value[locale] : undefined);
			};
			const kept = (ch.recheck?.slugs ?? []).filter((path) => valueAt(ch.data, path) === valueAt(data, path));
			fillRowIds(ch.collection.fields, next);
			// against the data before the hooks, so a link they set is looked up
			const unknown = await resolveEmbeds(ch.collection, next, ch.data);
			if (Object.keys(unknown).length) return refuse(unknown);
			const full = validate(ch.collection, next, { locales: loc });
			if (!full.ok) return refuse(full.issues);
			const issues = {
				...checkRelations(ch.collection, full.data, site),
				...(await validateCustom(ch.collection, full.data)),
			};
			if (Object.keys(issues).length) return refuse(issues);
			ch.data = full.data;
			ch.writesDraft = true;
			ch.recheck = { site, slugs: [...new Set([...kept, ...slugs])], relations: full.data };
		}

		const befores: (Row | undefined)[] = [];
		const afters: (Row | undefined)[] = [];
		let current = changes[0];
		// the entries whose live path may change, and where they are now
		const moving = changes.filter((ch) => publishes(ch) || ch.operation === 'unpublish');
		const paths = redirects.snapshot(moving);

		/**
		 * The rows that follow a change that stays: redirects, versions and webhook deliveries. Written in the
		 * transaction of the change, so they are there with it or not at all; after hooks come first, though.
		 */
		const record = () => {
			redirects.record(paths, moving);
			for (const [i, ch] of changes.entries()) {
				const { slug } = ch.collection;
				const was = befores[i];
				const row = afters[i];
				const event = { collection: slug, id: ch.id, ...siteField(row ?? was) };
				if (!row) {
					scheduler.removeEntry(slug, ch.id);
					releases.removeEntry(slug, ch.id);
					webhooks.emit('entry.delete', { ...event, entry: null });
					continue;
				}
				if (ch.writesDraft && !ch.stock) {
					const kind: VersionKind = ch.operation === 'restore' ? 'restore' : ch.autosave ? 'autosave' : 'save';
					versions.record(slug, ch.id, row.data, kind, who.author);
				}
				if (goesLive(ch)) {
					// a live copy of its own (each sale's stock) is not kept as a publish, or sales would push the
					// editors' publishes out of the history; its webhook still fires, as the public copy changed
					if (publishes(ch)) versions.record(slug, ch.id, row.published!, 'publish', who.author);
					webhooks.emit('entry.publish', { ...event, entry: forWebhook(ch.collection, toDoc(row, 'published')) });
				}
				if (ch.operation === 'unpublish') webhooks.emit('entry.unpublish', { ...event, entry: null });
				if (ch.operation === 'stage' && stageOf(was!) !== ch.stage) {
					webhooks.emit('entry.stage', { ...event, stage: ch.stage, from: stageOf(was!) });
				}
			}
		};
		/** With after hooks, the rows wait until they pass, in a transaction of their own. */
		const later = changes.some(
			(ch) => hooksOf(ch.collection, ch.operation === 'delete' ? 'afterDelete' : 'afterChange').length > 0,
		);

		try {
			atomically(() => {
				for (const [i, ch] of changes.entries()) {
					current = ch;
					const { slug } = ch.collection;
					const prev = getRow.get(slug, ch.id) as Row | undefined;
					befores[i] = prev;
					const stop = (status: 404 | 409, error: string) => {
						throw {
							refusal: {
								ok: false,
								saved: false,
								status,
								body: { error, collection: slug, id: ch.id },
							} satisfies Refusal,
						};
					};
					// the entry may have changed while the before hooks or the caller's own checks ran, which were
					// about what it was; here, in the transaction, so nothing can be written between the check and the write
					const moved =
						(seen[i] !== undefined && seen[i] !== JSON.stringify(prev ?? null)) ||
						(ch.base !== undefined && prev?.revision !== ch.base) ||
						(ch.operation === 'create' && prev !== undefined);
					// a caller that named the draft it read is told so
					const stale = !!who.ifMatch && !!prev && !matches(who.ifMatch, prev);
					if (moved && !stale) stop(409, 'conflict');
					if (!prev && ch.operation !== 'create') stop(404, 'not_found');
					if (stale) {
						const body = {
							error: 'stale',
							updatedAt: prev!.updated_at,
							revision: prev!.revision,
							collection: slug,
							id: ch.id,
						};
						throw { refusal: { ok: false, saved: false, status: 412, body } satisfies Refusal };
					}
					// a publish was checked against the stage the entry was at; it may have been moved since
					if (prev && publishes(ch) && ch.operation !== 'create') {
						const needed = notReady(prev);
						if (needed !== null) {
							throw {
								refusal: {
									ok: false,
									saved: false,
									status: 409,
									body: { error: 'stage', stage: needed, collection: slug, id: ch.id },
								} satisfies Refusal,
							};
						}
					}
					// here for every way of publishing: the button, bulk, a schedule, a release and a save that publishes,
					// which looks up only the relations it was sent. A create sends them all
					if (publishes(ch) && ch.operation !== 'create') {
						const issues = deletedRelations(ch.collection, ch.data);
						if (Object.keys(issues).length) {
							const body = { error: 'invalid', issues, collection: slug, id: ch.id };
							throw { refusal: { ok: false, saved: false, status: 400, body } satisfies Refusal };
						}
					}
					// another entry may have taken a slug made for this one, or gone, while the checks ran
					if (ch.recheck) {
						const { site, slugs, relations } = ch.recheck;
						for (const path of slugs) {
							const [name, locale] = path.split('.');
							const value = ch.data[name];
							if (locale === undefined) ch.data[name] = null;
							else if (isObject(value)) ch.data[name] = { ...value, [locale]: null };
						}
						if (slugs.length) fillSlugs(ch.collection, ch.data, ch.operation === 'create' ? null : ch.id, site);
						const issues = checkRelations(ch.collection, relations, site);
						if (Object.keys(issues).length) {
							throw {
								refusal: { ok: false, saved: false, status: 400, body: { error: 'invalid', issues } } satisfies Refusal,
							};
						}
					}
					const now = new Date().toISOString();
					if (ch.operation === 'create') {
						insertRow.run(
							ch.id,
							slug,
							JSON.stringify(ch.data),
							now,
							now,
							who.principal ? userIdOf(who.principal) : null,
							changesOf(ch.collection, null, ch.data, null, now),
							ch.site ?? null,
						);
						if (ch.collection.orderable) placeLast(db, slug, ch.id, ch.site ?? null);
					} else if (ch.operation === 'delete') {
						trash.put(slug, ch.id, who.author);
						deleteRow.run(slug, ch.id);
					} else if (ch.writesDraft) {
						const locales = changesOf(ch.collection, JSON.parse(prev!.data), ch.data, prev!.locale_changes, now);
						updateRow.run(JSON.stringify(ch.data), now, locales, slug, ch.id);
						setReview.run(
							reviewOf(ch.collection, JSON.parse(prev!.data), ch.data, prev!.locale_review, ch.machine),
							slug,
							ch.id,
						);
					}
					if (publishes(ch)) {
						// the very text of the draft, so its status reads as published
						setPublished.run((getRow.get(slug, ch.id) as unknown as Row).data, now, slug, ch.id);
						// the next change goes through the workflow again
						setStage.run(null, slug, ch.id);
					} else if (ch.live !== undefined) {
						// a live copy of its own, leaving the stage and the draft's status as they are
						if (prev?.published === null || prev?.published === undefined) ch.live = undefined;
						else setLiveCopy.run(JSON.stringify(ch.live), slug, ch.id);
					}
					if (ch.operation === 'unpublish') setPublished.run(null, null, slug, ch.id);
					if (ch.operation === 'stage') setStage.run(ch.stage!, slug, ch.id);
					// checked here, once the writes are in, so every way of writing is covered
					if (ch.collection.tree && ch.writesDraft && inCycle(db, slug, ch.id)) {
						const issues = { parent: ['An entry can’t be inside itself'] };
						throw {
							refusal: { ok: false, saved: false, status: 400, body: { error: 'invalid', issues } } satisfies Refusal,
						};
					}
					afters[i] = getRow.get(slug, ch.id) as Row | undefined;
					// an order of the shop whose stock was put back when it was cancelled stays cancelled, in both copies:
					// paid again, it would hold no stock while that stock is sold once more. Here, so every way of writing
					// (a save, a publish, a version restored, a release) is covered
					const after = afters[i];
					if (slug === config.shop?.orders && after && restockedOrder.get(ch.id)) {
						for (const text of [after.data, after.published])
							if (text !== null && (JSON.parse(text) as Doc).state !== 'cancelled') stop(409, 'restocked');
					}
				}
				if (!later) record();
				transaction.inCommit?.();
			});
		} catch (e) {
			if (e && typeof e === 'object' && 'refusal' in e) return e.refusal as Refusal;
			const issues = clashOf(current.collection, e);
			if (!issues) throw e;
			return { ok: false, saved: false, status: 400, body: { error: 'invalid', issues } };
		}

		/**
		 * Puts the rows back as they were, unless someone has changed one since. The revision is left out of
		 * that: a change a hook made and that was undone again raised it, though nothing else is different.
		 */
		const undo = () => {
			const unchanged = (now: Row | undefined, after: Row | undefined) =>
				JSON.stringify(now && { ...now, revision: 0 }) === JSON.stringify(after && { ...after, revision: 0 });
			try {
				atomically(() => {
					for (const [i, ch] of changes.entries()) {
						const { slug } = ch.collection;
						const now = getRow.get(slug, ch.id) as Row | undefined;
						if (!unchanged(now, afters[i])) throw new Error(`${slug}/${ch.id} changed meanwhile`);
						const was = befores[i];
						if (!was) deleteRow.run(slug, ch.id);
						else if (!now) {
							trash.forget(slug, was.id);
							reinsertRow.run(
								was.id,
								slug,
								was.data,
								was.created_at,
								was.updated_at,
								was.published,
								was.published_at,
								was.created_by,
								was.stage,
								was.locale_changes,
								was.site,
								was.sort_order,
								was.revision,
							);
							setReview.run(was.locale_review, slug, was.id);
						} else {
							// a draft written back is a write too, so a tag read meanwhile doesn't match it again
							const revision = ch.writesDraft ? now.revision + 1 : now.revision;
							undoUpdate.run(
								was.data,
								was.updated_at,
								was.published,
								was.published_at,
								was.stage,
								was.locale_changes,
								revision,
								slug,
								ch.id,
							);
							setReview.run(was.locale_review, slug, ch.id);
						}
					}
					transaction.onUndo?.();
				});
				return true;
			} catch (e) {
				console.error('brace-cms: a change could not be undone:', e);
				return false;
			}
		};

		/** What this change tells the automations. */
		const tell = (i: number) => {
			const ch = changes[i];
			const was = befores[i];
			const row = afters[i];
			const p = who.principal;
			const doc = (from: Row, view: View) => ({ ...toDoc(from, view), stage: stageOf(from) ?? undefined });
			const send = (event: AutomationEvent, from: Row, view: View, more: Partial<Trigger> = {}) =>
				automations.trigger(
					{
						event,
						collection: ch.collection.slug,
						id: ch.id,
						entry: doc(from, view),
						site: from.site ?? p?.site ?? null,
						user: p?.type === 'user' ? { email: p.user.email, role: p.user.role } : null,
						stage: stageOf(from) ?? undefined,
						...more,
					},
					p?.automation,
				);
			const differing = (a: string | null | undefined, b: string | null) =>
				changedFields(ch.collection, JSON.parse(a ?? '{}'), JSON.parse(b ?? '{}'));
			if (!row) return send('entry.deleted', was!, 'draft');
			if (ch.operation === 'create') send('entry.created', row, 'draft');
			if ((ch.operation === 'update' || ch.operation === 'restore') && !ch.autosave) {
				send('entry.updated', row, 'draft', { changed: differing(was?.data, row.data) });
			}
			if (publishes(ch))
				send('entry.published', row, 'published', { changed: differing(was?.published, row.published) });
			if (ch.operation === 'unpublish') send('entry.unpublished', row, 'draft');
			if (ch.operation === 'stage' && stageOf(was!) !== ch.stage) {
				send('stage.changed', row, 'draft', {
					from: stageOf(was!) ?? undefined,
					changed: differing(was!.data, row.data),
				});
			}
		};

		/**
		 * What the automations, the realtime streams and the CDN are told of a change that stays, once it is in. The
		 * CDN only of what a reader without a token sees: a draft save, a stage or an unpublished entry purges nothing.
		 */
		const announce = () => {
			purgeLater(() =>
				staleTags(
					changes.filter(
						(ch, i) =>
							goesLive(ch) || ((ch.operation === 'unpublish' || ch.operation === 'delete') && !!befores[i]?.published),
					),
				),
			);
			for (const [i, ch] of changes.entries()) {
				const was = befores[i];
				const row = afters[i];
				tell(i);
				realtime.emit({
					collection: ch.collection.slug,
					id: ch.id,
					site: (row ?? was)?.site ?? null,
					operation: ch.operation,
					row,
					published: goesLive(ch) || ch.operation === 'unpublish',
					wasPublished: was !== undefined && was.published !== null,
				});
			}
		};

		for (const [i, ch] of changes.entries()) {
			const was = befores[i];
			const row = afters[i];
			for (const hook of hooksOf(ch.collection, row ? 'afterChange' : 'afterDelete')) {
				const result = await runOne(hook, ch, who, sites[i], () =>
					row
						? {
								operation: ch.operation,
								doc: toDoc(row, 'draft'),
								previousDoc: was ? toDoc(was, 'draft') : null,
								publish: publishes(ch),
								autosave: !!ch.autosave,
							}
						: { doc: toDoc(was!, 'draft') },
				);
				if (result.ok) continue;
				console.error(`brace-cms: hook ${hook.name} failed:`, result.error);
				if (hook.onError === 'continue') continue;
				if (undo()) return failed(hook, ch, false);
				atomically(record);
				announce();
				return failed(hook, ch, true);
			}
		}
		if (later) atomically(record);
		announce();
		return { ok: true, rows: afters };
	};

	const app = new Hono<Env>();

	// a request that takes long is worth a look, as it holds up the others
	app.use('*', async (c, next) => {
		const started = performance.now();
		const work: Work = { parent: requestWork.getStore() };
		await requestWork.run(work, next);
		const took = performance.now() - started;
		if (took > slowRequestMs) {
			const worst = work.slowest ? `; slowest statement ${Math.round(work.slowest.ms)} ms: ${work.slowest.sql}` : '';
			console.warn(`brace-cms: ${c.req.method} ${new URL(c.req.url).pathname} took ${Math.round(took)} ms${worst}`);
		}
	});

	// no answer is read as another type than it says, and no address is sent to another site
	app.use('*', async (c, next) => {
		await next();
		c.header('x-content-type-options', 'nosniff');
		c.header('referrer-policy', 'same-origin');
	});

	// an answer that depends on who asks stays out of shared caches; a route that says how it is cached keeps that
	app.use('/api/*', async (c, next) => {
		await next();
		if (c.res.headers.has('cache-control')) return;
		// the sign-in routes find the session themselves, so no principal is set on them
		const signIn = /^\/api\/(auth|visitors)\//.test(c.req.path);
		const known = (c.get('principal')?.type ?? 'anonymous') !== 'anonymous';
		if (!signIn && !known && c.req.header('authorization') === undefined) return;
		c.header('cache-control', 'private, no-cache');
		c.header('vary', 'Authorization', { append: true });
	});

	// an `invalid` answer also names each message by a code and its parameters (`details`), for a
	// client that shows them in another language; `issues` stays as it is
	app.use('*', async (c, next) => {
		await next();
		if (c.res.status !== 400 && c.res.status !== 422) return;
		if (!c.res.headers.get('content-type')?.includes('application/json')) return;
		const body = (await c.res
			.clone()
			.json()
			.catch(() => null)) as { error?: unknown; issues?: unknown; details?: unknown } | null;
		if (body?.error !== 'invalid' || !isObject(body.issues) || body.details !== undefined) return;
		const details = detailsOf(body.issues as Issues);
		if (!details) return;
		const headers = new Headers(c.res.headers);
		headers.delete('content-length');
		c.res = new Response(JSON.stringify({ ...body, details }), { status: c.res.status, headers });
	});

	/** 401 when no token was sent, 403 when the token doesn't allow it. */
	const deny = (p: Principal) =>
		p.type === 'anonymous'
			? Response.json({ error: 'unauthorized' }, { status: 401 })
			: Response.json({ error: 'forbidden' }, { status: 403 });

	// an error a handler throws is answered by Hino, as `mapError` of engine.ts says: `invalid_json` or `internal`

	// who made a change, for the audit log
	const actorOf = (p: Principal | undefined): Actor =>
		p?.type === 'user'
			? { type: p.automation ? 'system' : 'user', name: p.user.email, id: p.user.id }
			: p?.type === 'key'
				? { type: 'key', name: `API key: ${p.key.name}`, id: p.key.id }
				: p?.type === 'system'
					? { type: 'system', name: p.name, id: null }
					: p?.type === 'visitor'
						? { type: 'anonymous', name: p.visitor.email, id: p.visitor.id }
						: { type: 'anonymous', name: null, id: null };
	const audit = createAudit(db, {
		days: config.audit?.days,
		trustProxy: config.trustProxy,
		actorOf: (c) => actorOf(c.get('principal')),
	});
	// the settings the admin may change (`emailFrom`, `siteUrl`), set below when the config has `flags`
	let settingOf: ((key: SettingKey) => string | undefined) | undefined;
	const mail = createMailer(config.email, {
		send: sendEmail,
		from: () => settingOf?.('emailFrom'),
		onFailure: (message, error, about) => {
			// a form's slug, "automation: <name>", "sign-in" or "shop"
			const automation = about.startsWith('automation: ') ? about.slice('automation: '.length) : null;
			const own = automation || about === 'sign-in' || about === 'shop';
			console.error(`brace-cms: an email of ${own ? about : `form ${about}`} was not sent:`, error);
			if (!db.isOpen) return;
			// who it was for and what it said stay out of the log
			audit.write(
				{ type: 'system', name: 'brace-cms', id: null },
				{
					action: 'email.failed',
					collection: automation ? 'automations' : about === 'shop' ? 'shop' : 'forms',
					details: {
						...(automation ? { automation } : about === 'shop' ? {} : { form: about }),
						recipients: message.to.length,
					},
				},
			);
		},
	});
	const automations = createAutomations(db, {
		config,
		mail,
		enqueueWebhook: webhooks.enqueue,
		call: async (path, init, { user, depth, chain }) =>
			app.request(path, init, { braceCall: { name: user.email, depth: 0, user, automation: { depth, chain } } }),
		entry: (slug, id) => {
			const collection = bySlug.get(slug);
			if (!collection) return undefined;
			// a single entry needs no id: it is that of the first site, unless one is given
			const own = !id && collection.single ? singleIdOf(collection, sites?.defaultSite ?? null) : id;
			const row = getRow.get(slug, own) as Row | undefined;
			return row ? { doc: { ...toDoc(row, 'draft'), stage: stageOf(row) ?? undefined }, site: row.site } : undefined;
		},
		mayRun: async (context, slug, id) => {
			const c = context as unknown as C;
			const p = c.get('principal');
			const collection = bySlug.get(slug);
			if (p.type !== 'user' || !collection) return false;
			if (perSite(collection) && !roles.mayUseSite(p.user.role, p.site)) return false;
			if (id === null)
				return userMay(p.user, slug, 'update') || userMay(p.user, slug, 'update', { created_by: p.user.id } as Row);
			const row = getRow.get(slug, id) as Row | undefined;
			if (!row || (perSite(collection) && row.site !== p.site) || !userMay(p.user, slug, 'update', row)) return false;
			c.set('collection', collection);
			return !(await rule(c, 'update', { doc: toDoc(row, 'draft') as unknown as AccessDoc }));
		},
		roleMay: (role, slug, action) => allows(roles.of(role), `automation:`, slug, action),
		mayPurge: (role) => roles.of(role).cache,
		purge: (tags) => purgeCache(tags),
		audit: (name, status, what, id) =>
			audit.write(
				{ type: 'system', name: `Automation: ${name}`, id: null },
				{
					action: 'automation.run',
					collection: what.collection ?? 'automations',
					entryId: what.id ?? null,
					details: { automation: id, status },
				},
			),
	});
	// before anything else, as a browser's preflight request carries no token. Credentials stay off,
	// so a cookie never goes across origins.
	if (config.cors) {
		const allow = cors({
			origin: config.cors.origins,
			allowMethods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
			allowHeaders: ['Authorization', 'Content-Type', 'If-Match'],
			exposeHeaders: ['Retry-After', 'ETag'],
			maxAge: 600,
		});
		app.use('/api/*', allow);
		app.use('/uploads/*', allow);
	}
	// first of the rest, so it also sees logins, which come before the token is checked
	app.use('/api/*', audit.middleware);

	/** The sites a role works in, for the admin's switcher. */
	const sitesOf = (role: string) =>
		(sites?.sites ?? [])
			.filter((s) => roles.mayUseSite(role, s.name))
			.map((s) => ({ name: s.name, label: s.label ?? null }));
	const roleNames = new Set<string>([...builtInRoles, ...Object.keys(config.roles ?? {})]);
	const outside = createOutside(db, config, (role) => roleNames.has(role));
	const theme = themeCss(config.admin);
	// the tables and columns that brace-auth has got since this database was made: tickets, limits, bans, what a
	// session says about itself. Nothing that is there changes.
	await upgradeTables(db);
	const tokens = createTokens(db);
	const sendLink = (to: string, subject: string, text: string) => mail({ to: [to], subject, text }, 'sign-in');
	const visitors = createVisitors(db, {
		config,
		tokens,
		send: sendLink,
		addressOf: audit.addressOf,
		isAdmin: (c) => {
			const p = (c as unknown as C).get('principal');
			return p.type === 'user' && roles.of(p.user.role).admin;
		},
	});
	// the AI help of `config.ai`: who may use it, and within which limits
	const askAi = config.ai ? createAiClient(config.ai, { env, fetchFn: aiFetch }) : undefined;
	const aiLimiter = createAiLimiter(now);
	const aiRoles = new Set<string>(config.ai?.roles ?? defaultAiRoles);
	const store = createSettings(db);
	/** The limits an admin set on the settings page, for everyone without limits of their own. */
	const aiDefaults = () => {
		const { off, ...limits } = storedLimits(store.get(aiLimitsKey));
		return limits;
	};
	const readUserAi = db.prepare('SELECT ai FROM users WHERE id = ?');
	/** The user's own limits and switch; a user known only to an outside login has none. */
	const userAiOf = (id: string) => storedLimits((readUserAi.get(id) as { ai: string | null } | undefined)?.ai);
	/** Whether the user may use the AI help, and how often; for `/api/auth/me` and the gate. */
	const aiOf = (user: User) => {
		const own = userAiOf(user.id);
		return {
			allowed: aiRoles.has(user.role) && !own.off,
			off: own.off === true,
			limits: effectiveLimits(own, aiDefaults(), config.ai?.limits),
		};
	};
	const providers = config.auth?.providers ?? {};
	const twoFactorSetting = db.prepare('SELECT value FROM settings WHERE key = ?');
	const defaultRole = config.auth?.defaultRole;
	const auth = createAuth<User>(db, {
		issuer: 'brace-cms',
		columns: ['role'],
		newAccount: (how) =>
			how.via === 'setup'
				? { role: 'admin' }
				: how.via === 'invite'
					? { role: String(how.data.role) }
					: defaultRole
						? { role: defaultRole }
						: null,
		twoFactorRequired: () =>
			(twoFactorSetting.get(twoFactorRequiredKey) as { value: string } | undefined)?.value === 'true',
		onEvent: noteEvent,
		providers: Object.entries(providers).map(([name, provider]) => ({ name, label: labelOf(name, provider) })),
		passkeys: !!config.auth?.passkeys,
		me: (user) => ({
			permissions: roles.of(user.role),
			sites: sitesOf(user.role),
			// the admin's links of `admin.links` that this role sees
			links: adminLinksFor(config.admin?.links, user.role),
			...(schemaFile && roles.of(user.role).admin ? { builder: true } : {}),
			...(config.visitors && roles.of(user.role).admin ? { visitors: true } : {}),
			// the settings page: GET /api/configuration and the defaults under it
			...(roles.of(user.role).admin ? { settings: true } : {}),
			...(config.ai ? { ai: aiOf(user) } : {}),
			// which collections are the shop's, for the order panel: never the keys, addresses or anything else of `shop`
			...(config.shop
				? {
						shop: {
							products: config.shop.products,
							orders: config.shop.orders,
							currency: config.shop.currency,
							// may refund and cancel; the server asks again, with the order's own rules
							manage: isShopAdmin({ user }),
						},
					}
				: {}),
			...(theme ? { theme } : {}),
		}),
		status: theme ? { theme } : undefined,
		external:
			outside &&
			(async (request) => {
				const found = await outside(request);
				return found && 'refused' in found
					? { refused: found.refused, status: found.refused === 'no_role' ? 403 : 500 }
					: found;
			}),
		passwordLogin: config.auth?.passwordLogin,
		addressOf: audit.addressOf,
		links:
			config.email && config.url
				? {
						tokens,
						url: (kind, token) =>
							`${(settingOf?.('siteUrl') ?? config.url)!.replace(/\/+$/, '')}/${kind === 'reset' ? 'reset' : 'login/link'}?token=${token}`,
						magic: !!config.auth?.magicLinks,
						send: sendLink,
					}
				: undefined,
	});
	const oauth = createOAuth<User>(db, {
		auth,
		providers,
		urls: config.url
			? {
					page: (name) => `${config.url}/login/oauth/${name}/callback`,
					api: (name) => `${config.url}/api/auth/oauth/${name}/callback`,
				}
			: undefined,
		client: oauthClient,
		onEvent: noteEvent,
		onError: (message, error) => console.error(`brace-cms: ${message}`, error),
	});
	const visitorOAuth = createVisitorOAuth(config, { oauth, tokens, visitors });
	// Sign-in is brace-auth's: its routers decide access themselves, and answer before the caller is looked for
	// (`signIn.answers` below), so a session that may only set up two-factor login still reaches them.
	const userPasskeys = createPasskeys(db, {
		settings: config.auth?.passkeys && {
			...config.auth.passkeys,
			rpName: config.auth.passkeys.rpName ?? 'brace-cms',
		},
		realm: userRealm,
		webauthn,
		personById: (id) => db.prepare('SELECT id, email, role FROM users WHERE id = ?').get(id) as User | undefined,
		sessionUser: (token) => auth.userForToken(token),
		startSession: (c, user, via) => auth.signIn(c, user as User, via, true),
		ticketUser: (ticket) => auth.ticketUser(ticket),
		finishTicket: (c, ticket, user, via) => auth.finishTicket(c, ticket, user as User, via),
		confirm: (c, user, password) => auth.confirm(c, user as User, password),
		revokeTickets: (id) => auth.revokeTickets(id),
		addressOf: audit.addressOf,
		onEvent: noteEvent,
	});
	// the passkeys of visitors, before the principal middleware like the admin's
	const visitorPasskeys = createPasskeys(db, {
		settings: config.visitors?.passkeys && {
			...config.visitors.passkeys,
			rpName: config.visitors.passkeys.rpName ?? 'brace-cms',
		},
		realm: visitorRealm,
		webauthn,
		personById: visitors.personById,
		sessionUser: visitors.forToken,
		startSession: visitors.signInDirect,
		ticketUser: visitors.ticketVisitor,
		finishTicket: visitors.finishTicket,
		confirm: visitors.confirm,
		revokeTickets: visitors.revokeTickets,
		addressOf: audit.addressOf,
		onEvent: noteEvent,
	});
	const signIn = routesOf([
		{
			path: 'api/auth',
			router: new Hono().route('/', auth.routes).route('/', oauth.routes).route('/', userPasskeys.routes),
		},
		{ path: 'api/visitors', router: visitorPasskeys.routes },
	]);
	mounts.push(...signIn.mounts);

	const keys = createKeys(
		db,
		config.collections.map((c) => c.slug),
	);

	// a token that is sent must be valid; no token at all reaches only public collections
	app.use(
		'/api/*',
		createMiddleware<Env>(async (c, next) => {
			// a route of the sign-in routers: they find the session themselves, as they did when they were mounted first
			if (signIn.answers(c)) return next();
			const token = bearer(c.req.header('authorization'));
			// the site: ?site= first, then the host the API was reached through, then the first site
			let site: string | null = null;
			if (sites) {
				const asked = c.req.query('site');
				if (asked !== undefined) {
					if (!sites.sites.some((s) => s.name === asked)) {
						const names = sites.sites.map((s) => s.name).join(', ');
						return c.json({ error: 'invalid', issues: { site: [`Must be one of: ${names}`] } }, 400);
					}
					site = asked;
				} else {
					const forwarded = forwardedHop(c.req.header('x-forwarded-host'), trustedHops(config.trustProxy));
					const host = (forwarded ?? c.req.header('host') ?? '')
						.split(',')[0]
						.trim()
						.toLowerCase()
						.replace(/:\d+$/, '');
					site = sites.sites.find((s) => s.domains?.includes(host))?.name ?? sites.defaultSite;
				}
			}
			let principal: Principal = { type: 'anonymous', site };
			// not set by the server that handles HTTP requests, whose env holds Node's request
			const inProcess = c.env?.braceCall;
			if (inProcess) {
				const { user, name, depth, automation } = inProcess;
				// an automation is a user with a role, so it meets the checks a user does
				principal = user ? { type: 'user', user, automation, site } : { type: 'system', name, depth, automation, site };
			} else if (token?.startsWith(visitorPrefix)) {
				const visitor = visitors.forToken(token);
				if (visitor) principal = { type: 'visitor', visitor, site };
			} else if (token?.startsWith(keyPrefix)) {
				const key = keys.keyForToken(token);
				if (key) principal = { type: 'key', key, site };
			} else if (token?.startsWith(previewPrefix)) {
				const claims = preview.verify(token);
				if (claims) {
					if (claims.site !== site) return c.json({ error: 'forbidden' }, 403);
					principal = { type: 'preview', collection: claims.collection, id: claims.id, site: claims.site };
				}
			} else {
				// an outside login comes before the session
				const found = await outside?.(c.req.raw);
				if (found) {
					if ('refused' in found) return c.json({ error: found.refused }, found.refused === 'no_role' ? 403 : 500);
					principal = { type: 'user', user: found.user, site };
				} else if (token) {
					const user = await auth.userForToken(token);
					// required but not set up yet: the session can only set it up, under /api/auth
					if (user && (await auth.mustSetUpTwoFactor(user.id))) return c.json({ error: 'two_factor_setup' }, 403);
					if (user) principal = { type: 'user', user, site };
				}
			}
			if (token && principal.type === 'anonymous') return c.json({ error: 'unauthorized' }, 401);
			c.set('principal', principal);
			await next();
		}),
	);

	// keys can't manage keys, users, webhooks or backups; only an admin can
	const usersWith = (allowed: (perms: Permissions) => boolean) =>
		createMiddleware<Env>(async (c, next) => {
			const principal = c.get('principal');
			if (principal.type !== 'user' || !allowed(roles.of(principal.user.role))) return deny(principal);
			await next();
		});
	const adminsOnly = usersWith((perms) => perms.admin);
	// for the routes under /api/configuration/environment: admins, and keys made with `environment`, which open nothing else
	const environmentReaders = createMiddleware<Env>(async (c, next) => {
		const principal = c.get('principal');
		if (!mayReadEnvironment(principal, roles.of)) return deny(principal);
		await next();
	});
	// a release can publish entries of any collection, so it takes publish on all of them
	const publishers = usersWith((perms) => perms.releases);
	// anyone the middleware above let through: for routes whose handler decides the rest itself
	const caller = createMiddleware<Env>(async (c, next) => {
		// a controller outside /api would get here without one
		if (!c.get('principal')) return c.json({ error: 'unauthorized' }, 401);
		await next();
	});
	app.use('/api/keys/*', adminsOnly);
	wire(KEYS, keys, [KeysController]);
	if (visitorOAuth.handlers) {
		provided.push({ provide: VISITOR_OAUTH, useValue: visitorOAuth });
		controllers.push(VisitorOAuthController);
	}
	if (visitors.enabled) {
		provided.push({ provide: VISITORS, useValue: visitors });
		controllers.push(VisitorsController);
	}
	const users = createUsers(db, {
		roles,
		author: (c) => authorOf((c as unknown as C).get('principal')),
		userId: (c) => userIdOf((c as unknown as C).get('principal')),
	});
	app.use('/api/users/*', adminsOnly);
	wire(USERS, users, [UsersController]);
	app.use('/api/releases/*', publishers);
	wire(RELEASES, releases, [ReleasesController]);
	core.getCollectionIdReleases = on('/api/:collection/:id/releases', (c) =>
		c.json(releases.forEntry(c.req.param('collection'), c.req.param('id'))),
	);
	app.use('/api/schedules', publishers);
	core.getSchedules = on('/api/schedules', (c) => c.json(scheduler.all()));
	app.use('/api/webhooks/*', adminsOnly);
	wire(WEBHOOKS, webhooks, [WebhooksController]);
	app.use('/api/audit/*', adminsOnly);
	wire(AUDIT, audit, [AuditController]);
	// the flags as the caller may read them, set below when the config has `flags`
	let flagsOf: ((p: Principal, locale: string | null) => Promise<Record<string, unknown>>) | undefined;
	// no cache tags and never stored: it differs by caller and holds the state of the server
	core.getConfigurationEnvironment = on('/api/configuration/environment', async (c) => {
		const settings: Record<string, unknown> = {};
		if (flagsOf) settings.flags = await flagsOf(c.get('principal'), loc?.defaultLocale ?? null);
		if (config.ai) settings.ai = { limits: aiDefaults() };
		c.header('cache-control', 'private, no-store');
		return c.json({
			version: version ?? null,
			nodeEnv: env.NODE_ENV ?? null,
			variables: checkEnv(config, env),
			config: configValues(config),
			settings,
		});
	});
	/** The AI part of the settings page: the config as admins may see it (the key's name, never its value) and the limits. */
	const aiSettings = () => {
		if (!config.ai) return null;
		const keyEnv = aiKeyEnv(config.ai);
		const stored = aiDefaults();
		return {
			provider: config.ai.provider,
			model: config.ai.model,
			baseUrl: config.ai.baseUrl ?? null,
			apiKeyEnv: keyEnv ?? null,
			keySet: keyEnv ? typeof env[keyEnv] === 'string' && env[keyEnv] !== '' : null,
			roles: [...aiRoles],
			limits: {
				config: effectiveLimits({}, {}, config.ai.limits),
				stored,
				effective: effectiveLimits({}, stored, config.ai.limits),
				bounds: aiLimitBounds,
			},
		};
	};
	// the settings page, for admins: site-wide values kept in the database
	core.getConfiguration = on('/api/configuration', (c) => {
		c.header('cache-control', 'private, no-store');
		return c.json({ ai: aiSettings() });
	});
	// the AI limits for everyone without their own; what is left out (or null) comes from the config again
	core.putConfigurationAi = on('/api/configuration/ai', async (c) => {
		if (!config.ai) return c.json({ error: 'not_found' }, 404);
		const parsed = parseLimits(await c.req.json(), false);
		if (!parsed.ok) return c.json({ error: 'invalid', issues: parsed.issues }, 400);
		const from = aiDefaults();
		store.set(aiLimitsKey, JSON.stringify(parsed.value));
		note(c, { action: 'configuration.ai', collection: 'configuration', details: { from, to: parsed.value } });
		return c.json({ ai: aiSettings() });
	});
	// `/api/configuration/*` holds the settings pages; this one is for roles with `cache`, users only
	const cachers = usersWith((perms) => perms.cache);
	core.getConfigurationCache = on('/api/configuration/cache', (c) =>
		c.json({
			configured: Boolean(config.cache?.purge),
			provider: config.cache?.purge?.provider ?? null,
			recent: webhooks.deliveriesOf('cache-purge', 50),
		}),
	);
	core.postConfigurationCachePurge = on('/api/configuration/cache/purge', async (c) => {
		if (!config.cache?.purge) return c.json({ error: 'cache_not_configured' }, 409);
		const body = (await c.req.json().catch(() => ({}))) as { collection?: unknown } | null;
		const wanted = body?.collection;
		if (wanted !== undefined && typeof wanted !== 'string') return c.json({ error: 'invalid' }, 400);
		let tags = ['brace'];
		if (wanted !== undefined) {
			const known = new Map(config.collections.map((one) => [one.slug, one]));
			if (!known.has(wanted)) return c.json({ error: 'not_found' }, 404);
			tags = [collectionTag(wanted), listTag(wanted)];
		}
		purgeCache(tags);
		note(c, { action: 'cache.purge', collection: wanted ?? null, details: { tags } });
		return c.json({ queued: tags.length }, 202);
	});
	core.postPreviewRotate = on('/api/preview/rotate', (c) => {
		preview.rotate();
		note(c, { action: 'preview.rotate', collection: 'preview' });
		return c.json({ ok: true });
	});
	// the server code of the config, for admins to see what each part may do
	core.getModules = on('/api/modules', (c) => {
		const listed = [null, ...(config.modules ?? [])].map((module) => {
			const name = module?.name ?? null;
			return {
				name,
				label: module?.label ?? null,
				description: module?.description ?? null,
				permissions: module ? (module.permissions ?? []) : null,
				allowedHosts: module?.allowedHosts ?? [],
				hooks: hooks
					.filter((h) => h.module === name)
					.map(({ name, kind, collections, priority, timeout, onError }) => ({
						name,
						kind,
						collections,
						priority,
						timeout,
						onError,
					})),
				endpoints: listEndpoints(config)
					.filter((e) => e.module === name)
					.map(({ endpoint: { method, path, access } }) => ({
						method,
						path: `/api${path}`,
						access: access === 'public' ? 'public' : access ? 'rule' : 'signed-in',
					})),
			};
		});
		// the config's own code is listed only when it has some
		return c.json(listed.filter((m) => m.name !== null || m.hooks.length || m.endpoints.length));
	});
	if (schemaFile) {
		const builder = createBuilder({ config: configAsWritten, db, schemaFile });
		app.use('/api/builder/*', adminsOnly);
		mappers.push(builder.mapError);
		wire(BUILDER, builder, [BuilderController]);
	}
	const forms = createForms(db, {
		config,
		mail,
		emit: (data, site) => {
			webhooks.emit('form.submit', data);
			const { form, submission } = data as unknown as { form: string; submission: NonNullable<Trigger['submission']> };
			automations.trigger({ event: 'form.submitted', form, submission, site, user: null });
		},
		addressOf: audit.addressOf,
		contextFor: (name, site, signal) => contextFor(name, null, null, site, signal),
		captchaFetch,
	});
	// anyone may send a form; the rest of these routes are for those who read submissions
	const formReaders = createMiddleware<Env>(async (c, next) => {
		if (c.req.method === 'POST') return next();
		const p = c.get('principal');
		if (p.type !== 'user' || !roles.of(p.user.role).forms || (sites && !roles.mayUseSite(p.user.role, p.site)))
			return deny(p);
		await next();
	});
	app.use('/api/forms/*', formReaders);
	wire(FORMS, forms, [FormSubmitController, FormsController]);
	// the shop's checkout, open to anyone who may read the products; before /api/:collection, as `shop` is reserved
	if (config.shop) {
		const products = bySlug.get(config.shop.products)!;
		const secretKeyEnv = shopSecretKeyEnv(config.shop);
		const shop = createShop(db, {
			shop: config.shop,
			products,
			defaultLocale: loc?.defaultLocale ?? null,
			locales: loc?.locales ?? [],
			secretKey: () => env[secretKeyEnv],
			now,
			addressOf: audit.addressOf,
			// as withCollection decides a published read
			mayRead: async (c) => {
				const p = c.get('principal') as Principal;
				if (perSite(products) && p.type === 'user' && !roles.mayUseSite(p.user.role, p.site)) return false;
				return canRead(p, products);
			},
			// as findDoc and inThisSite find an entry for the published view
			published: (id, site) => {
				const row = getRow.get(products.slug, id) as Row | undefined;
				if (!row || row.published === null || (perSite(products) && row.site !== site)) return undefined;
				return toDoc(row, 'published');
			},
			visible: (c, doc) => hideFields(c.get('principal') as Principal, products, doc),
			stripeFetch,
		});
		wire(SHOP, shop, [ShopController]);
		const orders = bySlug.get(config.shop.orders)!;
		// how the shop's webhook and an admin's refund or cancel read and write entries: through `change`, as an
		// editor's save does
		const shopEntries: ShopEntries = {
			get: (slug, id) => {
				const row = getRow.get(slug, id) as Row | undefined;
				if (!row) return undefined;
				const live = row.published === null ? null : JSON.parse(row.published);
				return { draft: JSON.parse(row.data), live, revision: row.revision, site: row.site };
			},
			prepare: async (collection, data) => {
				const copy = structuredClone(data);
				fillRowIds(collection.fields, copy);
				const full = validate(collection, copy, { locales: loc });
				const issues = full.ok ? await validateCustom(collection, full.data) : full.issues;
				return full.ok && !Object.keys(issues).length
					? { data: full.data, issues: [] }
					: { data: copy, issues: Object.keys(issues) };
			},
			write: async (list, transaction, by) => {
				const principal = by ? (by.get('principal') as Principal) : null;
				const outcome = await change(
					list.map((w) =>
						w.kind === 'create'
							? {
									collection: w.collection,
									id: w.id,
									operation: 'create' as const,
									data: w.data,
									publish: true,
									site: perSite(w.collection) ? w.site : null,
								}
							: {
									collection: w.collection,
									id: w.id,
									operation: 'update' as const,
									data: w.data,
									base: w.base,
									live: w.live,
									stock: w.stock,
								},
					),
					principal ? { principal, author: authorOf(principal) } : { principal: null, author: 'Shop' },
					transaction,
				);
				return outcome.ok ? { ok: true } : outcome;
			},
		};
		// Stripe's webhook: the only way an order is made
		const webhookSecretEnv = shopWebhookSecretEnv(config.shop);
		const webhook = createShopWebhook(db, {
			shop: config.shop,
			products,
			orders,
			secretKey: () => env[secretKeyEnv],
			webhookSecret: () => env[webhookSecretEnv],
			now,
			mail,
			entries: shopEntries,
			// the links in the confirmation: absolute, so they need the server's public address, and good for days
			downloads: (order) => {
				const base = (settingOf?.('siteUrl') ?? config.url)?.replace(/\/+$/, '');
				if (!base || !downloads) return [];
				const until = Math.floor(now() / 1000) + downloads.days * 86_400;
				return orderFiles(order, until).map((file) => ({ ...file, url: base + file.url }));
			},
		});
		wire(SHOP_WEBHOOK, webhook, [ShopWebhookController]);
		// an admin's refund and cancel, and a visitor's own orders
		const shopOrders = createShopOrders(db, {
			products,
			orders,
			secretKey: () => env[secretKeyEnv],
			now,
			entries: shopEntries,
			// a signed-in user whose role is admin (the rule of ordersCollection(), whatever rules the collection was
			// given), whom the role, the site and the orders collection's own update rule let change this order
			mayManage: async (c, id) => {
				const p = c.get('principal') as Principal;
				if (p.type !== 'user' || p.automation || !isShopAdmin(argsOf(p))) return deny(p);
				if (sites && !roles.mayUseSite(p.user.role, p.site)) return deny(p);
				const row = getRow.get(orders.slug, id) as Row | undefined;
				if (!row || (perSite(orders) && row.site !== p.site)) return c.json({ error: 'not_found' }, 404);
				if (!userMay(p.user, orders.slug, 'update', row)) return deny(p);
				const rule = orders.access?.update;
				const doc = toDoc(row, 'draft');
				if (typeof rule === 'function' && !(await rule({ ...argsOf(p), doc, data: fieldsOf(doc) }))) return deny(p);
				return undefined;
			},
			// cancelling puts stock back into a product as the caller's own save of it would: by the role and the
			// products collection's update rule
			mayRestock: async (c, id) => {
				const p = c.get('principal') as Principal;
				const row = getRow.get(products.slug, id) as Row | undefined;
				if (p.type !== 'user' || !row || !userMay(p.user, products.slug, 'update', row)) return false;
				const rule = products.access?.update;
				const doc = toDoc(row, 'draft');
				return typeof rule !== 'function' || (await rule({ ...argsOf(p), doc, data: fieldsOf(doc) }));
			},
			siteOf: (c) => (perSite(orders) ? (c.get('principal') as Principal).site : null),
			visible: (c, doc) => hideFields(c.get('principal') as Principal, orders, doc),
			downloads: downloads?.sells ? (order) => orderFiles(order) : undefined,
			stripeFetch,
		});
		wire(SHOP_ORDERS, shopOrders, [ShopOrdersController]);
		// a visitor's orders go into their data export, and deleting the account unlinks them; old checkouts lose the buyer
		visitors.attachShop(
			createShopPrivacy(db, {
				orders,
				entries: shopEntries,
				now,
				visible: (c, doc) => hideFields(c.get('principal' as never) as Principal, orders, doc),
			}),
		);
	}
	// anyone who may change an entry may start a manual automation on it; the rest is for admins
	const automationUsers = createMiddleware<Env>(async (c, next) => {
		const manual =
			(c.req.method === 'GET' && c.req.path.endsWith('/automations/manual')) ||
			(c.req.method === 'POST' && c.req.path.endsWith('/run'));
		const p = c.get('principal');
		if (p.type !== 'user' || p.automation || (!manual && !roles.of(p.user.role).admin)) return deny(p);
		await next();
	});
	app.use('/api/automations/*', automationUsers);
	wire(AUTOMATIONS, automations, [AutomationsController]);
	const backups = createBackups(db, config.backups);
	app.use('/api/backups/*', adminsOnly);
	wire(BACKUPS, backups, [BackupsController]);

	// public files are public to read; writing them, and seeing the private ones, takes a role with media, or a
	// write key for every collection
	const mediaUsers = createMiddleware<Env>(async (c, next) => {
		const p = c.get('principal');
		const allowed = c.req.method === 'GET' || mayManageMedia(p);
		if (!allowed || (p.type === 'user' && !roles.mayUseSite(p.user.role, p.site))) return deny(p);
		await next();
	});
	app.use('/api/media/*', mediaUsers);
	wire(MEDIA, media, [MediaController, UploadsController]);

	// what a signed-in user finds on opening the admin, from the collections their role reads
	core.getDashboard = on('/api/dashboard', async (c) => {
		const p = c.get('principal');
		if (p.type !== 'user') return deny(p);
		const { user, site } = p;
		const readable = (await readableCollections(p)).filter((x) => !perSite(x) || roles.mayUseSite(user.role, site));
		const titled = async (row: Row) => {
			const collection = bySlug.get(row.collection)!;
			const title = titleOf(collection, await hideFields(p, collection, toDoc(row, 'draft')));
			return { collection: row.collection, id: row.id, title, status: statusOf(row) };
		};
		/** The newest entries of the site, among these collections, that also meet `more`. */
		const newest = async (collections: Collection[], more = '') => {
			// the index has the entries of one collection and site in order; asked for several at once, SQLite would
			// read all of their entries and sort them
			const newestOf = db.prepare(
				`SELECT * FROM entries WHERE collection = ? AND site IS ? ${more} ORDER BY updated_at DESC, id DESC LIMIT 10`,
			);
			const rows = collections.flatMap(({ slug }) =>
				(site === null ? [null] : [null, site]).flatMap((of) => newestOf.all(slug, of) as unknown as Row[]),
			);
			rows.sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0));
			return Promise.all(
				rows.slice(0, 10).map(async (row) => {
					const latest = db
						.prepare('SELECT author FROM versions WHERE collection = ? AND entry_id = ? ORDER BY id DESC LIMIT 1')
						.get(row.collection, row.id) as { author: string | null } | undefined;
					return {
						...(await titled(row)),
						stage: stageOf(row),
						updatedAt: row.updated_at,
						author: latest?.author ?? null,
					};
				}),
			);
		};
		// waiting for review: unpublished work that has left the first stage of its workflow
		const inWorkflow = readable.filter((x) => x.workflow);
		const waiting = inWorkflow.map(
			(x) => `(collection = '${x.slug}' AND stage != '${x.workflow!.stages[0].name.replaceAll("'", "''")}')`,
		);
		const review = waiting.length
			? await newest(inWorkflow, `AND (published IS NULL OR published != data) AND (${waiting.join(' OR ')})`)
			: [];

		const scheduled: object[] = [];
		for (const item of scheduler.all()) {
			const collection = readable.find((x) => x.slug === item.collection);
			const row = collection && (getRow.get(item.collection, item.entryId) as Row | undefined);
			if (!row || (row.site !== null && row.site !== site) || !userMay(user, row.collection, 'publish', row)) continue;
			scheduled.push({ ...(await titled(row)), action: item.action, at: item.at });
			// they come in the order of their time, and ten are shown
			if (scheduled.length === 10) break;
		}
		if (roles.of(user.role).releases) {
			const releasesDue = db
				.prepare("SELECT id, name, scheduled_at FROM releases WHERE status = 'open' AND scheduled_at IS NOT NULL")
				.all();
			for (const release of releasesDue as { id: string; name: string; scheduled_at: string }[]) {
				scheduled.push({ release: release.id, title: release.name, action: 'publish', at: release.scheduled_at });
			}
		}
		scheduled.sort((a, b) => (a as { at: string }).at.localeCompare((b as { at: string }).at));
		const tasks: object[] = [];
		for (const task of comments.openTasksOf(user.id)) {
			const collection = readable.find((x) => x.slug === task.collection);
			const row = collection && (getRow.get(task.collection, task.entry_id) as Row | undefined);
			if (!row || (row.site !== null && row.site !== site) || !userMay(user, row.collection, 'read', row)) continue;
			tasks.push({ ...(await titled(row)), task: task.body, from: task.author_email, at: task.created_at });
			if (tasks.length === 10) break;
		}
		return c.json({
			recent: await newest(readable),
			review,
			scheduled: scheduled.slice(0, 10),
			tasks,
		});
	});

	// the sites, for the admin's switcher and for sites that want to know their languages
	core.getSites = on('/api/sites', (c) =>
		c.json(
			(sites?.sites ?? []).map((s) => ({
				name: s.name,
				label: s.label ?? null,
				locales: s.locales ?? loc?.locales ?? [],
				domains: s.domains ?? [],
			})),
		),
	);

	/** The collections a caller may read, in the config's order. */
	const readableCollections = async (p: Principal) => {
		const listed: Collection[] = [];
		for (const collection of config.collections) {
			// a user sees the collections their role works with, not every public one
			const shown =
				p.type === 'user'
					? userMay(p.user, collection.slug, 'read') && (await readRule(p, collection))
					: await canRead(p, collection);
			if (shown) listed.push(collection);
		}
		return listed;
	};

	core.getOpenapi = on('/api/openapi.json', async (c) =>
		c.json(generateOpenApi(config, await readableCollections(c.get('principal')))),
	);

	core.getCollections = on('/api/collections', async (c) => {
		const listed = await readableCollections(c.get('principal'));
		// functions stay on the server; the admin only needs to know there is a preview, and asks
		// /access what the rules allow
		return c.json(
			listed.map((collection) => ({ ...collection, preview: collection.preview ? true : undefined, hooks: undefined })),
		);
	});

	// the languages of the content, for the admin and for sites that build a language switcher
	core.getLocales = on('/api/locales', (c) =>
		c.json({
			defaultLocale: loc?.defaultLocale ?? null,
			// the languages of the site asked for
			locales: siteLocales(c.get('principal').site).map((code) => ({ code, dir: textDirection(code) })),
		}),
	);

	/** What `close()` also stops: the flag reads are saved. */
	const flagStops: (() => void)[] = [];
	// the feature flags of the site and locale asked for, only with `flags` in the config: without it a collection
	// may be called `flags`. Public flags to everyone, the rest to those who may read the flags collection.
	if (config.flags !== undefined) {
		const flagsCollection = bySlug.get(flagsSlug)!;
		const flags = createFlags<Principal>({ config, db, canRead: (p) => canRead(p, flagsCollection) });
		// when each flag was last returned below, kept in memory and saved to the settings once a minute and at close
		const flagReads = createFlagReads({ settings: createSettings(db), now });
		flagStops.push(flagReads.close);
		const flagsAdmin = createFlagsAdmin({ config, db, reads: flagReads, now });
		flagsOf = (p, locale) => flags.document(p, locale);
		settingOf = flags.setting;
		core.getFlags = on('/api/flags', async (c) => {
			const p = c.get('principal');
			const asked = c.req.query('locale');
			// the site was checked on arrival; the locale must be one of the site's, as for entries
			const allowed = siteLocales(p.site);
			if (asked !== undefined && !allowed.includes(asked)) {
				const issue = allowed.length ? `Must be one of: ${allowed.join(', ')}` : 'The content has no locales';
				return c.json({ error: 'invalid', issues: { locale: [issue] } }, 400);
			}
			const document = { flags: await flags.document(p, asked ?? loc?.defaultLocale ?? null) };
			// never blocks or fails the read
			flagReads.record(Object.keys(document.flags));
			c.header('vary', 'Authorization', { append: true });
			// what anyone gets is the same for everyone, so a CDN keeps it briefly and is purged when a flag changes
			if (p.type === 'anonymous') {
				c.header('cache-control', 'public, max-age=10');
				for (const [name, value] of Object.entries(tagHeaders(new Set(['flags'])))) c.header(name, value);
			} else c.header('cache-control', 'private, no-cache');
			return c.json(document);
		});
		// the admin's view of the flags and their export, for users who may read the flags collection: the
		// controller lets any user in (`signedIn`), and `flagsFor` refuses one who may not read it
		const flagsFor = async (p: Principal) => {
			if (!(await canRead(p, flagsCollection))) return null;
			return flags.document(p, loc?.defaultLocale ?? null);
		};
		core.getConfigurationFlags = on('/api/configuration/flags', async (c) => {
			const effective = await flagsFor(c.get('principal'));
			if (!effective) return deny(c.get('principal'));
			c.header('cache-control', 'private, no-store');
			return c.json(flagsAdmin.list(effective));
		});
		core.getConfigurationFlagsExport = on('/api/configuration/flags/export', async (c) => {
			const effective = await flagsFor(c.get('principal'));
			if (!effective) return deny(c.get('principal'));
			const out = flagsAdmin.exported(effective);
			// a read, but one the audit log keeps
			note(c, { action: 'flags.export', collection: flagsSlug, details: { count: out.flags.length }, always: true });
			c.header('content-disposition', 'attachment; filename="flags.json"');
			c.header('cache-control', 'private, no-store');
			return c.json(out);
		});
	}

	// open to all, as the site needs them to answer old addresses
	core.getRedirects = on('/api/redirects', async (c) => {
		const p = c.get('principal');
		const locale = c.req.query('locale') ?? null;
		const readable = new Set((await readableCollections(p)).map((collection) => collection.slug));
		if (p.type === 'anonymous')
			for (const [name, value] of Object.entries(tagHeaders(new Set(['redirects'])))) c.header(name, value);
		return c.json(redirects.list(p.site, locale, readable));
	});
	core.postRedirects = on('/api/redirects', async (c) => {
		const p = c.get('principal');
		const result = redirects.add(await c.req.json().catch(() => null), p.site, p.type === 'user' ? p.user.email : null);
		if (!('issues' in result)) purgeLater(() => ['redirects']);
		return 'issues' in result ? c.json({ error: 'invalid', issues: result.issues }, 400) : c.json(result.redirect, 201);
	});
	core.deleteRedirectsId = on('/api/redirects/:id', (c) => {
		if (!redirects.remove(c.req.param('id'), c.get('principal').site)) return c.json({ error: 'not_found' }, 404);
		purgeLater(() => ['redirects']);
		return c.json({ ok: true });
	});

	/** The trashed entry when the caller may delete it, which is what it takes to see and restore it. */
	const trashed = async (c: Context<Env>, row: TrashRow | undefined) => {
		const p = c.get('principal');
		const collection = row && bySlug.get(row.collection);
		if (
			!collection ||
			p.type !== 'user' ||
			(perSite(collection) && (row.site !== p.site || !roles.mayUseSite(p.user.role, p.site)))
		)
			return undefined;
		c.set('collection', collection);
		if (may(c, 'delete', row) || (await rule(c, 'delete', { doc: toDoc(row, 'draft') }))) return undefined;
		return { row, collection };
	};
	const signedIn = usersWith(() => true);
	app.use('/api/trash/*', async (c, next) => {
		trash.purge();
		await next();
	});
	core.getTrash = on('/api/trash', async (c) => {
		const p = c.get('principal');
		const entries = [];
		for (const row of trash.all()) {
			const found = await trashed(c, row);
			if (!found) continue;
			entries.push({
				collection: row.collection,
				id: row.id,
				title: (await canRead(p, found.collection))
					? titleOf(found.collection, await hideFields(p, found.collection, toDoc(row, 'draft')))
					: row.id,
				deletedAt: row.deleted_at,
				deletedBy: row.deleted_by,
				expiresAt: new Date(Date.parse(row.deleted_at) + trash.days * 86_400_000).toISOString(),
			});
		}
		return c.json(entries);
	});
	core.postTrashCollectionIdRestore = on('/api/trash/:collection/:id/restore', async (c) => {
		const { collection: slug, id } = c.req.param();
		const found = await trashed(c, trash.find(slug, id));
		if (!found) return c.json({ error: 'not_found' }, 404);
		// it creates the entry again, so the create rules apply as well
		const denied = may(c, 'create') ?? (await rule(c, 'create', { data: fieldsOf(toDoc(found.row, 'draft')) }));
		if (denied) return denied;
		try {
			atomically(() => trash.restore(slug, id));
		} catch (e) {
			const issues = clashOf(found.collection, e);
			if (!issues) throw e;
			return c.json({ error: 'invalid', issues }, 400);
		}
		const row = getRow.get(slug, id) as unknown as Row;
		realtime.emit({
			collection: slug,
			id,
			site: row.site,
			operation: 'create',
			row,
			published: false,
			wasPublished: false,
		});
		note(c, {
			action: 'entry.restore_from_trash',
			collection: slug,
			entryId: id,
			details: siteField(row),
			always: true,
		});
		return c.json({ ok: true });
	});
	// for good: only an admin
	core.deleteTrashCollectionId = on('/api/trash/:collection/:id', async (c) => {
		const { collection: slug, id } = c.req.param();
		const found = await trashed(c, trash.find(slug, id));
		if (!found) return c.json({ error: 'not_found' }, 404);
		atomically(() => trash.drop(slug, id));
		note(c, { action: 'trash.delete', collection: slug, entryId: id, details: siteField(found.row), always: true });
		return c.json({ ok: true });
	});
	core.deleteTrash = on('/api/trash', async (c) => {
		let total = 0;
		for (const row of trash.all()) {
			if (!(await trashed(c, row))) continue;
			atomically(() => trash.drop(row.collection, row.id));
			total++;
		}
		note(c, { action: 'trash.empty', details: { total }, always: true });
		return c.json({ total });
	});

	// saved views belong to people, so keys have none
	const viewer = async (c: Context<Env>, slug: string) => {
		const p = c.get('principal');
		const collection = bySlug.get(slug);
		return p.type === 'user' && collection && userMay(p.user, slug, 'read') && (await readRule(p, collection))
			? p.user
			: undefined;
	};
	core.getViews = on('/api/views', async (c) => {
		const slug = c.req.query('collection') ?? '';
		const user = await viewer(c, slug);
		return user ? c.json(views.list(slug, user.id)) : c.json({ error: 'not_found' }, 404);
	});
	core.postViews = on('/api/views', async (c) => {
		const body = await c.req.json().catch(() => null);
		const input = isObject(body) ? body : {};
		const slug = String(input.collection ?? '');
		const user = await viewer(c, slug);
		if (!user) return c.json({ error: 'not_found' }, 404);
		const shared = input.shared === true;
		if (shared && !roles.of(user.role).admin) return deny(c.get('principal'));
		const result = views.add(input, slug, shared ? null : user.id);
		return 'issues' in result ? c.json({ error: 'invalid', issues: result.issues }, 400) : c.json(result.view, 201);
	});
	core.deleteViewsId = on('/api/views/:id', (c) => {
		const p = c.get('principal');
		const view = views.find(c.req.param('id'));
		// someone else's own view isn't there; a shared one takes an admin
		if (p.type !== 'user' || !view || (view.user_id !== null && view.user_id !== p.user.id))
			return c.json({ error: 'not_found' }, 404);
		if (view.user_id === null && !roles.of(p.user.role).admin) return deny(p);
		views.remove(view.id);
		return c.json({ ok: true });
	});

	core.allMcp = on('/api/mcp', async (c) => {
		// a page of another site must not reach it through someone's browser
		const origin = c.req.header('origin');
		if (origin && origin !== new URL(c.req.url).origin && !config.cors?.origins.includes(origin))
			return c.json({ error: 'forbidden' }, 403);
		const p = c.get('principal');
		if (p.type !== 'key') return c.json({ error: 'unauthorized' }, 401);
		if (c.req.method !== 'POST') return c.json({ error: 'method_not_allowed' }, 405, { Allow: 'POST' });
		const readable: Collection[] = [];
		for (const collection of await readableCollections(p)) {
			if (keyCanWrite(p, collection) || (await canRead(p, collection))) readable.push(collection);
		}
		const writable = config.collections.filter(
			(collection) => keyCanWrite(p, collection) && readable.includes(collection),
		);
		const api = async (method: string, path: string, body?: unknown) => {
			const url = new URL(path, c.req.url);
			// the site the MCP endpoint was reached for
			const site = c.req.query('site');
			if (site) url.searchParams.set('site', site);
			const headers = new Headers({ 'content-type': 'application/json' });
			const forward = config.trustProxy
				? ['authorization', 'user-agent', 'host', 'x-forwarded-host', 'x-forwarded-for']
				: ['authorization', 'user-agent', 'host'];
			for (const name of forward) {
				const value = c.req.header(name);
				if (value) headers.set(name, value);
			}
			return app.fetch(
				new Request(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
				c.env,
			);
		};
		let message: unknown;
		try {
			message = await c.req.json();
		} catch {
			return c.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400);
		}
		const reply = await handleMcp(config, message, c.req.raw.headers, { readable, writable, api });
		return reply.body ? c.json(reply.body, reply.status) : c.body(null, 202);
	});

	const api = new Hono<Env>();

	const withCollection = createMiddleware<Env>(async (c, next) => {
		const collection = bySlug.get(c.req.param('collection') ?? '');
		if (!collection) return c.json({ error: 'not_found' }, 404);
		const principal = c.get('principal');
		// drafts are unfinished work, so reading them takes the same rights as writing (or a scoped preview token)
		const view: View = c.req.query('draft') === '1' ? 'draft' : 'published';
		const readsPublished = c.req.method === 'GET' && view === 'published';
		const previewCandidate =
			principal.type === 'preview' && c.req.method === 'GET' && principal.collection === collection.slug;
		const base =
			principal.type === 'system' ||
			(principal.type === 'user'
				? userMay(principal.user, collection.slug, 'read') || (readsPublished && collection.access?.read === 'public')
				: principal.type === 'preview'
					? c.req.method === 'GET' && (previewCandidate || (readsPublished && (await canRead(principal, collection))))
					: readsPublished
						? await canRead(principal, collection)
						: keyCanWrite(principal, collection));
		// a read rule applies to everything in the collection, except a preview token reaching its own entry
		if (!base || (!previewCandidate && !(await readRule(principal, collection)))) return deny(principal);
		// a role limited to some sites works only in them, in the collections that are per site
		if (perSite(collection) && principal.type === 'user' && !roles.mayUseSite(principal.user.role, principal.site)) {
			return deny(principal);
		}
		const issues: Issues = {};
		let depth = 0;
		let select: Set<string> | null = null;
		if (c.req.method === 'GET') {
			const asked = c.req.query('depth');
			if (asked !== undefined && !/^[0-3]$/.test(asked)) issues.depth = ['Must be 0, 1, 2 or 3'];
			else depth = Number(asked ?? 0);
			const names =
				c.req
					.query('select')
					?.split(',')
					.map((name) => name.trim())
					.filter(Boolean) ?? [];
			const unknown = names.filter(
				(name) =>
					!systemKeys.includes(name) &&
					!(name === 'path' && collection.tree) &&
					!collection.fields.some((f) => f.name === name),
			);
			if (unknown.length) issues.select = unknown.map((name) => `Unknown field "${name}"`);
			if (names.length) select = new Set(names);
		}
		if (loc) {
			const wanted = c.req.query('locale');
			const fallback = c.req.query('fallback');
			// the languages of the site
			const allowed = siteLocales(principal.site);
			if (wanted !== undefined && wanted !== 'all' && !allowed.includes(wanted)) {
				issues.locale = [`Must be one of: ${[...allowed, 'all'].join(', ')}`];
			}
			if (fallback !== undefined && fallback !== 'none' && !allowed.includes(fallback)) {
				issues.fallback = [`Must be one of: ${[...allowed, 'none'].join(', ')}`];
			}
			c.set('locale', {
				code: wanted ?? loc.defaultLocale,
				fallback: fallback === 'none' ? null : (fallback ?? loc.defaultLocale),
			});
		} else c.set('locale', null);
		if (Object.keys(issues).length) return c.json({ error: 'invalid', issues }, 400);
		c.set('depth', depth);
		c.set('select', select);
		c.set('cacheTags', new Set([collectionTag(collection.slug)]));
		c.set('collection', collection);
		c.set('view', view);
		await next();
	});
	api.use('/:collection', withCollection);
	api.use('/:collection/*', withCollection);

	// an entry of another site doesn't exist for this one, in any route that names it
	// The part of the path after the collection's name, which is the id in a route that names an entry. Read
	// from the path and not as the parameter `id`, since it also runs in front of routes such as
	// /:collection/publish, and in front of every route of the controller, under each one's own parameter names.
	const afterCollection = (c: C): string | undefined => {
		const at = routePath(c).split('/').indexOf(':collection');
		const part = at < 0 ? undefined : c.req.path.split('/')[at + 1];
		if (!part) return undefined;
		try {
			return decodeURIComponent(part);
		} catch {
			return part;
		}
	};
	const inThisSite = createMiddleware<Env>(async (c, next) => {
		const collection = c.get('collection');
		const p = c.get('principal');
		const id = afterCollection(c);
		if (
			!collection.single &&
			p.type === 'preview' &&
			!isPreviewFor(p, collection, id) &&
			(c.get('view') === 'draft' || !(await canRead(p, collection)))
		) {
			return deny(p);
		}
		const row = perSite(collection) ? (getRow.get(collection.slug, id ?? '') as Row | undefined) : undefined;
		if (row && row.site !== p.site) return c.json({ error: 'not_found' }, 404);
		await next();
	});
	api.use('/:collection/:id', inThisSite);
	api.use('/:collection/:id/*', inThisSite);
	/** The two above as one, for the controller of these routes: the second only where the path goes on. */
	const entryGate = createMiddleware<Env>(async (c, next) => {
		let found = false;
		const refused = await withCollection(c, async () => {
			found = true;
		});
		if (!found) return refused ?? c.res;
		if (afterCollection(c) === undefined) return next();
		return inThisSite(c, next);
	});
	/** The handlers of the routes of a collection, which entries.ts has as a controller. */
	const entries = {} as EntryHandlers;

	entries.getEntries = on('/:collection', async (c) => {
		const collection = c.get('collection');
		const p = c.get('principal');
		if (collection.single) return readOne(c, singleIdOf(collection, p.site));
		const view = c.get('view');
		if (p.type === 'preview' && (view === 'draft' || !(await canRead(p, collection)))) return deny(p);
		const column = view === 'draft' ? 'data' : 'published';
		const limit = Math.min(Math.max(Number(c.req.query('limit')) || 20, 1), maxLimit);
		// the seeded bug: no upper bound, so a huge page makes an OFFSET SQLite refuses
		const page = seededBug('huge-page-error')
			? Math.max(Number(c.req.query('page')) || 1, 1)
			: pageOf(c.req.query('page'));
		const q = c.req.query('q')?.trim();
		const after = c.req.query('after');
		if (after !== undefined && c.req.query('page') !== undefined) {
			return c.json({ error: 'invalid', issues: { after: ['Can\u2019t be used with page'] } }, 400);
		}

		// the entries of this site; shared collections have none that are tied to one
		const where = ['collection = ?', 'site IS ?'];
		const whereParams: SQLInputValue[] = [collection.slug, perSite(collection) ? c.get('principal').site : null];
		const locale = c.get('locale');
		if (view === 'published') where.push('published IS NOT NULL');
		// drafts only: published copies have no stage
		const stage = c.req.query('stage');
		if (stage && view === 'draft' && collection.workflow) {
			where.push('coalesce(stage, ?) = ?');
			whereParams.push(collection.workflow.stages[0].name, stage);
		}
		// `translation=bg:missing`: the entries that stand there in that language; drafts only, like the stage
		const translation = view === 'draft' ? c.req.query('translation') : undefined;
		if (translation) {
			const [code, status, ...rest] = translation.split(':');
			const usable = loc && code !== loc.defaultLocale && siteLocales(p.site).includes(code);
			if (!usable || rest.length || !statuses.includes(status as LocaleStatus) || !countedFields(collection).length) {
				const must = `Must be another locale and one of ${statuses.join(', ')}, such as bg:missing`;
				return c.json({ error: 'invalid', issues: { translation: [must] } }, 400);
			}
			where.push('brace_translation(collection, data, locale_changes, locale_review, ?) = ?');
			whereParams.push(code, status);
		}
		const titleField = collection.fields.find((f) => f.name === collection.useAsTitle);
		if (q && titleField && !titleField.access?.read) {
			const title = fieldExpr(column, titleField, locale);
			where.push(`${title} LIKE ? ESCAPE '\\'`);
			whereParams.push(`%${q.replace(/[\\%_]/g, '\\$&')}%`);
		}
		const search = c.req.query('search')?.trim();
		const match = search ? searchMatch(search, searchColumns(view, locale)) : undefined;
		// only words too short for the index to look up
		if (match === null) where.push('FALSE');
		else if (match) {
			where.push('entries_search MATCH ?');
			whereParams.push(match);
		}
		const from = match ? 'entries JOIN entries_search ON entries_search.rowid = entries.rowid' : 'entries';
		const system = new Map<string, string>([
			['createdAt', 'created_at'],
			['updatedAt', view === 'draft' ? 'updated_at' : 'published_at'],
			['publishedAt', 'published_at'],
		]);
		const parsed = parseWhere(collection, c.req.query());
		if (Object.keys(parsed.issues).length) return c.json({ error: 'invalid', issues: parsed.issues }, 400);
		// the published view filters the published copy, so a draft's changes can't be found out
		const filtered = filterSql(parsed.filters, (name) =>
			name === 'id'
				? 'id'
				: (system.get(name) ??
					// the amount or the currency of a money field: both parts are checked names, which go into the SQL text
					(moneyPart(collection, name)
						? `json_extract(${column}, '${jsonPath(name)}')`
						: fieldExpr(column, collection.fields.find((f) => f.name === name)!, locale))),
		);
		where.push(...filtered.where);
		whereParams.push(...filtered.params);

		// sort=title or sort=-title; only known names reach the SQL text
		const asked = c.req.query('sort');
		const sortParam = asked ?? (collection.orderable ? 'order' : '-updatedAt');
		// a search without a sort puts the best matches first
		const ranked = asked === undefined && !!match;
		const desc = !ranked && sortParam.startsWith('-');
		const sortName = sortParam.startsWith('-') ? sortParam.slice(1) : sortParam;
		// a money field is sorted by its amount, as is `price.amount`; `price.currency` by its currency
		const money = moneyPart(collection, sortName);
		const sortField = money?.field ?? collection.fields.find((f) => f.name === sortName);
		let orderBy: string;
		if (ranked) {
			orderBy = 'entries_search.rank';
		} else if (sortName === 'order' && collection.orderable) {
			orderBy = 'sort_order';
		} else if (system.has(sortName)) {
			orderBy = system.get(sortName)!;
		} else if (sortField) {
			if (sortField.access?.read) {
				return c.json(
					{ error: 'invalid', issues: { sort: ["Can't be sorted on, because the field has read rules"] } },
					400,
				);
			}
			orderBy = money
				? `json_extract(${column}, '${jsonPath(sortName)}')`
				: sortField.type === 'money'
					? `json_extract(${column}, '${jsonPath(`${sortField.name}.amount`)}')`
					: fieldExpr(column, sortField, locale);
		} else {
			return c.json({ error: 'invalid', issues: { sort: [`Unknown field "${sortName}"`] } }, 400);
		}

		const whereSql = where.join(' AND ');
		// the count reads every match, so a client that doesn't need it can leave it out
		const total =
			c.req.query('total') === '0'
				? null
				: (
						db.prepare(`SELECT count(*) AS total FROM ${from} WHERE ${whereSql}`).get(...whereParams) as {
							total: number;
						}
					).total;

		// after a cursor: the entries that sort after the one it names, by the sort and then the id
		let rowsWhere = whereSql;
		const rowsParams = [...whereParams];
		/** The entries without a value come last in a descending sort, and are read once the others run out. */
		let emptyAfter = false;
		if (after !== undefined) {
			if (ranked)
				return c.json(
					{ error: 'invalid', issues: { after: ['Can\u2019t be used with a search that has no sort'] } },
					400,
				);
			let key: [string | number | null, string] | undefined;
			try {
				const decoded = JSON.parse(Buffer.from(after, 'base64url').toString('utf8'));
				if (
					Array.isArray(decoded) &&
					decoded.length === 2 &&
					typeof decoded[1] === 'string' &&
					(decoded[0] === null || ['string', 'number'].includes(typeof decoded[0]))
				) {
					key = decoded as [string | number | null, string];
				}
			} catch {
				// invalid below
			}
			if (!key) return c.json({ error: 'invalid', issues: { after: ['Not a cursor this server made'] } }, 400);
			const [value, id] = key;
			// SQLite puts NULL first when ascending and last when descending, and `=` never matches it
			if (value === null) {
				rowsWhere += desc
					? ` AND ${orderBy} IS NULL AND id < ?`
					: ` AND (${orderBy} IS NOT NULL OR (${orderBy} IS NULL AND id > ?))`;
				rowsParams.push(id);
			} else {
				// the first comparison is where the index starts; with only the second, which has an OR, SQLite reads
				// the list from its front up to the cursor
				const than = desc ? '<' : '>';
				rowsWhere += ` AND ${orderBy} ${than}= ? AND (${orderBy} ${than} ? OR id ${than} ?)`;
				rowsParams.push(value, value, id);
				emptyAfter = desc;
			}
		}
		// one more than asked for tells whether there is a next page, and the sort value goes into its cursor
		const read = (condition: string, params: SQLInputValue[], count: number, offset = 0) =>
			db
				.prepare(
					`SELECT entries.*, ${ranked ? 'NULL' : orderBy} AS cursor_key FROM ${from} WHERE ${condition} ORDER BY ${orderBy} ${desc ? 'DESC, id DESC' : 'ASC, id'} LIMIT ? OFFSET ?`,
				)
				.all(...params, count, offset) as unknown as (Row & { cursor_key: string | number | null })[];
		const rows = read(rowsWhere, rowsParams, limit + 1, after === undefined ? (page - 1) * limit : 0);
		if (emptyAfter && rows.length <= limit)
			rows.push(...read(`${whereSql} AND ${orderBy} IS NULL`, whereParams, limit + 1 - rows.length));
		const more = rows.length > limit ? rows.slice(0, limit) : undefined;
		const shown = more ?? rows;
		const last = shown.at(-1);
		const next =
			more && last && !ranked ? Buffer.from(JSON.stringify([last.cursor_key, last.id])).toString('base64url') : null;

		// hidden fields go first, so what they point to is never looked up
		const listed = await Promise.all(shown.map((row) => hideFields(p, collection, toDoc(row, view))));
		const depth = c.get('depth');
		const fetched = depth > 0 ? await prefetch(collection, listed, p, view, depth, c.get('select')) : undefined;
		// the parents of every entry with a slug to show, a level at a time (a preview token never lists drafts)
		const slugName = collection.tree ? collection.fields.find((f) => f.type === 'slug')!.name : undefined;
		const tree = slugName
			? loadTree(
					db,
					collection,
					listed.filter((doc) => slugName in doc).map((doc) => doc.id),
					view,
				)
			: undefined;
		const docs = await Promise.all(listed.map((doc) => presentVisible(c, doc, fetched, tree)));
		return reading(c, { docs, total, page, limit, next }, true);
	});

	// The handlers below take the entry's id, so a singleton can use them with its slug.
	type C = Context<Env>;

	/**
	 * A read as JSON. A published one has a weak ETag made from the body, since what a reader sees depends on
	 * `depth`, `locale`, `select`, the site and field rules, and a matching `If-None-Match` gets a 304. It
	 * is `public` for a CDN only when the collection asks and the request has no token, and then it carries
	 * the cache tags of everything in its body (`cache.ts`), so a CDN can purge what a change touched.
	 */
	const reading = (c: C, payload: unknown, isList = false) => {
		if (c.get('view') !== 'published') return c.json(payload as never);
		const collection = c.get('collection');
		const body = JSON.stringify(payload);
		const etag = `W/"${createHash('sha1').update(body).digest('base64url')}"`;
		const open = collection.cache && collection.access?.read === 'public' && c.get('principal').type === 'anonymous';
		c.header('etag', etag);
		c.header('vary', 'Authorization', { append: true });
		c.header('cache-control', open ? `public, max-age=${collection.cache!.maxAge}` : 'private, no-cache');
		if (open) {
			// a list is also made by any entry that joins or leaves the collection
			if (isList) c.get('cacheTags').add(listTag(collection.slug));
			for (const [name, value] of Object.entries(tagHeaders(c.get('cacheTags')))) c.header(name, value);
		}
		const asked = (c.req.header('if-none-match') ?? '').split(',').map((tag) => tag.trim().replace(/^W\//, ''));
		if (asked.includes('*') || asked.includes(etag.slice(2))) return c.body(null, 304);
		return c.body(body, 200, { 'content-type': 'application/json' });
	};

	const readOne = async (c: C, id: string) => {
		const p = c.get('principal');
		const collection = c.get('collection');
		const view = c.get('view');
		if (
			p.type === 'preview' &&
			(view === 'draft' ? !isPreviewFor(p, collection, id) : !(await canRead(p, collection, id)))
		) {
			return deny(p);
		}
		const doc = findDoc(collection.slug, id, view);
		if (!doc) return c.json({ error: 'not_found' }, 404);
		if (view === 'draft') tagDraft(c, id);
		return reading(c, await present(c, doc));
	};

	/**
	 * The draft as a write returns it, without the fields the caller can't read. `row`: what the write wrote,
	 * which names the ETag; the entry itself may have been written again since, while an after hook ran.
	 */
	const written = async (c: C, id: string, row: Row | undefined, status?: 201) => {
		const collection = c.get('collection');
		tagDraft(c, id, row);
		const doc = await hideFields(c.get('principal'), collection, findDoc(collection.slug, id, 'draft')!);
		const out = flatten(collection, doc, c.get('locale'));
		// the path of the draft just written, whatever view the request named
		c.set('view', 'draft');
		addPath(c, doc, out);
		return c.json(out, status ?? 200);
	};

	/** A refused change as the answer; a stale one carries the tag that is current. */
	const refusal = (c: C, refused: Refusal) => {
		if (refused.status === 412 && typeof refused.body.revision === 'number')
			c.header('etag', `"${refused.body.revision}"`);
		return c.json(refused.body, refused.status);
	};

	/** Who made a change, for the history: a user's email or an API key's name. */
	const authorOf = (p: Principal) =>
		p.type === 'user'
			? p.user.email
			: p.type === 'key'
				? `API key: ${p.key.name}`
				: p.type === 'system'
					? p.name
					: null;

	/** The user who creates an entry owns it; an API key's entries have no owner. */
	const userIdOf = (p: Principal) => (p.type === 'user' ? p.user.id : null);

	const whoOf = (c: C): Who => ({
		principal: c.get('principal'),
		author: authorOf(c.get('principal')),
		ifMatch: c.req.header('if-match'),
	});

	/** The ETag of a draft, its revision, for If-Match on the next write. */
	const tagDraft = (c: C, id: string, row = rowOf(c, id)) => {
		if (row) c.header('etag', `"${row.revision}"`);
	};

	/**
	 * For a user, a 403 unless their role allows the action, on this entry if given. Keys were
	 * checked by withCollection, which lets only write keys past for anything but reading.
	 */
	const may = (c: C, action: Action, row?: Row) => {
		const p = c.get('principal');
		if (p.type !== 'user' || userMay(p.user, c.get('collection').slug, action, row)) return undefined;
		return deny(p);
	};

	const rowOf = (c: C, id: string) => getRow.get(c.get('collection').slug, id) as Row | undefined;

	/**
	 * A 401 or 403 unless the collection's rule for the action passes. Runs after the role or key
	 * check, which `may` and withCollection do; without a rule, it passes.
	 */
	const rule = async (
		c: C,
		action: Exclude<Action, 'read'>,
		extra: { doc?: AccessDoc; data?: Record<string, unknown> },
	) => {
		const fn = c.get('collection').access?.[action] as ((args: object) => boolean | Promise<boolean>) | undefined;
		if (!fn || c.get('principal').type === 'system' || (await fn({ ...argsOf(c.get('principal')), ...extra })))
			return undefined;
		return deny(c.get('principal'));
	};

	/** The fields of a draft, without what the API adds. */
	const fieldsOf = (doc: Doc) => {
		const { id, createdAt, updatedAt, status, publishedAt, createdBy, stage, ...data } = doc;
		return data;
	};

	/** A 409 when the entry's workflow stage doesn't allow publishing it yet. */
	const stageBlocks = (c: C, row: Pick<Row, 'collection' | 'stage'>) => {
		const needed = notReady(row);
		return needed === null ? undefined : c.json({ error: 'stage', stage: needed }, 409);
	};

	const create = async (c: C, id: string) => {
		const collection = c.get('collection');
		const publishing = c.req.query('publish') === '1';
		const denied =
			may(c, 'create') ??
			(publishing ? (may(c, 'publish') ?? stageBlocks(c, { collection: collection.slug, stage: null })) : undefined);
		if (denied) return denied;
		const input = await c.req.json();
		await dropLocked(c.get('principal'), collection, input, null);
		toMaps(collection, input, null, c.get('locale'));
		let slugs: string[] = [];
		if (isObject(input)) {
			slugs = fillSlugs(collection, input, null, c.get('principal').site);
			fillRowIds(collection.fields, input);
		}
		const unknown = await resolveEmbeds(collection, input, null);
		if (Object.keys(unknown).length) return c.json({ error: 'invalid', issues: unknown }, 400);
		const result = validate(collection, input, { locales: loc });
		if (!result.ok) return c.json({ error: 'invalid', issues: result.issues }, 400);
		const issues = {
			...checkRelations(collection, result.data, c.get('principal').site),
			...(await validateCustom(collection, result.data)),
		};
		if (Object.keys(issues).length) return c.json({ error: 'invalid', issues }, 400);
		const refused =
			(await rule(c, 'create', { data: result.data })) ??
			(publishing ? await rule(c, 'publish', { doc: { id, ...result.data } }) : undefined);
		if (refused) return refused;

		const outcome = await change(
			[
				{
					collection,
					id,
					operation: 'create',
					data: result.data,
					publish: publishing,
					site: perSite(collection) ? c.get('principal').site : null,
					recheck: { site: c.get('principal').site, slugs, relations: result.data },
				},
			],
			whoOf(c),
		);
		if (!outcome.ok && !outcome.saved) return refusal(c, outcome);
		// always: it is logged even when an after hook failed but the change was kept
		note(c, {
			action: 'entry.create',
			collection: collection.slug,
			entryId: id,
			details: publishing ? { published: true } : null,
			always: true,
		});
		return outcome.ok ? written(c, id, outcome.rows[0], 201) : c.json(outcome.body, outcome.status);
	};

	/** `given`: values the server made itself, in place of the request's body. */
	const update = async (c: C, existing: Doc, given?: { input: Record<string, unknown>; machine: Machine }) => {
		const collection = c.get('collection');
		const row = rowOf(c, existing.id);
		const autosave = c.req.query('autosave') === '1';
		const denied =
			may(c, 'update', row) ??
			(c.req.query('publish') === '1' && !autosave ? (may(c, 'publish', row) ?? stageBlocks(c, row!)) : undefined);
		if (denied) return denied;
		const input = given ? given.input : await c.req.json();
		await dropLocked(c.get('principal'), collection, input, existing);
		toMaps(collection, input, existing, given ? { code: 'all', fallback: null } : c.get('locale'));
		// an empty slug means "make one", which only the merged document can do
		if (isObject(input)) {
			for (const field of collection.fields)
				if (field.type === 'slug' && input[field.name] === '') input[field.name] = null;
			fillRowIds(collection.fields, input);
		}
		const unknown = await resolveEmbeds(collection, input, existing);
		if (Object.keys(unknown).length) return c.json({ error: 'invalid', issues: unknown }, 400);
		const result = validate(collection, input, { partial: true, locales: loc });
		if (!result.ok) return c.json({ error: 'invalid', issues: result.issues }, 400);
		const issues = checkRelations(collection, result.data, c.get('principal').site);
		if (Object.keys(issues).length) return c.json({ error: 'invalid', issues }, 400);

		const id = existing.id;
		const merged = { ...fieldsOf(existing), ...result.data };
		const slugs = fillSlugs(collection, merged, id, c.get('principal').site);
		// the merged document must still have every required field
		const full = validate(collection, merged, { locales: loc });
		if (!full.ok) return c.json({ error: 'invalid', issues: full.issues }, 400);
		const custom = await validateCustom(collection, full.data);
		if (Object.keys(custom).length) return c.json({ error: 'invalid', issues: custom }, 400);
		const publishing = c.req.query('publish') === '1' && !autosave;
		const refused =
			(await rule(c, 'update', { doc: existing, data: full.data })) ??
			(publishing ? await rule(c, 'publish', { doc: { ...existing, ...full.data } }) : undefined);
		if (refused) return refused;

		// an autosave never publishes; only the relations sent are looked up again, as above
		const recheck = { site: c.get('principal').site, slugs, relations: result.data };
		const outcome = await change(
			[
				{
					collection,
					id,
					operation: 'update',
					data: full.data,
					publish: publishing,
					autosave,
					machine: given?.machine,
					base: row!.revision,
					recheck,
				},
			],
			whoOf(c),
		);
		if (!outcome.ok && !outcome.saved) return refusal(c, outcome);
		// the names of the fields that changed, hooks' changes included; their values are in the history
		const stored = rowOf(c, id);
		const fields = changedFields(collection, existing, stored ? JSON.parse(stored.data) : full.data);
		note(c, {
			action: autosave ? 'entry.autosave' : 'entry.update',
			collection: collection.slug,
			entryId: id,
			details: publishing ? { fields, published: true } : { fields },
			always: true,
		});
		return outcome.ok ? written(c, id, outcome.rows[0]) : c.json(outcome.body, outcome.status);
	};

	// History reads drafts, so for a key it takes the rights to write, as ?draft=1 does; for a
	// user, the role's right to read
	const writersOnly = (c: C) => {
		const principal = c.get('principal');
		if (principal.type === 'system') return undefined;
		if (principal.type === 'user') return may(c, 'read');
		return keyCanWrite(principal, c.get('collection')) ? undefined : deny(principal);
	};

	/**
	 * The entries that point to this one, for those who may read drafts. The caller is given the ones
	 * it may read; `total` counts the rest too, as they also stop a delete.
	 */
	const usedIn = async (c: C, id: string) => {
		const denied = writersOnly(c);
		if (denied) return denied;
		const p = c.get('principal');
		if (!rowOf(c, id)) return c.json({ error: 'not_found' }, 404);
		const all = references.to(c.get('collection').slug, id);
		const docs = [];
		for (const reference of all) {
			if (docs.length === maxLimit) break;
			const source = bySlug.get(reference.collection)!;
			// the site comes from the request, and a shared collection doesn't check it: a role limited to some sites
			// may not list what is in the others
			if (
				perSite(source) &&
				(reference.row.site !== p.site || (p.type === 'user' && !roles.mayUseSite(p.user.role, p.site)))
			)
				continue;
			const readable =
				p.type === 'system' ||
				(p.type === 'user' && userMay(p.user, source.slug, 'read', reference.row)) ||
				keyCanWrite(p, source);
			if (!readable || !(await readRule(p, source))) continue;
			const doc = toDoc(reference.row, 'draft');
			const rights = await fieldRights(p, source, doc as unknown as AccessDoc);
			const fields = reference.fields.filter((path) => rights[path.split('.')[0]]?.read !== false);
			if (!fields.length) continue;
			const title = titleOf(source, await hideFields(p, source, doc));
			docs.push({ collection: source.slug, id: reference.row.id, title, status: statusOf(reference.row), fields });
		}
		return c.json({ docs, total: all.length });
	};

	/**
	 * The entries that hold a file, drafts, published copies and the trash included, as `usedIn` lists them for an
	 * entry: the caller is given the ones it may read, and `total` counts the rest too, as they also stop a delete.
	 */
	const filesUsedIn = async (c: C, id: string) => {
		const p = c.get('principal');
		const all = references.uploads(id);
		const docs = [];
		for (const reference of all) {
			if (docs.length === maxLimit) break;
			const source = bySlug.get(reference.collection)!;
			if (perSite(source) && reference.row.site !== p.site) continue;
			const readable =
				p.type === 'system' ||
				(p.type === 'user' && userMay(p.user, source.slug, 'read', reference.row)) ||
				keyCanWrite(p, source);
			if (!readable || !(await readRule(p, source))) continue;
			const doc = toDoc(reference.row, 'draft');
			const rights = await fieldRights(p, source, doc as unknown as AccessDoc);
			const fields = reference.fields.filter((path) => rights[path.split('.')[0]]?.read !== false);
			if (!fields.length) continue;
			const title = titleOf(source, await hideFields(p, source, doc));
			docs.push({
				collection: source.slug,
				id: reference.row.id,
				title,
				status: reference.trashed ? 'trashed' : statusOf(reference.row),
				fields,
			});
		}
		return { docs, total: all.length };
	};

	/**
	 * Server-sent events for the changes to a collection, or to one entry. Rights are those of the
	 * request that opened the stream, so it is closed after an hour, in case they were taken away.
	 * Nothing is replayed: a client that reconnects reads again.
	 */
	const events = async (c: C, id: string | null) => {
		const collection = c.get('collection');
		const p = c.get('principal');
		const view = c.get('view');
		if (
			p.type === 'preview' &&
			(view === 'draft' ? !id || !isPreviewFor(p, collection, id) : !(await canRead(p, collection, id ?? undefined)))
		) {
			return deny(p);
		}
		const locale = c.get('locale');
		/** What the caller is told: drafts hear every change, others only of the published copy. */
		const nameOf = (e: ChangeEvent) => {
			if (view === 'draft') return e.operation;
			if (e.operation === 'delete') return e.wasPublished ? 'delete' : null;
			if (!e.published) return null;
			return e.row!.published !== null ? 'publish' : 'unpublish';
		};
		return streamSSE(c, async (stream) => {
			let sent = 0;
			// one write at a time, so events arrive in the order of the changes
			let queue = Promise.resolve();
			const stop = realtime.listen((e) => {
				if (e.collection !== collection.slug || (id !== null && e.id !== id)) return;
				if (perSite(collection) && e.site !== p.site) return;
				const event = nameOf(e);
				if (!event) return;
				// read now: the row may be changed again before this one is written
				const doc = e.row && !(view === 'published' && e.row.published === null) ? toDoc(e.row, view) : null;
				queue = queue
					.then(async () => {
						const shown = doc && flatten(collection, await hideFields(p, collection, doc), locale);
						await stream.writeSSE({
							event,
							id: String(++sent),
							data: JSON.stringify({ collection: e.collection, id: e.id, doc: shown }),
						});
					})
					.catch((error) => console.error('brace-cms: a change could not be sent:', error));
			});
			await new Promise<void>((done) => {
				const ping = setInterval(() => void stream.write(': ping\n\n'), 30_000);
				const end = setTimeout(() => stream.abort(), 3_600_000);
				stream.onAbort(() => {
					clearInterval(ping);
					clearTimeout(end);
					stop();
					done();
				});
			});
		});
	};

	const listVersions = (c: C, id: string) => {
		const denied = writersOnly(c);
		if (denied) return denied;
		if (!getRow.get(c.get('collection').slug, id)) return c.json({ error: 'not_found' }, 404);
		return c.json(versions.list(c.get('collection').slug, id));
	};

	const readVersion = async (c: C, id: string) => {
		const denied = writersOnly(c);
		if (denied) return denied;
		const version = versions.get(c.get('collection').slug, id, Number(c.req.param('version')));
		if (!version) return c.json({ error: 'not_found' }, 404);
		const collection = c.get('collection');
		return c.json({
			...version,
			data: flatten(collection, await hideFields(c.get('principal'), collection, version.data), c.get('locale')),
		});
	};

	/** The localized fields of an entry that the caller may read. */
	const readableLocalized = (collection: Collection, rights: FieldRights) =>
		collection.fields.filter((f) => f.localized && rights[f.name]?.read !== false).map((f) => f.name);

	/**
	 * How complete each other locale of an entry is, per localized field: `missing` when the default
	 * locale has a value and it doesn't, `outdated` when the default locale changed after it did,
	 * `review` when a machine translated it and no person has changed or approved it since.
	 */
	const translations = async (c: C, id: string) => {
		const denied = writersOnly(c);
		if (denied) return denied;
		const collection = c.get('collection');
		const row = rowOf(c, id);
		if (!row) return c.json({ error: 'not_found' }, 404);
		const rights = await fieldRights(c.get('principal'), collection, toDoc(row, 'draft'));
		const fields = readableLocalized(collection, rights);
		if (!loc || !fields.length) return c.json({});
		return c.json(localeStates(row, fields, loc.defaultLocale, siteLocales(c.get('principal').site)));
	};

	/** How many entries of the collection are `missing`, `outdated`, `review` or `ok` in each other locale. */
	const translationCounts = (c: C) => {
		const denied = writersOnly(c);
		if (denied) return denied;
		const collection = c.get('collection');
		const fields = countedFields(collection);
		if (!loc || !fields.length) return c.json({});
		const { site } = c.get('principal');
		const codes = siteLocales(site).filter((code) => code !== loc.defaultLocale);
		const out = Object.fromEntries(codes.map((code) => [code, { missing: 0, outdated: 0, review: 0, ok: 0 }]));
		const rows = db
			.prepare('SELECT data, locale_changes, locale_review FROM entries WHERE collection = ? AND site IS ?')
			.iterate(collection.slug, perSite(collection) ? site : null) as Iterable<Row>;
		for (const row of rows) {
			const states = localeStates(row, fields, loc.defaultLocale, codes);
			for (const code of codes) out[code][states[code].status]++;
		}
		return c.json(out);
	};

	/** The names in a request's `fields`, or an issue unless each is a localized field of the collection. */
	const localizedNames = (collection: Collection, given: unknown, issues: Issues): string[] | undefined => {
		if (given === undefined) return undefined;
		const known = new Set(collection.fields.filter((f) => f.localized).map((f) => f.name));
		if (Array.isArray(given) && given.length && given.every((name) => known.has(name))) return given;
		issues.fields = ['Must be localized fields of the collection'];
		return undefined;
	};

	/**
	 * Fills the localized fields that are empty in `to` with a translation of their text in `from`,
	 * and saves them as an update by the caller. With `outdated` also the ones that are out of date, and
	 * with `fields` exactly those, which replaces the values they have.
	 */
	const translateEntry = async (c: C, id: string) => {
		const collection = c.get('collection');
		const p = c.get('principal');
		const row = rowOf(c, id);
		if (!config.translation || !loc || !row) return c.json({ error: 'not_found' }, 404);
		// asked before the provider is, so nobody uses up the quota on an entry they can't change
		const doc = toDoc(row, 'draft');
		const denied = may(c, 'update', row) ?? (await rule(c, 'update', { doc, data: fieldsOf(doc) }));
		if (denied) return denied;
		const codes = siteLocales(p.site);
		const body: unknown = await c.req.json();
		const { from, to, fields: named, outdated } = (isObject(body) ? body : {}) as Record<string, unknown>;
		const issues: Issues = {};
		if (typeof from !== 'string' || !codes.includes(from)) issues.from = ['Must be one of the site’s locales'];
		if (typeof to !== 'string' || !codes.includes(to) || to === from)
			issues.to = ['Must be another of the site’s locales'];
		if (outdated !== undefined && typeof outdated !== 'boolean') issues.outdated = ['Must be true or false'];
		const only = localizedNames(collection, named, issues);
		if (Object.keys(issues).length) return c.json({ error: 'invalid', issues }, 400);
		const target = to as string;

		const rights = await fieldRights(p, collection, doc);
		const data = JSON.parse(row.data) as Record<string, unknown>;
		const states = localeStates(row, readableLocalized(collection, rights), loc.defaultLocale, codes)[target]?.fields;
		const input: Record<string, Record<string, unknown>> = {};
		const segments: Segment[] = [];
		const fieldOf = new Map<Segment, string>();
		for (const field of collection.fields) {
			if (!field.localized || rights[field.name]?.update === false || rights[field.name]?.read === false) continue;
			if (only && !only.includes(field.name)) continue;
			const source = inLocale(data, field.name, from as string);
			if (isEmpty(source)) continue;
			const replace = only !== undefined || (outdated === true && states?.[field.name] === 'outdated');
			if (!replace && !isEmpty(inLocale(data, field.name, target))) continue;
			const holder = { [target]: structuredClone(source) };
			const found = segmentsOf(field, holder, target);
			if (!found.length) continue;
			input[field.name] = holder;
			segments.push(...found);
			for (const segment of found)
				for (const piece of [segment, ...(segment.parts ?? [])]) fieldOf.set(piece, field.name);
		}
		if (!segments.length) return c.json({ translated: [] });
		let warnings: { source: string; expected: string }[];
		try {
			const result = await translate(config.translation, segments, from as string, target, translateFetch);
			warnings = result.warnings.map(({ source, expected }) => ({ source, expected }));
			// a value is a copy of the source: with an unusable answer somewhere in it, it would be saved as a translation
			for (const segment of result.failed) delete input[fieldOf.get(segment)!];
			if (!Object.keys(input).length)
				throw result.tooLong.length
					? new TranslationFailed('refused', 'The text is too long to translate')
					: new TranslationFailed('bad_answer', 'The translator gave no usable translation');
		} catch (e) {
			if (!(e instanceof TranslationFailed)) throw e;
			// the message is for a person; what is underneath is for the operator
			if (e.cause) console.error('brace-cms: a translation failed:', e.cause);
			return c.json({ error: 'translation_failed', message: e.message }, 502);
		}
		// read again: a person may have written a value while the provider was working, and theirs stays
		const existing = findDoc(collection.slug, id, 'draft');
		if (!existing) return c.json({ error: 'not_found' }, 404);
		const asItWas = (name: string) =>
			JSON.stringify(inLocale(existing, name, target) ?? null) === JSON.stringify(inLocale(data, name, target) ?? null);
		const fields = Object.keys(input).filter(asItWas);
		if (!fields.length) return c.json({ translated: [] });
		const values = Object.fromEntries(fields.map((name) => [name, input[name]]));
		const saved = await update(c, existing, { input: values, machine: { locale: target, fields } });
		return saved.ok ? c.json({ translated: fields, ...(warnings.length ? { warnings } : {}) }) : saved;
	};

	/**
	 * A person says that the values of a locale are right as they are: a machine translation is no longer to
	 * review, and one that was out of date is up to date. The text isn't changed, so it is no new version.
	 */
	const approveTranslations = async (c: C, id: string) => {
		const collection = c.get('collection');
		const p = c.get('principal');
		const row = rowOf(c, id);
		if (!loc || !row || !collection.fields.some((f) => f.localized)) return c.json({ error: 'not_found' }, 404);
		const doc = toDoc(row, 'draft');
		const denied = may(c, 'update', row) ?? (await rule(c, 'update', { doc, data: fieldsOf(doc) }));
		if (denied) return denied;
		const body: unknown = await c.req.json().catch(() => null);
		const { locale, fields: named } = (isObject(body) ? body : {}) as Record<string, unknown>;
		const issues: Issues = {};
		const codes = siteLocales(p.site);
		if (typeof locale !== 'string' || !codes.includes(locale) || locale === loc.defaultLocale)
			issues.locale = ['Must be one of the site’s locales, and not the default one'];
		const only = localizedNames(collection, named, issues);
		if (Object.keys(issues).length) return c.json({ error: 'invalid', issues }, 400);
		const code = locale as string;
		const rights = await fieldRights(p, collection, doc);
		const readable = readableLocalized(collection, rights);
		const ifMatch = c.req.header('if-match');

		let refused: { status: 404 | 409 | 412; body: Record<string, unknown> } | undefined;
		let approved: string[] = [];
		atomically(() => {
			const now = rowOf(c, id);
			if (!now) refused = { status: 404, body: { error: 'not_found' } };
			else if (ifMatch && !matches(ifMatch, now))
				refused = { status: 412, body: { error: 'stale', updatedAt: now.updated_at, revision: now.revision } };
			// written since the rules above were asked: they, and the person, were about another text
			else if (now.revision !== row.revision) refused = { status: 409, body: { error: 'conflict' } };
			if (refused || !now) return;
			const states = localeStates(now, readable, loc.defaultLocale, [code])[code].fields;
			approved = readable.filter(
				(name) =>
					rights[name]?.update !== false &&
					(!only || only.includes(name)) &&
					(states[name] === 'review' || states[name] === 'outdated'),
			);
			if (!approved.length) return;
			const changes: Record<string, Record<string, string>> = now.locale_changes ? JSON.parse(now.locale_changes) : {};
			const time = new Date().toISOString();
			for (const name of approved) if (states[name] === 'outdated') changes[name] = { ...changes[name], [code]: time };
			const review = approve(now.locale_review ? JSON.parse(now.locale_review) : {}, code, approved);
			setLocaleRecord.run(
				JSON.stringify(changes),
				Object.keys(review).length ? JSON.stringify(review) : null,
				collection.slug,
				id,
			);
		});
		if (refused) return c.json(refused.body, refused.status);
		if (approved.length)
			note(c, {
				action: 'entry.approve_translation',
				collection: collection.slug,
				entryId: id,
				details: { fields: approved.map((name) => `${name}.${code}`) },
				always: true,
			});
		return c.json({ approved });
	};

	/** A link to the entry's page on the site, with a token that lets the site read drafts of that entry for an hour. */
	const previewLink = async (c: C, id: string) => {
		const denied = writersOnly(c);
		if (denied) return denied;
		const collection = c.get('collection');
		if (typeof collection.preview !== 'function') return c.json({ error: 'no_preview' }, 404);
		const row = rowOf(c, id);
		if (!row) return c.json({ error: 'not_found' }, 404);
		const doc = toDoc(row, 'draft');
		const p = c.get('principal');
		const forbidden =
			may(c, 'read', row) ??
			may(c, 'update', row) ??
			(!(await readRule(p, collection)) ? deny(p) : undefined) ??
			(await rule(c, 'update', { doc, data: fieldsOf(doc) }));
		if (forbidden) return forbidden;
		// the page of the locale being edited
		const locale = c.get('locale');
		const page = collection.preview(
			locale ? flatten(collection, doc, locale.code === 'all' ? { ...locale, code: loc!.defaultLocale } : locale) : doc,
			{ site: p.site },
		);
		let url: URL;
		try {
			url = new URL(String(page));
			if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error();
		} catch {
			return c.json(
				{ error: 'bad_preview_url', message: `The preview function returned "${page}", not an http(s) URL` },
				500,
			);
		}
		const { token, expiresAt } = preview.issue({ collection: collection.slug, id, site: p.site });
		note(c, { action: 'entry.preview_link', collection: collection.slug, entryId: id });
		url.searchParams.set('preview', token);
		return c.json({ url: url.href, token, expiresAt });
	};

	const scheduleInput = v.object({
		action: v.picklist(['publish', 'unpublish'], 'Must be publish or unpublish'),
		at: v.pipe(
			v.string('Required'),
			v.isoTimestamp('Must be an ISO 8601 date and time'),
			v.check((at) => Date.parse(at) > Date.now(), 'Must be in the future'),
		),
	});

	const listSchedules = (c: C, id: string) => {
		const denied = writersOnly(c);
		if (denied) return denied;
		if (!getRow.get(c.get('collection').slug, id)) return c.json({ error: 'not_found' }, 404);
		return c.json(scheduler.forEntry(c.get('collection').slug, id));
	};

	const addSchedule = async (c: C, id: string) => {
		const denied = writersOnly(c) ?? may(c, 'publish');
		if (denied) return denied;
		const row = rowOf(c, id);
		if (!row) return c.json({ error: 'not_found' }, 404);
		const refused = await rule(c, 'publish', { doc: toDoc(row, 'draft') });
		if (refused) return refused;
		const parsed = v.safeParse(scheduleInput, await c.req.json());
		if (!parsed.success) return c.json({ error: 'invalid', issues: v.flatten(parsed.issues).nested }, 400);
		const { action, at } = parsed.output;
		// checked again when the time comes
		const blocked = action === 'publish' ? stageBlocks(c, row) : undefined;
		if (blocked) return blocked;
		note(c, { action: 'schedule.add', collection: c.get('collection').slug, entryId: id, details: { action, at } });
		return c.json(scheduler.add(c.get('collection').slug, id, action, new Date(at), authorOf(c.get('principal'))), 201);
	};

	const removeSchedule = async (c: C, id: string) => {
		const denied = writersOnly(c) ?? may(c, 'publish');
		if (denied) return denied;
		const row = rowOf(c, id);
		const refused = row ? await rule(c, 'publish', { doc: toDoc(row, 'draft') }) : undefined;
		if (refused) return refused;
		const removed = scheduler.remove(c.get('collection').slug, id, Number(c.req.param('schedule')));
		note(c, { action: 'schedule.remove', collection: c.get('collection').slug, entryId: id });
		return removed ? c.body(null, 204) : c.json({ error: 'not_found' }, 404);
	};

	/** Makes an old version the draft again, if it still fits the content model. */
	const restore = async (c: C, id: string) => {
		const denied = writersOnly(c);
		if (denied) return denied;
		const collection = c.get('collection');
		const version = versions.get(collection.slug, id, Number(c.req.param('version')));
		const row = rowOf(c, id);
		if (!version || !row) return c.json({ error: 'not_found' }, 404);
		const forbidden = may(c, 'update', row);
		if (forbidden) return forbidden;
		// fields the caller can't change keep their current values
		const current = toDoc(row, 'draft');
		const rights = await fieldRights(c.get('principal'), collection, current);
		const restored = { ...version.data };
		for (const name of Object.keys(rights)) {
			if (rights[name].update) continue;
			if (name in current) restored[name] = current[name];
			else delete restored[name];
		}
		const full = validate(collection, restored, { locales: loc });
		if (!full.ok) return c.json({ error: 'invalid', issues: full.issues }, 400);
		const issues = {
			...checkRelations(collection, full.data, c.get('principal').site),
			...(await validateCustom(collection, full.data)),
		};
		if (Object.keys(issues).length) return c.json({ error: 'invalid', issues }, 400);
		const refused = await rule(c, 'update', { doc: current, data: full.data });
		if (refused) return refused;
		const recheck = { site: c.get('principal').site, slugs: [], relations: full.data };
		const outcome = await change(
			[{ collection, id, operation: 'restore', data: full.data, base: row.revision, recheck }],
			whoOf(c),
		);
		if (!outcome.ok && !outcome.saved) return refusal(c, outcome);
		note(c, {
			action: 'entry.restore',
			collection: collection.slug,
			entryId: id,
			details: { version: version.id },
			always: true,
		});
		return outcome.ok ? written(c, id, outcome.rows[0]) : c.json(outcome.body, outcome.status);
	};

	const setLive = async (c: C, id: string, live: boolean) => {
		const collection = c.get('collection');
		const row = rowOf(c, id);
		if (!row) return c.json({ error: 'not_found' }, 404);
		const denied =
			may(c, 'publish', row) ??
			(live ? stageBlocks(c, row) : undefined) ??
			(await rule(c, 'publish', { doc: toDoc(row, 'draft') }));
		if (denied) return denied;
		const outcome = await change(
			[{ collection, id, operation: live ? 'publish' : 'unpublish', data: JSON.parse(row.data), base: row.revision }],
			whoOf(c),
		);
		if (!outcome.ok && !outcome.saved) return refusal(c, outcome);
		note(c, {
			action: live ? 'entry.publish' : 'entry.unpublish',
			collection: collection.slug,
			entryId: id,
			always: true,
		});
		return outcome.ok ? written(c, id, outcome.rows[0]) : c.json(outcome.body, outcome.status);
	};

	// a singleton is used through its collection's path; its item paths don't exist
	const notSingle = createMiddleware<Env>(async (c, next) => {
		if (c.get('collection').single) return c.json({ error: 'not_found' }, 404);
		await next();
	});

	entries.patchEntries = on('/:collection', (c) => {
		const collection = c.get('collection');
		if (!collection.single) return c.json({ error: 'not_found' }, 404);
		const id = singleIdOf(collection, c.get('principal').site);
		const existing = findDoc(collection.slug, id, 'draft');
		return existing ? update(c, existing) : create(c, id);
	});
	entries.postEntriesPublish = on('/:collection/publish', (c) =>
		c.get('collection').single
			? setLive(c, singleIdOf(c.get('collection'), c.get('principal').site), true)
			: c.json({ error: 'not_found' }, 404),
	);
	entries.postEntriesUnpublish = on('/:collection/unpublish', (c) =>
		c.get('collection').single
			? setLive(c, singleIdOf(c.get('collection'), c.get('principal').site), false)
			: c.json({ error: 'not_found' }, 404),
	);

	/** Moves an entry to another stage of its collection's workflow. */
	const moveStage = async (c: C, id: string) => {
		const collection = c.get('collection');
		const workflow = collection.workflow;
		if (!workflow) return c.json({ error: 'no_workflow' }, 404);
		const row = rowOf(c, id);
		if (!row) return c.json({ error: 'not_found' }, 404);
		const body: any = await c.req.json();
		const target = workflow.stages.find((stage) => stage.name === body?.stage);
		if (!target) {
			const names = workflow.stages.map((stage) => stage.name).join(', ');
			return c.json({ error: 'invalid', issues: { stage: [`Must be one of: ${names}`] } }, 400);
		}
		// moving an entry is a change to it, and the stage may name who can move entries into it
		const doc = toDoc(row, 'draft');
		const denied =
			may(c, 'update', row) ??
			(await rule(c, 'update', { doc, data: fieldsOf(doc) })) ??
			(mayEnter(c.get('principal'), target) ? undefined : deny(c.get('principal')));
		if (denied) return denied;
		const from = stageOf(row);
		const outcome = await change(
			[{ collection, id, operation: 'stage', data: JSON.parse(row.data), stage: target.name, base: row.revision }],
			whoOf(c),
		);
		if (!outcome.ok && !outcome.saved) return refusal(c, outcome);
		note(c, {
			action: 'entry.stage',
			collection: collection.slug,
			entryId: id,
			details: { from, to: target.name },
			always: true,
		});
		return outcome.ok ? written(c, id, outcome.rows[0]) : c.json(outcome.body, outcome.status);
	};

	/**
	 * Sets the place of an entry in an orderable collection: `{ after: id }`, `{ after: null }` for
	 * the start, or `{ before: id }`. The order isn't part of the draft, so it applies at once.
	 */
	const moveEntry = async (c: C, id: string) => {
		const collection = c.get('collection');
		if (!collection.orderable) return c.json({ error: 'not_orderable' }, 404);
		const row = rowOf(c, id);
		// an entry of another site isn't there
		if (!row || (perSite(collection) && row.site !== c.get('principal').site))
			return c.json({ error: 'not_found' }, 404);
		const doc = toDoc(row, 'draft');
		const denied = may(c, 'update', row) ?? (await rule(c, 'update', { doc, data: fieldsOf(doc) }));
		if (denied) return denied;
		const body = await c.req.json();
		const key = isObject(body) && 'before' in body ? 'before' : 'after';
		const target = isObject(body) ? body[key] : undefined;
		const other = typeof target === 'string' && target !== id ? rowOf(c, target) : undefined;
		if (!(key === 'after' && target === null) && (!other || other.site !== row.site)) {
			return c.json(
				{ error: 'invalid', issues: { [key]: ['Must be the id of another entry of this collection'] } },
				400,
			);
		}
		atomically(() =>
			move(db, row, key === 'before' ? { before: target as string } : { after: target as string | null }),
		);
		// the order of the published lists, when the entry is in them
		if (row.published !== null) purgeLater(() => [listTag(collection.slug)]);
		note(c, {
			action: 'entry.move',
			collection: collection.slug,
			entryId: id,
			details: { [key]: target, ...siteField(row) },
			always: true,
		});
		return written(c, id, rowOf(c, id));
	};

	/**
	 * What the caller may do with an entry, or with a new one when `id` is null: the role or key and
	 * the rules together, for the admin to show only what will work.
	 */
	const accessOf = async (c: C, id: string | null) => {
		const collection = c.get('collection');
		const p = c.get('principal');
		if (p.type === 'preview') return deny(p);
		const row = id === null ? undefined : rowOf(c, id);
		if (id !== null && !row) return c.json({ error: 'not_found' }, 404);
		const doc = row ? toDoc(row, 'draft') : null;
		// a key writes only with write access, which withCollection checks for requests that write
		const writer = p.type === 'user' || p.type === 'system' || keyCanWrite(p, collection);
		const can = async (action: Exclude<Action, 'read'>, extra: { doc?: AccessDoc; data?: Record<string, unknown> }) =>
			writer && !may(c, action, row) && !(await rule(c, action, extra));
		const rights = await fieldRights(p, collection, doc);
		const update = doc ? await can('update', { doc, data: fieldsOf(doc) }) : false;
		return c.json({
			create: doc ? false : await can('create', { data: {} }),
			update,
			delete: doc && !collection.single ? await can('delete', { doc }) : false,
			// whether this entry can be machine translated; without one, whether entries of the collection may be
			translate:
				(doc ? update : writer && !may(c, 'update')) &&
				!!config.translation &&
				collection.fields.some((f) => f.localized),
			publish: doc ? await can('publish', { doc }) : false,
			fields: Object.fromEntries(
				collection.fields.map((f) => [f.name, rights[f.name] ?? { read: true, update: true }]),
			),
			// the stages the caller may move the entry to
			stages:
				row && update && collection.workflow
					? collection.workflow.stages.filter((s) => s.name !== stageOf(row) && mayEnter(p, s)).map((s) => s.name)
					: [],
		});
	};

	/**
	 * Who may use the AI help: users whose role is in `ai.roles`, unless an admin turned it off for them. Not API keys,
	 * visitors or automations. Without `ai` the routes aren't there.
	 */
	const aiGate = (c: C) => {
		const p = c.get('principal');
		if (!askAi || !config.ai) return { refused: c.json({ error: 'not_found' }, 404) };
		if (p.type !== 'user' || p.automation || !aiRoles.has(p.user.role)) return { refused: deny(p) };
		const own = userAiOf(p.user.id);
		if (own.off) return { refused: c.json({ error: 'ai_off' }, 403) };
		return {
			user: p.user,
			ask: askAi,
			model: config.ai.model,
			limits: effectiveLimits(own, aiDefaults(), config.ai.limits),
		};
	};

	/**
	 * The rights of a save of the entry `id` (a new one when null, or a singleton that has none yet) with `data`, and
	 * the caller's rights on its fields. Asked before the model is, so nobody spends the quota on what they can't change.
	 */
	const mayChange = async (c: C, id: string | null, data: Record<string, unknown>) => {
		const collection = c.get('collection');
		const row = id === null ? undefined : rowOf(c, id);
		if (id !== null && !row && !collection.single) return { refused: c.json({ error: 'not_found' }, 404) };
		const doc = row ? toDoc(row, 'draft') : null;
		const denied = doc
			? (may(c, 'update', row) ?? (await rule(c, 'update', { doc, data })))
			: (may(c, 'create') ?? (await rule(c, 'create', { data })));
		if (denied) return { refused: denied };
		return { row, rights: await fieldRights(c.get('principal'), collection, doc as AccessDoc | null) };
	};

	/**
	 * Asks the model, counted against the user's limits (429 with Retry-After when over), and notes the call for the
	 * audit log: the feature, the model and the tokens, never what was sent or answered. A failed call is a 502, or 504.
	 */
	const askModel = async (
		c: C,
		gate: Extract<ReturnType<typeof aiGate>, { user: unknown }>,
		about: { action: string; collection: string; entryId: string | null },
		feature: string,
		question: AiAsk,
	): Promise<AiAnswer | Response> => {
		const over = aiLimiter.take(gate.user.id, gate.limits);
		if (over) {
			c.header('retry-after', String(over.retryAfter));
			return c.json({ error: 'ai_limit', limit: over.limit, retryAfter: over.retryAfter }, 429);
		}
		let answer: AiAnswer;
		try {
			answer = await gate.ask(question);
		} catch (e) {
			if (!(e instanceof AiFailed)) throw e;
			note(c, { ...about, details: { feature, model: gate.model, error: e.code }, always: true });
			return c.json({ error: e.code, message: e.message }, e.code === 'ai_timeout' ? 504 : 502);
		}
		note(c, { ...about, details: { feature, model: gate.model, tokens: answer.usage } });
		return answer;
	};

	const tooMuchToSend = `Too long to send: at most ${maxContentChars} characters of text and ${maxContentJson} of data. Shorten it, or mark long fields ai: false`;
	/** A language code, for a site without `localization`. */
	const localeCode = /^[a-z]{2,3}(-[a-z0-9]{2,8}){0,3}$/i;
	/**
	 * The language an answer is written in: `given` (from the body), else `?locale=`, else the default locale. With
	 * `localization`, only the site's locales; without, any language code.
	 */
	const aiLocale = (c: C, given: unknown): { code: string | null } | { invalid: string } => {
		const asked = given ?? c.req.query('locale');
		if (asked === undefined || asked === 'all') return { code: loc?.defaultLocale ?? null };
		const allowed = loc ? siteLocales(c.get('principal').site) : null;
		if (typeof asked === 'string' && (allowed ? allowed.includes(asked) : localeCode.test(asked)))
			return { code: asked };
		return {
			invalid: allowed ? `Must be one of: ${allowed.join(', ')}` : 'Must be a language code, such as en or pt-BR',
		};
	};

	/**
	 * A search result title and description for the `seoFields()` group, from the values the editor posted. Nothing
	 * stored is sent: the stored entry only decides the access rules, as on a save. Fields the caller can't read and
	 * fields marked `ai: false` stay out; the answer is a suggestion, saved only when the editor saves.
	 */
	const suggestSeo = async (c: C, id: string | null) => {
		const gate = aiGate(c);
		if ('refused' in gate) return gate.refused;
		const collection = c.get('collection');
		const body: unknown = await c.req.json();
		if (!isObject(body)) return c.json({ error: 'invalid', issues: { body: ['Must be the values of the form'] } }, 400);
		const allowed = await mayChange(c, id, body);
		if ('refused' in allowed) return allowed.refused;
		const { row, rights } = allowed;
		const readable = collection.fields.filter((f) => rights[f.name]?.read !== false);
		const seo = readable.find(
			(f): f is GroupField =>
				f.type === 'group' && f.seo === true && f.ai !== false && rights[f.name]?.update !== false,
		);
		const parts = seo ? seoParts(seo) : [];
		if (!seo || !parts.length) return c.json({ error: 'no_seo_fields' }, 404);
		const locale = c.get('locale');
		const code = locale && locale.code !== 'all' ? locale.code : (loc?.defaultLocale ?? null);
		// only a save with ?locale=all holds a map of locales for a localized field
		const content = contentForAi(
			readable.filter((f) => f !== seo),
			body,
			code,
			locale?.code === 'all',
		);
		if (!Object.keys(content).length)
			return c.json({ error: 'invalid', issues: { body: ['There is no text to write from'] } }, 400);
		if (!contentFits(content)) return c.json({ error: 'invalid', issues: { body: [tooMuchToSend] } }, 400);
		const about = { action: 'ai.seo', collection: collection.slug, entryId: row ? row.id : null };
		const answer = await askModel(c, gate, about, 'seo', seoAsk(content, parts, code));
		if (answer instanceof Response) return answer;
		const { values, dropped } = seoAnswer(answer.value, seo, parts);
		return c.json({ field: seo.name, values, dropped });
	};

	/**
	 * A first draft of a new entry (or a singleton) from what the editor asks for: values for the empty fields of the
	 * posted form that the caller may read and change, of the types `draftFields` takes. The fields asked for come from
	 * the config and the form, never from the request text. Nothing is stored: the editor saves through the usual path.
	 */
	const draftEntry = async (c: C, id: string | null) => {
		const gate = aiGate(c);
		if ('refused' in gate) return gate.refused;
		const collection = c.get('collection');
		const body: unknown = await c.req.json();
		if (!isObject(body))
			return c.json({ error: 'invalid', issues: { body: ['Must be an object with a prompt'] } }, 400);
		const issues: Issues = {};
		// a prompt that isn't text is no prompt
		const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
		if (!prompt) issues.prompt = ['Required: what the entry should be'];
		else if (prompt.length > maxDraftPrompt) issues.prompt = [`At most ${maxDraftPrompt} characters`];
		const values = Object.hasOwn(body, 'values') ? body.values : {};
		if (!isObject(values)) issues.values = ['Must be the values of the form'];
		const language = aiLocale(c, Object.hasOwn(body, 'locale') ? body.locale : undefined);
		if ('invalid' in language) issues.locale = [language.invalid];
		if (Object.keys(issues).length || !isObject(values) || 'invalid' in language)
			return c.json({ error: 'invalid', issues }, 400);
		const allowed = await mayChange(c, id, values);
		if ('refused' in allowed) return allowed.refused;
		const { row, rights } = allowed;
		const readable = collection.fields.filter((f) => rights[f.name]?.read !== false);
		// only a save with ?locale=all holds a map of locales for a localized field
		const maps = c.get('locale')?.code === 'all';
		const fields = draftFields(
			readable.filter((f) => rights[f.name]?.update !== false),
			values,
			language.code,
			maps,
		);
		if (!fields.length) return c.json({ error: 'no_ai_fields' }, 404);
		const content = contentForAi(readable, values, language.code, maps);
		if (!contentFits(content)) return c.json({ error: 'invalid', issues: { values: [tooMuchToSend] } }, 400);
		const about = { action: 'ai.draft', collection: collection.slug, entryId: row ? row.id : null };
		const question = draftAsk(collection, fields, prompt, content, language.code);
		const answer = await askModel(c, gate, about, 'draft', question);
		if (answer instanceof Response) return answer;
		return c.json(await draftAnswer(collection, fields, answer.value));
	};

	/**
	 * Alt text for an image of the media library, from a small copy of it. Takes a role with `media` (checked for every
	 * request that writes media) and a file the site may see. Nothing is stored: the admin saves the alt text with
	 * `PATCH /api/media/:id`. The image leaves the server, to the provider; nothing else about the file does.
	 */
	const describeImage = async (c: C, id: string) => {
		const gate = aiGate(c);
		if ('refused' in gate) return gate.refused;
		const text = await c.req.text();
		let body: unknown = {};
		try {
			if (text.trim()) body = JSON.parse(text);
		} catch {
			body = undefined;
		}
		if (!isObject(body)) return c.json({ error: 'invalid', issues: { body: ['Must be an object'] } }, 400);
		const language = aiLocale(c, Object.hasOwn(body, 'locale') ? body.locale : undefined);
		if ('invalid' in language) return c.json({ error: 'invalid', issues: { locale: [language.invalid] } }, 400);
		const image = await media.imageForAi(c, id);
		if ('error' in image) {
			const status = {
				not_found: 404,
				ai_image_unsupported: 422,
				too_large: 413,
				storage_failed: 502,
				private_file: 409,
			} as const;
			return c.json({ error: image.error, message: image.message }, status[image.error]);
		}
		const about = { action: 'ai.alt', collection: 'media', entryId: image.media.id };
		const question = altAsk({ mimeType: image.mimeType, bytes: image.bytes }, language.code);
		const answer = await askModel(c, gate, about, 'alt', question);
		if (answer instanceof Response) return answer;
		const alt = altAnswer(answer.value);
		if (!alt) {
			const details = { feature: 'alt', model: gate.model, tokens: answer.usage, error: 'ai_bad_answer' };
			note(c, { ...about, details, always: true });
			return c.json({ error: 'ai_bad_answer', message: "The model's answer has no alt text" }, 502);
		}
		return c.json({ alt });
	};
	core.postMediaIdAiAlt = on('/api/media/:id/ai/alt', (c) => describeImage(c, c.req.param('id')));

	const single = (handler: (c: C, id: string) => Response | Promise<Response>) => (c: C) =>
		c.get('collection').single
			? handler(c, singleIdOf(c.get('collection'), c.get('principal').site))
			: c.json({ error: 'not_found' }, 404);
	entries.postEntriesTranslate = on('/:collection/translate', single(translateEntry));
	entries.postEntryTranslate = on('/:collection/:id/translate', (c) => translateEntry(c, c.req.param('id')));
	// for a new entry, or a singleton
	entries.postEntriesAiSeo = on('/:collection/ai/seo', (c) =>
		suggestSeo(c, c.get('collection').single ? singleIdOf(c.get('collection'), c.get('principal').site) : null),
	);
	entries.postEntryAiSeo = on('/:collection/:id/ai/seo', (c) => suggestSeo(c, c.req.param('id')));
	// a new entry, or a singleton's empty fields
	entries.postEntriesAiDraft = on('/:collection/ai/draft', (c) =>
		draftEntry(c, c.get('collection').single ? singleIdOf(c.get('collection'), c.get('principal').site) : null),
	);
	entries.postEntriesPreview = on('/:collection/preview', single(previewLink));
	entries.postEntryPreview = on('/:collection/:id/preview', (c) => previewLink(c, c.req.param('id')));
	entries.getEntriesSchedule = on('/:collection/schedule', single(listSchedules));
	entries.postEntriesSchedule = on('/:collection/schedule', single(addSchedule));
	entries.deleteEntriesScheduleSchedule = on('/:collection/schedule/:schedule', single(removeSchedule));
	entries.getEntrySchedule = on('/:collection/:id/schedule', (c) => listSchedules(c, c.req.param('id')));
	entries.postEntrySchedule = on('/:collection/:id/schedule', (c) => addSchedule(c, c.req.param('id')));
	entries.deleteEntryScheduleSchedule = on('/:collection/:id/schedule/:schedule', (c) =>
		removeSchedule(c, c.req.param('id')),
	);
	// a singleton's languages, or the counts of a collection
	entries.getEntriesTranslations = on('/:collection/translations', (c) =>
		c.get('collection').single
			? translations(c, singleIdOf(c.get('collection'), c.get('principal').site))
			: translationCounts(c),
	);
	entries.postEntriesTranslations = on('/:collection/translations', single(approveTranslations));
	entries.postEntryTranslations = on('/:collection/:id/translations', (c) => approveTranslations(c, c.req.param('id')));
	entries.getEntryTranslations = on('/:collection/:id/translations', (c) => translations(c, c.req.param('id')));
	entries.getEntryReferences = on('/:collection/:id/references', (c) => usedIn(c, c.req.param('id')));
	/**
	 * Up to 20 values a tags field already has in drafts, the most used first, to pick from.
	 * Registered before the entry routes.
	 */
	entries.getEntriesTagsField = on('/:collection/tags/:field', async (c) => {
		const denied = writersOnly(c);
		if (denied) return denied;
		const collection = c.get('collection');
		const p = c.get('principal');
		const field = collection.fields.find((f) => f.name === c.req.param('field') && f.type === 'tags');
		if (!field || (await fieldRights(p, collection, null))[field.name]?.read === false)
			return c.json({ error: 'not_found' }, 404);
		const locale = c.get('locale');
		const code =
			field.localized && loc ? (!locale || locale.code === 'all' ? loc.defaultLocale : locale.code) : undefined;
		const own = perSite(collection);
		const rows = db
			.prepare(
				`SELECT tag.value AS tag FROM entries, json_each(entries.data, '${jsonPath(field.name, code)}') AS tag
				 WHERE entries.collection = ?${own ? ' AND entries.site IS ?' : ''} AND instr(lower(tag.value), lower(?)) > 0
				 GROUP BY tag.value ORDER BY count(*) DESC, tag.value LIMIT 20`,
			)
			.all(...(own ? [collection.slug, p.site] : [collection.slug]), c.req.query('q') ?? '') as { tag: string }[];
		return c.json(rows.map((row) => row.tag));
	});

	entries.getEntriesEvents = on('/:collection/events', (c) => {
		const collection = c.get('collection');
		return events(c, collection.single ? singleIdOf(collection, c.get('principal').site) : null);
	});
	entries.getEntryEvents = on('/:collection/:id/events', (c) => events(c, c.req.param('id')));
	entries.getEntriesVersions = on('/:collection/versions', single(listVersions));
	entries.getEntriesVersionsVersion = on('/:collection/versions/:version', single(readVersion));
	entries.postEntriesVersionsVersionRestore = on('/:collection/versions/:version/restore', single(restore));
	entries.getEntryVersions = on('/:collection/:id/versions', (c) => listVersions(c, c.req.param('id')));
	entries.getEntryVersionsVersion = on('/:collection/:id/versions/:version', (c) => readVersion(c, c.req.param('id')));
	entries.postEntryVersionsVersionRestore = on('/:collection/:id/versions/:version/restore', (c) =>
		restore(c, c.req.param('id')),
	);

	/**
	 * One action on up to 100 entries. Each goes through the request that does it to one entry, with
	 * the caller's headers, so access rules, hooks, versions and the audit log apply to each.
	 */
	entries.postEntriesBulk = on('/:collection/bulk', async (c) => {
		const body = await c.req.json().catch(() => null);
		const { ids, action, stage, data, locale, outdated } = (isObject(body) ? body : {}) as Record<string, unknown>;
		const issues: Issues = {};
		// ids go into a URL path
		const usable = (id: unknown) => typeof id === 'string' && /^[\w.:-]{1,200}$/.test(id) && id !== '.' && id !== '..';
		if (!Array.isArray(ids) || !ids.length || ids.length > maxLimit || !ids.every(usable))
			issues.ids = [`Must be 1 to ${maxLimit} ids`];
		const bulkActions = ['publish', 'unpublish', 'trash', 'stage', 'set', 'translate', 'approve'];
		if (!bulkActions.includes(action as string)) issues.action = [`Must be one of: ${bulkActions.join(', ')}`];
		if (action === 'stage' && typeof stage !== 'string') issues.stage = ['Required'];
		const languages = action === 'translate' || action === 'approve';
		const others = siteLocales(c.get('principal').site).filter((code) => code !== loc?.defaultLocale);
		if (languages && !others.includes(locale as string)) issues.locale = [`Must be one of: ${others.join(', ')}`];
		if (action === 'translate' && outdated !== undefined && typeof outdated !== 'boolean')
			issues.outdated = ['Must be true or false'];
		if (action === 'set' && (!isObject(data) || !Object.keys(data).length)) issues.data = ['Must be the fields to set'];
		if (Object.keys(issues).length) return c.json({ error: 'invalid', issues }, 400);

		const url = new URL(c.req.url);
		const headers = new Headers(c.req.raw.headers);
		headers.set('content-type', 'application/json');
		headers.delete('content-length');
		const results: { id: string; ok: boolean; status: number; error?: string; issues?: Issues }[] = [];
		// the entries' changes are purged at the CDN once, at the end
		const batch = { tags: new Set<string>(), open: true };
		try {
			await purgeBatch.run(batch, async () => {
				for (const id of new Set(ids as string[])) {
					const [method, suffix, send] =
						action === 'trash'
							? ['DELETE', '', undefined]
							: action === 'set'
								? ['PATCH', '', data]
								: action === 'stage'
									? ['POST', '/stage', { stage }]
									: action === 'translate'
										? ['POST', '/translate', { from: loc!.defaultLocale, to: locale, outdated }]
										: action === 'approve'
											? ['POST', '/translations', { locale }]
											: ['POST', `/${action}`, undefined];
					const path = new URL(`${url.pathname.replace(/\/bulk$/, '')}/${id}${suffix}${url.search}`, url);
					// other requests get their turn between entries
					await new Promise((resolve) => setImmediate(resolve));
					const res = await app.fetch(
						new Request(path, { method: method as string, headers, body: send ? JSON.stringify(send) : undefined }),
						c.env,
					);
					const failed = res.ok ? null : ((await res.json().catch(() => ({}))) as { error?: string; issues?: Issues });
					results.push({
						id,
						ok: res.ok,
						status: res.status,
						...(failed ? { error: failed.error, issues: failed.issues } : {}),
					});
				}
			});
		} finally {
			batch.open = false;
			if (batch.tags.size) purgeLater(() => batch.tags);
		}
		return c.json({ results });
	});

	entries.postEntryMove = on('/:collection/:id/move', (c) => moveEntry(c, c.req.param('id')));
	entries.postEntriesStage = on('/:collection/stage', single(moveStage));
	entries.postEntryStage = on('/:collection/:id/stage', (c) => moveStage(c, c.req.param('id')));
	entries.getEntriesAccess = on('/:collection/access', (c) => {
		const collection = c.get('collection');
		// a singleton's one entry, or a new entry of a collection
		const id = singleIdOf(collection, c.get('principal').site);
		return accessOf(c, collection.single && rowOf(c, id) ? id : null);
	});
	/** The signed-in user and the entry, for its comments: for users who may read its drafts. */
	const commenting = (c: C) => {
		const p = c.get('principal');
		const row = rowOf(c, c.req.param('id')!);
		if (!row) return { refused: c.json({ error: 'not_found' }, 404) };
		if (p.type !== 'user' || !userMay(p.user, row.collection, 'read', row)) return { refused: deny(p) };
		return { user: p.user, row };
	};
	/** Who a task on the entry can be given to: those who may read it. */
	const peopleFor = (c: C, row: Row) =>
		(db.prepare('SELECT id, email, role FROM users ORDER BY email').all() as User[])
			.filter(
				(u) =>
					userMay(u, row.collection, 'read', row) &&
					(!perSite(c.get('collection')) || roles.mayUseSite(u.role, c.get('principal').site)),
			)
			.map(({ id, email }) => ({ id, email }));
	const invalidAssignee = (c: C) =>
		c.json({ error: 'invalid', issues: { assignee: ['Must be a user who may read the entry'] } }, 400);

	// the lock is for those who may change the entry
	const locking = (c: C) => {
		const found = commenting(c);
		if (found.refused) return found;
		return userMay(found.user, found.row.collection, 'update', found.row)
			? found
			: { refused: deny(c.get('principal')) };
	};
	entries.getEntryLock = on('/:collection/:id/lock', (c) => {
		const found = locking(c);
		if (found.refused) return found.refused;
		return c.json({ lockedBy: locks.holder(found.row.collection, found.row.id) });
	});
	entries.postEntryLock = on('/:collection/:id/lock', (c) => {
		const found = locking(c);
		if (found.refused) return found.refused;
		const { collection, id } = found.row;
		const took = locks.take(collection, id, found.user, c.req.query('takeover') === '1');
		return c.json({ lockedBy: locks.holder(collection, id) }, took ? 200 : 409);
	});
	entries.deleteEntryLock = on('/:collection/:id/lock', (c) => {
		const found = locking(c);
		if (found.refused) return found.refused;
		locks.release(found.row.collection, found.row.id, found.user.id);
		return c.body(null, 204);
	});

	entries.getEntryComments = on('/:collection/:id/comments', (c) => {
		const found = commenting(c);
		if (found.refused) return found.refused;
		return c.json({ comments: comments.list(found.row.collection, found.row.id), people: peopleFor(c, found.row) });
	});
	entries.postEntryComments = on('/:collection/:id/comments', async (c) => {
		const found = commenting(c);
		if (found.refused) return found.refused;
		const parsed = v.safeParse(newComment, await c.req.json());
		if (!parsed.success) return c.json({ error: 'invalid', issues: v.flatten(parsed.issues).nested }, 400);
		const { assignee } = parsed.output;
		if (assignee && !peopleFor(c, found.row).some((u) => u.id === assignee)) return invalidAssignee(c);
		const comment = comments.add(found.row.collection, found.row.id, found.user, parsed.output);
		note(c, {
			action: 'comment.create',
			collection: found.row.collection,
			entryId: found.row.id,
			details: { task: comment.task },
		});
		return c.json(comment, 201);
	});
	entries.patchEntryCommentsComment = on('/:collection/:id/comments/:comment', async (c) => {
		const found = commenting(c);
		if (found.refused) return found.refused;
		const existing = comments.find(found.row.collection, found.row.id, c.req.param('comment'));
		if (!existing) return c.json({ error: 'not_found' }, 404);
		const parsed = v.safeParse(commentChange, await c.req.json());
		if (!parsed.success) return c.json({ error: 'invalid', issues: v.flatten(parsed.issues).nested }, 400);
		const { body, assignee, done } = parsed.output;
		const own = existing.author_id === found.user.id;
		const editor = own || userMay(found.user, found.row.collection, 'update', found.row);
		// the words are their author's; a task is also for whoever has it or may change the entry
		if (
			(body !== undefined && !own) ||
			(assignee !== undefined && !editor) ||
			(done !== undefined && !editor && existing.assignee_id !== found.user.id)
		) {
			return deny(c.get('principal'));
		}
		if (assignee && !peopleFor(c, found.row).some((u) => u.id === assignee)) return invalidAssignee(c);
		const comment = comments.change(existing, parsed.output, found.user.email);
		note(c, {
			action: 'comment.update',
			collection: found.row.collection,
			entryId: found.row.id,
			details: { fields: Object.keys(parsed.output) },
		});
		return c.json(comment);
	});
	entries.deleteEntryCommentsComment = on('/:collection/:id/comments/:comment', (c) => {
		const found = commenting(c);
		if (found.refused) return found.refused;
		const existing = comments.find(found.row.collection, found.row.id, c.req.param('comment'));
		if (!existing) return c.json({ error: 'not_found' }, 404);
		if (existing.author_id !== found.user.id && !roles.of(found.user.role).admin) return deny(c.get('principal'));
		comments.remove(existing.id);
		note(c, { action: 'comment.delete', collection: found.row.collection, entryId: found.row.id });
		return c.body(null, 204);
	});

	entries.getEntryAccess = on('/:collection/:id/access', (c) => accessOf(c, c.req.param('id')));
	entries.getEntry = on('/:collection/:id', (c) => readOne(c, c.req.param('id')));
	entries.postEntries = on('/:collection', (c) => create(c, randomUUID()));
	entries.patchEntry = on('/:collection/:id', (c) => {
		const existing = findDoc(c.get('collection').slug, c.req.param('id'), 'draft');
		return existing ? update(c, existing) : c.json({ error: 'not_found' }, 404);
	});
	entries.postEntryPublish = on('/:collection/:id/publish', (c) => setLive(c, c.req.param('id'), true));
	entries.postEntryUnpublish = on('/:collection/:id/unpublish', (c) => setLive(c, c.req.param('id'), false));
	entries.deleteEntry = on('/:collection/:id', async (c) => {
		const collection = c.get('collection');
		const row = rowOf(c, c.req.param('id'));
		if (!row) return c.json({ error: 'not_found' }, 404);
		const denied = may(c, 'delete', row) ?? (await rule(c, 'delete', { doc: toDoc(row, 'draft') }));
		if (denied) return denied;
		const id = c.req.param('id');
		// a delete leaves the ids that point here dangling, so it takes saying so
		const used = references.to(collection.slug, id).length;
		const forced = c.req.query('force') === '1';
		if (used && !forced) return c.json({ error: 'referenced', total: used }, 409);
		const outcome = await change(
			[{ collection, id, operation: 'delete', data: JSON.parse(row.data), base: row.revision }],
			whoOf(c),
		);
		if (!outcome.ok && !outcome.saved) return refusal(c, outcome);
		note(c, {
			action: 'entry.delete',
			collection: collection.slug,
			entryId: id,
			details: {
				title: titleOf(collection, toDoc(row, 'draft')),
				...(used ? { references: used, forced } : {}),
				...siteField(row),
			},
			always: true,
		});
		return outcome.ok ? c.body(null, 204) : c.json(outcome.body, outcome.status);
	});

	/** The endpoints of the config and its modules: a controller each. */
	const endpointControllers: Class[] = [];
	for (const { endpoint, module } of listEndpoints(config)) {
		const run = on(`/api${endpoint.path}`, async (c) => {
			const p = c.get('principal');
			const allowed =
				endpoint.access === 'public' ||
				(typeof endpoint.access === 'function'
					? await endpoint.access(argsOf(p))
					: p.type === 'user' || p.type === 'key' || p.type === 'system');
			if (!allowed) return deny(p);
			const name = `${module ? `${module}: ` : ''}${endpoint.method} /api${endpoint.path}`;
			const out = await endpoint.handler({
				...argsOf(p),
				request: c.req.raw,
				params: c.req.param() as Record<string, string>,
				ctx: contextFor(name, module, p, p.site, c.req.raw.signal),
			});
			return out instanceof Response ? out : out === undefined ? c.body(null, 204) : c.json(out);
		});
		endpointControllers.push(endpointController(endpoint.method, endpoint.path, run));
	}
	// the rules the controllers name in `allow()`
	provided.push({
		provide: ACCESS,
		useValue: new Map<string, MiddlewareHandler<Env>>([
			['caller', caller],
			['admins', adminsOnly],
			['publishers', publishers],
			['formReaders', formReaders],
			['automationUsers', automationUsers],
			['environmentReaders', environmentReaders],
			['mediaUsers', mediaUsers],
			['cachers', cachers],
			['signedIn', signedIn],
			['notSingle', notSingle],
		]),
	});
	provided.push({ provide: CORE, useValue: core });
	controllers.push(...coreControllers);
	if (flagsOf) controllers.push(FlagsController);
	// in this order: an endpoint is asked after the routes above, and before those of the collections
	controllers.push(lastController, ...endpointControllers);
	provided.push({ provide: ENTRIES, useValue: entries }, { provide: ENTRY_GATE, useValue: entryGate });
	controllers.push(EntriesController);
	// Hino registers the controllers here: behind the middleware above. It also answers an unknown path and a
	// thrown error, in the shape the API has.
	const hino = await bootHino(app, controllers, provided, mappers, mounts);
	// The controller above has the routes of the collections. What is mounted here is only the two checks in
	// front of them, for a path under a collection that has no route: they answer before it is found missing.
	app.route('/api', api);
	// last, as the actions are requests to the routes above
	automations.start();
	// what `close()` stops before the database is closed: the timers that would touch it
	const onClose = [webhooks.stop, scheduler.stop, ...flagStops];
	return Object.assign(app, {
		/** The routers Hino mounted that are not controllers, each open: the sign-in routes. */
		mounts: () => hino.mounts(),
		/** The timers stop at once, so the database may be closed after the call; Hino's own closing can be awaited. */
		close: (): Promise<void> => {
			for (const stop of onClose) stop();
			return hino.close();
		},
	});
}
