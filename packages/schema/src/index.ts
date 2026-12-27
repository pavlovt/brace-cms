import * as v from 'valibot';
import { cleanEmbed } from './embed.ts';
import { coded, issueDetail, type IssueDetail } from './issue-detail.ts';
import { cleanRichText, isRichTextEmpty, type RichTextNode } from './richtext.ts';

import { checkAi, type AiConfig } from './ai.ts';
import { checkAutomation, type Automation, type AutomationTargets } from './automations.ts';
import { checkEnvDeclarations, type EnvVar } from './env.ts';
import { checkFlags, flagsSlug, type Flag } from './flags.ts';
import { currencyCode as currencyShape, formatMoney, isCurrencyCode } from './money.ts';
import { checkShop, type ShopConfig } from './shop.ts';

export * from './ai.ts';
export * from './automations.ts';
export * from './embed.ts';
export * from './env.ts';
export * from './flags.ts';
export * from './issue-detail.ts';
export * from './money.ts';
export * from './richtext.ts';
export * from './shop.ts';

/** What a custom validator returns: `true` or nothing when the value is fine, a message when not. */
export type ValidateResult = string | true | undefined | void;

/**
 * When a field applies, judged on its sibling fields: `{ field, equals }`, `{ field, in }`, or
 * `{ field }` for "has a value". A field whose condition fails is hidden in the admin and isn't
 * required; its value is kept.
 */
export type Condition = { field: string; equals?: unknown; in?: unknown[] };

/** Who is asking, as an access rule sees it. Both are null for a request without a token. */
export type AccessArgs = {
	/** The logged-in user; null for API keys, visitors and anonymous requests. */
	user: { id: string; email: string; role: string } | null;
	/** The signed-in visitor of the site (see `Config.visitors`); null for everyone else. */
	visitor: { id: string; email: string; verified: boolean; profile: Record<string, unknown> } | null;
	/** The API key; null for users and anonymous requests. */
	key: { name: string; access: 'read' | 'write' } | null;
	/** The site the request is for, or null when the config has no `sites`. */
	site: string | null;
};

/** An entry as access rules see it: its draft, with `id`, `status`, `createdBy` and the dates. */
export type AccessDoc = Record<string, unknown> & { id: string };

/** An access rule: true allows, false refuses. It can only narrow what the role or key allows. */
export type AccessRule<A = object> = (args: AccessArgs & A) => boolean | Promise<boolean>;

/**
 * Rules for a collection. `read` is `'public'` (anyone reads published entries) or a rule, which
 * also decides for anonymous requests. Rules don't apply to preview tokens.
 */
export interface CollectionAccess {
	read?: 'public' | AccessRule;
	/** `data` is the entry to be made; it is empty when the admin asks ahead, for its New button. */
	create?: AccessRule<{ data: Record<string, unknown> }>;
	/** `data` is the draft as it would be after the change. */
	update?: AccessRule<{ doc: AccessDoc; data: Record<string, unknown> }>;
	delete?: AccessRule<{ doc: AccessDoc }>;
	/** Publishing, unpublishing and scheduling either. */
	publish?: AccessRule<{ doc: AccessDoc }>;
}

/**
 * Rules for a top-level field. A field that can't be read is left out of every response for that
 * caller and can't be changed either; values sent for a field that can't be changed are ignored.
 * `doc` is the entry as it is being returned (a draft, a published copy or an old version) or
 * changed, and null while it is being created. Field rules apply to preview tokens too.
 */
export interface FieldAccess {
	read?: AccessRule<{ doc: AccessDoc | null }>;
	update?: AccessRule<{ doc: AccessDoc | null }>;
}

interface BaseField {
	/** Key in the stored document. */
	name: string;
	/**
	 * The name this field had before, on a top-level field. The server won't start while values are
	 * stored under it; `brace-cms rename` moves them, and then this can be removed.
	 */
	renamedFrom?: string;
	label?: string;
	required?: boolean;
	condition?: Condition;
	/** No two entries of the collection may have the same value. Enforced by SQLite. */
	unique?: boolean;
	/** An index on the value, so filtering (`where`) and sorting on this field don't read the whole collection. */
	index?: boolean;
	/**
	 * Runs on the server after the built-in checks pass, with the whole document. Not sent to
	 * the admin, which shows the message the server returns.
	 */
	validate?: (value: unknown, doc: Record<string, unknown>) => ValidateResult | Promise<ValidateResult>;
	/** Who may read and change the field. Top-level fields only. */
	access?: FieldAccess;
	/**
	 * `false` keeps the field's value from the AI model (see `Config.ai`): it is never sent, at any depth, and a
	 * draft never fills it. Default: true.
	 */
	ai?: boolean;
	/**
	 * One value per locale of `config.localization`, stored as `{ en: ..., bg: ... }`. Top-level
	 * fields only; a localized group, array or blocks field has a whole value per locale. `required`
	 * then means the default locale has a value.
	 */
	localized?: boolean;
}

export interface TextField extends BaseField {
	type: 'text';
	maxLength?: number;
}

export interface TextareaField extends BaseField {
	type: 'textarea';
}

export interface NumberField extends BaseField {
	type: 'number';
	min?: number;
	max?: number;
}

export interface BooleanField extends BaseField {
	type: 'boolean';
}

/**
 * An amount of money, stored as `{ amount, currency }`: `amount` a whole number of the currency's smallest unit
 * (cents: 1250 is 12.50 EUR, 1500 JPY is ¥1,500), `currency` its ISO 4217 code in capitals. Never a decimal.
 * Filter and sort on `price.amount` and `price.currency`. Top-level fields only can be filtered; not localized, not
 * in a form, not unique or indexed, and not searched.
 */
export interface MoneyField extends BaseField {
	type: 'money';
	/** Only this currency, such as `'EUR'`: the stored currency must be it, and the admin asks for the amount only. */
	currency?: string;
	/** The smallest and the largest amount, in the currency's smallest unit. */
	min?: number;
	max?: number;
}

/** A calendar date stored as `YYYY-MM-DD`. */
export interface DateField extends BaseField {
	type: 'date';
}

export interface SelectField extends BaseField {
	type: 'select';
	options: { value: string; label?: string }[];
}

/** A reference to entries of another collection, stored as entry ids. */
export interface RelationField extends BaseField {
	type: 'relation';
	to: string;
	many?: boolean;
	/** The `parent` field that `tree: true` adds. */
	treeParent?: boolean;
}

/**
 * A URL-safe name such as `hello-world`, filled in from another field when left empty.
 * Unique unless `unique: false`.
 */
export interface SlugField extends BaseField {
	type: 'slug';
	/** The field it is made from. Defaults to the collection's `useAsTitle`. */
	from?: string;
}

export interface EmailField extends BaseField {
	type: 'email';
}

/** An absolute `http:` or `https:` URL. */
export interface UrlField extends BaseField {
	type: 'url';
}

/** Any JSON value. */
export interface JsonField extends BaseField {
	type: 'json';
}

/** A colour as `#rrggbb`. */
export interface ColorField extends BaseField {
	type: 'color';
}

/** A moment in time, stored as an ISO 8601 string in UTC. The admin shows it in local time. */
export interface DatetimeField extends BaseField {
	type: 'datetime';
}

/**
 * Files from the media library, stored as media ids. `mimeTypes` limits what may be picked:
 * `['image/*']`, or exact types such as `application/pdf`. Images must have alt text. A field without `private`
 * takes private files too; they are then filled in for signed-in callers only.
 */
export interface UploadField extends BaseField {
	type: 'upload';
	many?: boolean;
	mimeTypes?: string[];
	/**
	 * Takes private files only, and a file uploaded from the field is made private: for what is sold or for
	 * members. A private file is served through signed links alone, which `depth` gives to signed-in callers.
	 */
	private?: boolean;
}

/**
 * Free-form labels: a list of short strings, trimmed, without repeats. For tags that need pages of
 * their own, use a `relation` to a tags collection.
 */
export interface TagsField extends BaseField {
	type: 'tags';
	maxTags?: number;
	/** The longest tag. Default: 100 characters. */
	maxLength?: number;
}

/**
 * A pasted YouTube, Vimeo, Bluesky or Mastodon link. Send the link; the API asks the provider and
 * stores an `Embed`: the link, provider, title, thumbnail and embed code.
 */
export interface EmbedField extends BaseField {
	type: 'embed';
}

/**
 * Formatted text stored as a document tree (see `renderRichText`): paragraphs, headings 2 to 4,
 * lists, quotes, code, rules, and bold, italic, underline, strikethrough, code and links.
 */
export interface RichTextField extends BaseField {
	type: 'richText';
}

/** Fields kept together as one object, such as `seo: { title, description }`. */
export interface GroupField extends BaseField {
	type: 'group';
	fields: Field[];
	/** The group of `seoFields()`: the admin adds length hints and a search result preview. */
	seo?: boolean;
}

/**
 * A list of rows with the same fields, such as links or FAQ items. Each row also has an `id`,
 * filled in when missing, so a row can be told apart when the list is reordered.
 */
export interface ArrayField extends BaseField {
	type: 'array';
	fields: Field[];
	minRows?: number;
	maxRows?: number;
}

/** One kind of block in a blocks field, such as a hero, a quote or a gallery. */
export interface BlockType {
	/** Stored in each block as `blockType`. Lowercase letters, digits and `-`. */
	slug: string;
	label?: string;
	fields: Field[];
}

/**
 * A page builder: an ordered list of blocks of the given types, each stored as
 * `{ id, blockType, ...its fields }`.
 */
export interface BlocksField extends BaseField {
	type: 'blocks';
	blocks: BlockType[];
	minRows?: number;
	maxRows?: number;
}

export type Field =
	| TagsField
	| EmbedField
	| BlocksField
	| RichTextField
	| UploadField
	| GroupField
	| ArrayField
	| TextField
	| TextareaField
	| NumberField
	| BooleanField
	| MoneyField
	| DateField
	| SelectField
	| RelationField
	| SlugField
	| EmailField
	| UrlField
	| JsonField
	| ColorField
	| DatetimeField;

export type FieldType = Field['type'];

/** The operators of `?where[field][op]=value`. */
export const operators = ['eq', 'ne', 'in', 'nin', 'lt', 'lte', 'gt', 'gte', 'contains', 'exists'] as const;
export type Operator = (typeof operators)[number];

/** How a field's value is compared. `id` is one reference, `ids` several, `other` can't be compared. */
export type FilterKind = 'text' | 'select' | 'number' | 'date' | 'datetime' | 'boolean' | 'id' | 'ids' | 'other';

const equality: Operator[] = ['eq', 'ne', 'in', 'nin', 'exists'];
const ordered: Operator[] = ['eq', 'ne', 'in', 'nin', 'lt', 'lte', 'gt', 'gte', 'exists'];
export const kindOps: Record<FilterKind, Operator[]> = {
	text: ['eq', 'ne', 'in', 'nin', 'contains', 'exists'],
	select: equality,
	number: ordered,
	date: ordered,
	datetime: ordered,
	boolean: ['eq', 'ne', 'exists'],
	id: equality,
	ids: ['contains', 'in', 'nin', 'exists'],
	other: ['exists'],
};

export function kindOf(field: Field): FilterKind {
	switch (field.type) {
		case 'text':
		case 'textarea':
		case 'slug':
		case 'email':
		case 'url':
		case 'color':
			return 'text';
		case 'select':
		case 'number':
		case 'date':
		case 'datetime':
		case 'boolean':
			return field.type;
		case 'tags':
			return 'ids';
		case 'relation':
		case 'upload':
			return field.many ? 'ids' : 'id';
		default:
			return 'other';
	}
}

/** One step an entry goes through before it can be published. */
export interface WorkflowStage {
	/** Stored on the entry. Lowercase letters, digits and `-`. */
	name: string;
	label?: string;
	/**
	 * The roles that may move an entry into this stage; admins always may. Without it, anyone who
	 * may update the entry may, API keys included.
	 */
	roles?: string[];
}

/**
 * Stages an entry moves through, such as draft, in review and approved. New entries start at the
 * first; an entry can be published only at `publishAt`, and goes back to the first stage when it is.
 */
export interface Workflow {
	stages: WorkflowStage[];
	/** The stage an entry must be at to be published. Default: the last one. */
	publishAt?: string;
}

/** The stage an entry must be at to be published. */
export const publishStage = (workflow: Workflow) =>
	workflow.publishAt ?? workflow.stages[workflow.stages.length - 1].name;

/** A stage's label, or its name. */
export const stageLabel = (stage: WorkflowStage) => stage.label ?? stage.name;

/** What changes an entry, as hooks see it; deleting has hooks of its own. */
export type HookOperation = 'create' | 'update' | 'restore' | 'publish' | 'unpublish' | 'stage';

type ContentOptions = { draft?: boolean; site?: string };

/**
 * What hooks and endpoints reach the CMS through. Roles and access rules don't apply to these calls,
 * and they run hooks like any other change. Localized fields are maps of locales.
 */
export interface HookContext {
	content: {
		/** The entry, or null when there is none. A singleton ignores the id. */
		get(collection: string, id: string, options?: ContentOptions): Promise<AccessDoc | null>;
		list(
			collection: string,
			options?: ContentOptions & {
				where?: Record<string, Record<string, unknown>>;
				sort?: string;
				limit?: number;
				page?: number;
			},
		): Promise<{ docs: AccessDoc[]; total: number; page: number; limit: number }>;
		create(
			collection: string,
			data: Record<string, unknown>,
			options?: { publish?: boolean; site?: string },
		): Promise<AccessDoc>;
		update(
			collection: string,
			id: string,
			data: Record<string, unknown>,
			options?: { publish?: boolean; site?: string },
		): Promise<AccessDoc>;
		publish(collection: string, id: string, options?: { site?: string }): Promise<AccessDoc>;
		unpublish(collection: string, id: string, options?: { site?: string }): Promise<AccessDoc>;
		/** An entry that others point to is only deleted with `force`. */
		delete(collection: string, id: string, options?: { site?: string; force?: boolean }): Promise<void>;
	};
	media: {
		get(id: string): Promise<Record<string, unknown> | null>;
		list(options?: {
			limit?: number;
			page?: number;
		}): Promise<{ docs: Record<string, unknown>[]; total: number; page: number; limit: number }>;
	};
	/** `fetch`, stopped when the hook is. */
	fetch: typeof fetch;
}

export interface HookArgs extends AccessArgs {
	collection: string;
	id: string;
	ctx: HookContext;
	/** Aborted when the hook's time is up. */
	signal: AbortSignal;
}
export interface BeforeChangeArgs extends HookArgs {
	operation: HookOperation;
	/** The draft as it is about to be saved; change it in place or return another. */
	data: Record<string, unknown>;
	/** The draft as it is now; null for a new entry. */
	doc: AccessDoc | null;
	/** Whether the change also makes the entry live. */
	publish: boolean;
	autosave: boolean;
	/** The stage a `stage` operation moves to. */
	stage: string | null;
	/** Stops the change; the caller is told why. */
	cancel: (reason: string) => never;
}
export interface AfterChangeArgs extends HookArgs {
	operation: HookOperation;
	doc: AccessDoc;
	previousDoc: AccessDoc | null;
	publish: boolean;
	autosave: boolean;
}
export interface AfterDeleteArgs extends HookArgs {
	/** The entry as it was. */
	doc: AccessDoc;
}

type HookFunction<A, R> = (args: A) => R | Promise<R>;
/** A hook: a function, or one with its order, time limit and what an error does. */
export type Hook<A, R = unknown> =
	| HookFunction<A, R>
	| {
			name?: string;
			/** Lower runs first. Default 100. */
			priority?: number;
			/** In milliseconds. Default 5000. */
			timeout?: number;
			/** `abort` (the default) undoes the change when the hook fails; `continue` goes on. */
			onError?: 'abort' | 'continue';
			handler: HookFunction<A, R>;
	  };
export interface CollectionHooks {
	beforeChange?: Hook<BeforeChangeArgs, Record<string, unknown> | void>[];
	afterChange?: Hook<AfterChangeArgs>[];
	afterDelete?: Hook<AfterDeleteArgs>[];
}

export interface SubmitArgs extends AccessArgs {
	/** The form's slug. */
	form: string;
	ctx: HookContext;
	/** Aborted when the hook's time is up. */
	signal: AbortSignal;
}
export interface BeforeSubmitArgs extends SubmitArgs {
	/** The submission as it was sent and checked; change it in place or return another. */
	data: Record<string, unknown>;
	/** Refuses the submission; the sender is told why. */
	cancel: (reason: string) => never;
}
export interface AfterSubmitArgs extends SubmitArgs {
	/** Null when the form stores nothing. */
	id: string | null;
	data: Record<string, unknown>;
}
export interface FormHooks {
	beforeSubmit?: Hook<BeforeSubmitArgs, Record<string, unknown> | void>[];
	afterSubmit?: Hook<AfterSubmitArgs>[];
}

/**
 * A form that anyone can send to `POST /api/forms/<slug>`, such as a contact form. Its fields are
 * checked as an entry's are. Submissions are kept apart from entries and read in the admin.
 */
export interface Form {
	slug: string;
	label?: string;
	/** Any type but upload, relation, slug and embed; none unique, localized or with access rules. */
	fields: Field[];
	/** `false` only sends the notification and webhooks, and stores nothing. Default: true. */
	store?: boolean;
	/** Submissions older than this many days are deleted. Default: kept until someone deletes them. */
	retentionDays?: number;
	/** An email with every value for each submission. Needs `config.email`. */
	notify?: { to: string[]; subject?: string };
	/** A fixed reply to the address in `field`, an email field of the form. Needs `config.email`. */
	autoReply?: { field: string; subject: string; text: string };
	/** The sender must pass this check too. */
	captcha?: { provider: 'turnstile' | 'hcaptcha'; secret: string };
	/** Submissions allowed from one address. Default: 5 in 10 minutes. */
	rateLimit?: { max: number; minutes: number } | false;
	/** Where a plain HTML form is sent on to after it succeeds. */
	redirect?: string;
	hooks?: FormHooks;
}

/** How brace-cms sends email: an SMTP server and the address it writes from. */
export interface EmailConfig {
	from: string;
	smtp: {
		host: string;
		/** Default: 587, or 465 with `secure`. */
		port?: number;
		/** TLS from the first byte; otherwise STARTTLS is required. Default: true for port 465. */
		secure?: boolean;
		user?: string;
		pass?: string;
	};
}

/** A route of your own, under `/api`. */
export interface Endpoint {
	method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
	/** Such as `/stats` or `/views/:id`. */
	path: string;
	/** `'public'` or a rule. By default any user or API key. */
	access?: 'public' | AccessRule;
	/** Return a `Response`, a value sent as JSON, or nothing for a 204. */
	handler: (args: AccessArgs & { request: Request; params: Record<string, string>; ctx: HookContext }) => unknown;
}

export const permissions = ['content:read', 'content:write', 'content:publish', 'media:read', 'network'] as const;
export type Permission = (typeof permissions)[number];

/**
 * Hooks and endpoints that say what they need: their `ctx` does only that. It catches mistakes; it is
 * not a sandbox, as a module runs in the same process.
 */
export interface Module {
	/** Lowercase letters, digits and `-`. */
	name: string;
	label?: string;
	description?: string;
	/** None by default. */
	permissions?: Permission[];
	/** The hosts `ctx.fetch` may call with `network`, such as `api.example.com` or `*.example.com`. */
	allowedHosts?: string[];
	/** Whose entries the hooks run for. All by default. */
	collections?: string[];
	hooks?: CollectionHooks;
	endpoints?: Endpoint[];
	/** The environment variables it reads, checked at boot with the config's own `env`. See `EnvVar`. */
	env?: Record<string, EnvVar>;
}

export interface Collection {
	/** URL-safe name, used in API paths: `/api/<slug>`. */
	slug: string;
	labels?: { singular?: string; plural?: string };
	/** The field shown as the entry's title in lists and relation pickers. */
	useAsTitle?: string;
	/**
	 * A collection with exactly one entry, such as site settings or the footer: the API reads
	 * and writes it at `/api/<slug>`, without an id.
	 */
	single?: boolean;
	/**
	 * The page that shows an entry on your site, for previews and live preview, such as
	 * `(doc) => 'https://example.com/blog/' + doc.slug`. Runs on the server only; the admin
	 * gets `preview: true`.
	 */
	preview?: ((doc: Record<string, unknown>, context: { site: string | null }) => string | null | undefined) | true;
	/**
	 * The path of a published entry on your site, such as `(doc) => '/blog/' + doc.slug`. When it
	 * changes, the old path is kept as a redirect. Trees have one without this, and give theirs as
	 * `doc.path`. Runs on the server only.
	 */
	path?: (
		doc: Record<string, unknown>,
		context: { site: string | null; locale: string | null },
	) => string | null | undefined;
	/**
	 * With `config.sites`, entries belong to one site unless the collection is `shared`: then
	 * there is one set of entries for all sites. A singleton that isn't shared is one entry per site.
	 */
	shared?: boolean;
	/**
	 * Who may use the collection. `read: 'public'` lets anyone read published entries; functions
	 * narrow what roles and API keys allow. By default only users and API keys can read.
	 */
	access?: CollectionAccess;
	/** Server code run when entries change. */
	hooks?: CollectionHooks;
	/** An optional review workflow: the stages entries move through before they are published. */
	workflow?: Workflow;
	/**
	 * Lets a CDN or browser keep published reads of this collection for `maxAge` seconds, with
	 * `Cache-Control: public, max-age`. Only for a collection whose `access.read` is `'public'`, and only
	 * for requests without a token; every other read is `private, no-cache`.
	 */
	cache?: { maxAge: number };
	/** Entries have an order set by hand, which lists use by default. */
	orderable?: boolean;
	/**
	 * Entries nest, such as pages or categories: adds a `parent` relation to the same collection, and
	 * the API gives each entry a `path` made of its parents' slugs. Needs a slug field.
	 */
	tree?: boolean;
	/**
	 * Marks a collection that brace-cms adds for itself, such as the one for feature flags (see `Config.flags`),
	 * rather than one you define. Set by `withSystemCollections`; don't write it in a config.
	 */
	system?: 'flags';
	fields: Field[];
}

/** What a role may do with a collection. Any of them also lets it read drafts and history. */
export type Action = 'read' | 'create' | 'update' | 'delete' | 'publish';

export const actions: readonly Action[] = ['read', 'create', 'update', 'delete', 'publish'];

/** Who `auth.resolveUser` says a request is from. */
export type OutsideUser = { email: string; role?: string; id?: string };

/** The roles every install has. */
export const builtInRoles = ['admin', 'editor', 'author'] as const;

/**
 * A role of your own, next to admin, editor and author. It can use only the collections it
 * lists. Releases need `publish` on every collection, since a release can hold any entry.
 */
export interface Role {
	label?: string;
	/** The actions per collection slug, such as `{ posts: ['read', 'update'] }`. */
	collections: Record<string, Action[]>;
	/** May upload files and change them in the media library. Default: false. */
	media?: boolean;
	/** The sites the role works in, for the collections that are per site. Default: all of them. */
	sites?: string[];
	/** May read, export and delete form submissions. Default: false. */
	forms?: boolean;
	/** May purge the CDN's cache from the API and the admin (needs `cache.purge`). Default: false. */
	cache?: boolean;
}

/**
 * `true`: always; `false`: never; `own`: only on entries the user created, and for `delete`
 * only while they aren't published.
 */
export type Allowance = boolean | 'own';

/** What a user's role may do, as the API works it out and sends it with `/api/auth/me`. */
export type Permissions = {
	collections: Record<string, Record<Action, Allowance>>;
	/** Upload files and change them in the media library. */
	media: boolean;
	/** Use releases and see every schedule, which needs `publish` on every collection. */
	releases: boolean;
	/** Read, export and delete form submissions. */
	forms: boolean;
	/** Purge the CDN's cache. */
	cache: boolean;
	/** Manage users, API keys, webhooks and backups. */
	admin: boolean;
	/** The sites the role works in, or null for all of them. */
	sites: string[] | null;
};

/** One of several sites that share an install: its own entries, settings and, if it says so, languages. */
export interface Site {
	/** Used in `?site=` and stored on entries. Lowercase letters, digits and `-`. */
	name: string;
	label?: string;
	/** Host names the API is reached through for this site, without a port, such as `shop-cms.example.com`. */
	domains?: string[];
	/** The languages of this site: some of `localization.locales`, including the default one. Default: all. */
	locales?: string[];
}

/**
 * A provider people can sign in through. The key in `auth.providers` is its name in URLs, such as `google`.
 * `redirect URL` to register with it: `<url>/login/oauth/<name>/callback`; for Apple `<url>/api/auth/oauth/<name>/callback`.
 */
export type AuthProvider =
	| { type: 'google' | 'github'; clientId: string; clientSecret: string }
	| {
			type: 'microsoft';
			clientId: string;
			clientSecret: string;
			/** The tenant id or domain. `common`, `organizations` and `consumers` don't work: they have no one issuer. */
			tenant: string;
			/** Takes the email Microsoft gives as proven, which it isn't for most accounts. Only for a tenant you control. */
			trustEmail?: boolean;
	  }
	| { type: 'apple'; clientId: string; teamId: string; keyId: string; privateKey: string }
	| { type: 'oidc'; issuer: string; clientId: string; clientSecret: string; label?: string };

/**
 * Whom to ask to purge cached reads by their cache tags (`Cache-Tag` / `Surrogate-Key`). Tokens are never in
 * the config: it names the environment variable that holds one, read each time a purge is sent.
 * - `cloudflare`: the zone's id; the token (permission Cache Purge) in `tokenEnv`, default `CLOUDFLARE_API_TOKEN`.
 * - `fastly`: the service's id; the API token (scope purge_select) in `tokenEnv`, default `FASTLY_API_TOKEN`.
 * - `url`: an address of your own, such as Varnish. `method` defaults to POST; `headers` values may hold
 *   `{env:NAME}`, filled from the environment; `body` may hold `{tags}` (comma separated) and `{tagsJson}`
 *   (a JSON array), default `{"tags":[...]}`; `tagsPerRequest` defaults to 100. It is called even on a private
 *   address, being set by you; plain `http` only for localhost or with `webhooks.allowPrivate`.
 */
export type CachePurge =
	| { provider: 'cloudflare'; zoneId: string; tokenEnv?: string }
	| { provider: 'fastly'; serviceId: string; tokenEnv?: string }
	| {
			provider: 'url';
			url: string;
			method?: string;
			headers?: Record<string, string>;
			body?: string;
			tagsPerRequest?: number;
	  };

/** The methods a `url` cache purge may use; PURGE and BAN are Varnish's. */
export const purgeMethods = ['POST', 'PUT', 'PATCH', 'DELETE', 'PURGE', 'BAN'] as const;

const envName = /^[A-Z_][A-Z0-9_]*$/;

function checkCachePurge(purge: CachePurge, allowPrivate: boolean) {
	const p = purge as Record<string, unknown>;
	const where = 'cache.purge';
	if (purge.provider === 'cloudflare' || purge.provider === 'fastly') {
		const key = purge.provider === 'cloudflare' ? 'zoneId' : 'serviceId';
		const id = p[key];
		// it goes into the address of the provider's API
		if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(id))
			throw new Error(`${where}.${key} must be the ${purge.provider} id: letters and digits`);
		const env = p.tokenEnv;
		if (env !== undefined && (typeof env !== 'string' || !envName.test(env)))
			throw new Error(`${where}.tokenEnv must be the name of an environment variable, such as CDN_TOKEN`);
		return;
	}
	if (purge.provider !== 'url') throw new Error(`${where}.provider must be cloudflare, fastly or url`);
	let u: URL | undefined;
	try {
		u = new URL(purge.url);
	} catch {
		// reported below
	}
	const local = u && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
	if (!u || !(u.protocol === 'https:' || (u.protocol === 'http:' && (local || allowPrivate)))) {
		throw new Error(`${where}.url must be an https address (http only for localhost, or with webhooks.allowPrivate)`);
	}
	if (purge.method !== undefined && !(purgeMethods as readonly string[]).includes(String(purge.method).toUpperCase())) {
		throw new Error(`${where}.method must be one of ${purgeMethods.join(', ')}`);
	}
	if (purge.headers !== undefined && (typeof purge.headers !== 'object' || purge.headers === null))
		throw new Error(`${where}.headers must be an object`);
	for (const [name, value] of Object.entries(purge.headers ?? {})) {
		if (
			!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) ||
			['host', 'content-length', 'transfer-encoding', 'connection'].includes(name.toLowerCase())
		) {
			throw new Error(`${where}.headers: "${name}" can't be set`);
		}
		if (typeof value !== 'string' || /[^\t\x20-\x7e]/.test(value))
			throw new Error(`${where}.headers.${name} must be text a header can hold`);
		for (const [, env] of value.matchAll(/\{env:([^}]*)\}/g)) {
			if (!envName.test(env))
				throw new Error(
					`${where}.headers.${name}: {env:${env}} must name an environment variable, such as {env:CDN_TOKEN}`,
				);
		}
	}
	if (purge.body !== undefined && typeof purge.body !== 'string') throw new Error(`${where}.body must be text`);
	const size = purge.tagsPerRequest;
	if (size !== undefined && (!Number.isInteger(size) || size < 1 || size > 1000))
		throw new Error(`${where}.tagsPerRequest must be a whole number from 1 to 1000`);
}

export interface Config {
	/** The Mastodon servers whose posts can be embedded. */
	embeds?: { mastodon?: string[] };
	/**
	 * Calls to addresses that admins, editors or an import file give: webhooks, automations' calls, oEmbed
	 * lookups and the WordPress image download. They go to public addresses only, refusing loopback, private,
	 * link-local and cloud metadata ones, also after a redirect. `allowPrivate: true` lets them reach those,
	 * for an intranet. Default: false.
	 */
	webhooks?: {
		allowPrivate?: boolean;
		/**
		 * How many days to keep deliveries that have finished (delivered, or failed after the last try), with their
		 * tries. Pending ones are never dropped. `false` keeps them all. Default: 30.
		 */
		keepDays?: number | false;
	};
	/**
	 * Telling a CDN to drop what it keeps. Not the same as `Collection.cache`, which says how long a CDN may keep
	 * a collection's public reads; this says whom to ask to drop them early. See `CachePurge`.
	 */
	cache?: { purge?: CachePurge };
	/**
	 * Feature flags: switches and small settings your site reads from `GET /api/flags`, with the default of each.
	 * Listing them, even as `[]`, adds the `feature-flags` collection, where editors set them in the admin, per site
	 * and locale. At most 500; a collection of your own can't be called `feature-flags` or `flags`. See `Flag`.
	 */
	flags?: Flag[];
	/**
	 * The environment variables your config, modules and code read, by name (capitals, digits, `_`). The server
	 * checks them when it starts and refuses to start, naming each, if a required one is missing or one doesn't
	 * fit its `type`. See `EnvVar`. The variables brace-cms itself reads (`PORT`, `CMS_DB`...) are known already.
	 */
	env?: Record<string, EnvVar>;
	/**
	 * The AI model that helps editors in the admin: your own provider and key, or a local model. See `AiConfig`.
	 * Without it the AI buttons are hidden and the AI endpoints answer 404.
	 */
	ai?: AiConfig;
	/**
	 * A small shop: products and orders are collections of yours, paid for through Stripe Checkout. See `ShopConfig`,
	 * `productFields()` and `ordersCollection()`. `shop` is a reserved collection slug.
	 */
	shop?: ShopConfig;
	/**
	 * Outside logins. `resolveUser` says who a request is from, as a login proxy or the app
	 * brace-cms is mounted in knows it, or null. A user with the same email as one in the admin is
	 * that user; another needs a `role`. It must trust only what that proxy or app alone can send.
	 * `passwordLogin: false` turns off brace-cms's own login.
	 */
	auth?: {
		resolveUser?: (args: {
			request: Request;
		}) => OutsideUser | null | undefined | Promise<OutsideUser | null | undefined>;
		passwordLogin?: boolean;
		/** Lets users sign in with a link sent by email, instead of the password. Needs `email` and `url`. */
		magicLinks?: boolean;
		/**
		 * Sign in with Google, Microsoft, GitHub, Apple or any OIDC provider, by the name each has here. Needs
		 * `url`, and `oauth4webapi` installed. Someone is matched to a user by the provider's id, or by an email
		 * the provider says is verified.
		 */
		providers?: Record<string, AuthProvider>;
		/** The role of a new user who signs in through a provider. Without it only existing users can. */
		defaultRole?: string;
		/**
		 * Passkeys: sign in with a fingerprint, a face or a PIN instead of a password. `rpId` is the domain the admin
		 * is on (`cms.example.com`, or a parent domain), and `origins` the addresses it is reached at. Needs
		 * `@simplewebauthn/server` installed.
		 */
		passkeys?: { rpId: string; rpName?: string; origins: string[] };
	};
	/**
	 * Accounts for the people who visit your site, kept apart from the admin's users: sign-up, login and a profile,
	 * for members areas and gated content. Access rules see them as `visitor`. Needs `email`, to send the links.
	 */
	visitors?: {
		/** Whether anyone may sign up. Default: true. */
		signup?: boolean;
		/** The profile of a visitor, checked like the fields of a form. */
		fields?: Field[];
		/** Pages of your site that the emailed links open, each containing `{token}`. */
		links: { verify: string; reset: string; magic?: string };
		/** The `auth.providers` visitors may also sign in through, by name. */
		providers?: string[];
		/**
		 * Passkeys for visitors. Unlike `auth.passkeys` these belong to your site: `rpId` is its domain (`example.com`)
		 * and `origins` the addresses the sign-in page is on. Needs `@simplewebauthn/server` installed.
		 */
		passkeys?: { rpId: string; rpName?: string; origins: string[] };
	};
	/**
	 * The public address of the admin, such as `https://cms.example.com`, without a path. Links sent by email
	 * are made from it, never from the request, which anyone can write the host of. Needed for password
	 * reset and magic links.
	 */
	url?: string;
	/** Hooks and endpoints with the permissions they need. */
	modules?: Module[];
	/** Routes of your own, under `/api`. */
	endpoints?: Endpoint[];
	collections: Collection[];
	/** Forms that visitors of your site send; see `Form`. */
	forms?: Form[];
	/** Needed by forms and automations that send email. */
	email?: EmailConfig;
	/** Things to do when something happens; more can be made in the admin. */
	automations?: Automation[];
	/** Where automations may send; nowhere but to the users of a role without it. */
	automationTargets?: AutomationTargets;
	/**
	 * Several sites in one install, the first being the default. Entries are per site unless the
	 * collection is `shared`. The API picks the site from `?site=`, then from the request's host
	 * (see `Site.domains`), then the default.
	 */
	sites?: Site[];
	/** Roles of your own, by name: lowercase letters, digits and `-`. */
	roles?: Record<string, Role>;
	/** Machine translation of localized content. */
	translation?: TranslationConfig;
	database?: {
		/**
		 * `normal` (default) is what SQLite recommends with its write-ahead log: a crash of the process loses
		 * nothing, but a power cut can lose the last commits. `full` waits for the disk on every commit.
		 */
		synchronous?: 'normal' | 'full';
	};
	media?: {
		/** The largest upload in bytes. Default: 20 MB. */
		maxSize?: number;
		/** Where files are kept. Default: an `uploads` folder next to the database. */
		storage?: MediaStorage;
	};
	versions?: {
		/** How many versions to keep per entry, newest first. Default: 100. Versions made by publishing aren't counted. */
		max?: number;
		/** Also drop versions older than this many days. Versions made by publishing are left to `keepPublished`. */
		days?: number;
		/**
		 * How many versions made by publishing to keep per entry, newest first; each is what the site once showed.
		 * `false` keeps them all. Default: 50.
		 */
		keepPublished?: number | false;
	};
	/** Deleted entries stay in the trash this long before they are removed for good. Default: 30 days. */
	trash?: { days?: number };
	backups?: {
		/**
		 * How many backups to keep in the backups folder, newest first: after each backup made in the
		 * admin, the oldest beyond it are deleted. `false` keeps them all. Default: 14.
		 */
		keep?: number | false;
	};
	/** How the admin looks, and the links to your own screens in its navigation. */
	admin?: AdminConfig;
	audit?: {
		/** How many days to keep rows of the audit log. Default: 365. */
		days?: number;
	};
	/**
	 * Trust proxy headers (`X-Forwarded-For`, `X-Forwarded-Proto`, `X-Forwarded-Host`) when
	 * brace-cms runs behind your own reverse proxy. `true` trusts 1 proxy hop (the rightmost
	 * address in `X-Forwarded-For`); a positive integer trusts that many hops from the right.
	 */
	trustProxy?: boolean | number;
	/**
	 * Sites on other domains whose pages may call the API and read uploads from the browser, as
	 * origins such as `https://www.example.com`. Only the same origin may without this.
	 */
	cors?: { origins: string[] };
	/** The languages of the content. Fields marked `localized` hold one value per locale. */
	localization?: {
		/** Codes such as `en`, `bg` or `pt-BR`. The first is the default unless `defaultLocale` says so. */
		locales: string[];
		defaultLocale?: string;
	};
}

const localePattern = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

/** The locales of the config and the default one, or null when the content isn't localized. */
export function localeInfo(config: Pick<Config, 'localization'>): LocaleInfo | null {
	const localization = config.localization;
	if (!localization) return null;
	return { locales: localization.locales, defaultLocale: localization.defaultLocale ?? localization.locales[0] };
}

/** The sites of the config and the default one, or null when there are none. */
export function siteInfo(config: Pick<Config, 'sites'>): { sites: Site[]; defaultSite: string } | null {
	return config.sites?.length ? { sites: config.sites, defaultSite: config.sites[0].name } : null;
}

export interface AdminTheme {
	/** `#rrggbb`: the colour of the main buttons and the focus ring. */
	brandColor?: string;
	/** The admin's CSS variables to replace, such as `{ '--radius': '0' }`, in light and in dark. */
	cssVariables?: { light?: Record<string, string>; dark?: Record<string, string> };
}

/** See `admin` in the config. */
export interface AdminConfig extends AdminTheme {
	/** Links to screens of your own, shown in the admin's navigation in this order. */
	links?: AdminLink[];
}

/**
 * A link in the admin's navigation to a screen of your own. brace-cms never requests the address, and hiding a link
 * from a role protects nothing: the screen has to check the caller itself.
 */
export interface AdminLink {
	/** The text of the link: one for every language of the admin, or one for each, such as `{ en: 'Orders' }`. */
	label: string | Record<string, string>;
	/** A path on the admin's own origin, such as `/shop/orders`, or an `https:` URL. */
	url: string;
	/** The roles that see the link, admin among them only if listed. Default: everyone signed in to the admin. */
	roles?: string[];
	/** Open in a new tab. Default: false. */
	newTab?: boolean;
}

/** A link as the admin gets it, for a user whose role sees it. */
export type ShownAdminLink = Pick<AdminLink, 'label' | 'url' | 'newTab'>;

/** The links a role sees, without the lists of roles. */
export function adminLinksFor(links: AdminLink[] = [], role: string): ShownAdminLink[] {
	return links
		.filter((link) => !link.roles || link.roles.includes(role))
		.map(({ label, url, newTab }) => ({ label, url, ...(newTab ? { newTab } : {}) }));
}

/** A link's label in a language: its own, the one without the region, English, or else the first. */
export function linkLabel(label: AdminLink['label'], locale: string): string {
	if (typeof label === 'string') return label;
	const code = [locale, locale.split('-')[0], 'en'].find((c) => Object.hasOwn(label, c));
	return code === undefined ? Object.values(label)[0] : label[code];
}

/**
 * Whether an address is a path on the same origin or an `https:` URL, and can't be read as anything else.
 * Browsers drop tabs and newlines from an address and read `\` as `/`, which would turn `/\host` into `//host`.
 */
export function isLinkAddress(url: string): boolean {
	if (/[\s\p{Cc}\\]/u.test(url)) return false;
	if (url.startsWith('/')) return !url.startsWith('//');
	if (!/^https:\/\/[^/?#]/i.test(url)) return false;
	try {
		const { username, password } = new URL(url);
		return !username && !password;
	} catch {
		return false;
	}
}

/** Black or white, whichever reads better on a `#rrggbb` colour. */
export function textOn(color: string): '#000000' | '#ffffff' {
	const [r, g, b] = [1, 3, 5].map((at) => {
		const c = parseInt(color.slice(at, at + 2), 16) / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
	return (light + 0.05) / 0.05 > 1.05 / (light + 0.05) ? '#000000' : '#ffffff';
}

/** The CSS of a theme, or an empty text. The selectors outrank the admin's own, wherever the style ends up. */
export function themeCss(theme: AdminTheme = {}): string {
	const brand: Record<string, string> = theme.brandColor
		? { '--primary': theme.brandColor, '--primary-foreground': textOn(theme.brandColor), '--ring': theme.brandColor }
		: {};
	const block = (selector: string, own: Record<string, string> = {}) => {
		const lines = Object.entries({ ...brand, ...own }).map(([name, value]) => `${name}:${value};`);
		return lines.length ? `${selector}{${lines.join('')}}` : '';
	};
	return block('html:root', theme.cssVariables?.light) + block('html.dark:root', theme.cssVariables?.dark);
}

/** An S3-compatible bucket for uploads: AWS S3, Cloudflare R2, Backblaze B2, MinIO. See `media.storage`. */
export interface MediaStorage {
	type: 's3';
	bucket: string;
	accessKeyId: string;
	secretAccessKey: string;
	/** Default: `https://s3.<region>.amazonaws.com`. */
	endpoint?: string;
	/** Default: `us-east-1`; R2 wants `auto`. */
	region?: string;
	/** `https://endpoint/bucket/key`, the default; false for `https://bucket.endpoint/key`. */
	pathStyle?: boolean;
}

/** One request to a `translation.translate` function: texts of one kind, from one language to another. */
export interface TranslationRequest {
	texts: string[];
	/** Codes of `localization.locales`. */
	from: string;
	to: string;
	/** `xml`: the texts hold tags such as `<x1>words</x1>` and `<x2/>`, which the translation must keep. */
	format: 'text' | 'xml';
	/** The glossary's terms that occur in `texts`. */
	terms: { source: string; target: string }[];
	context?: string;
	signal?: AbortSignal;
}

/** See `translation` in the config. Name one provider: `deepl`, `claude`, `openai` or `translate`. */
export interface TranslationConfig {
	deepl?: {
		/** A DeepL API key. One ending in `:fx` is a free one, and is sent to the free API. */
		key: string;
		/** DeepL's target code for a locale, where the uppercased locale isn't it: `{ en: 'EN-GB' }`. */
		locales?: Record<string, string>;
		/** The ids of glossaries made in DeepL, by pair of languages: `{ 'en>bg': 'def3a26b-…' }`. */
		glossaries?: Record<string, string>;
		formality?: 'default' | 'more' | 'less' | 'prefer_more' | 'prefer_less';
	};
	/** Needs the `@anthropic-ai/sdk` package in your project. */
	claude?: {
		/** An Anthropic API key. */
		key: string;
		/** Default `claude-opus-5-6`. */
		model?: string;
		/** How hard the model thinks. Default `low`. */
		effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
	};
	/** OpenAI, or any server that speaks its chat completions format, such as a local Ollama. */
	openai?: {
		model: string;
		/** Default OpenAI's own. Yours may be a private address. */
		baseUrl?: string;
		/** A local server may need none. */
		key?: string;
		/** False for a server that refuses `response_format`. */
		jsonMode?: boolean;
	};
	/** Your own: one translation per text, in the same order. */
	translate?: (request: TranslationRequest) => Promise<string[]> | string[];
	/** Terms with one right translation, `{ en: 'checkout', bg: 'каса' }`, and names to keep, `{ keep: 'Brace' }`. */
	glossary?: { [locale: string]: string | undefined }[];
	/** Notes for the translator: what the site is, the tone, the audience. */
	context?: string;
}

const translationProviders = ['deepl', 'claude', 'openai', 'translate'] as const;

function checkTranslation(translation: TranslationConfig, localization: Config['localization']) {
	const named = translationProviders.filter((name) => translation[name] !== undefined);
	if (named.length !== 1)
		throw new Error(
			`translation needs one provider, ${translationProviders.join(', ')}${named.length ? `; it has ${named.join(' and ')}` : ''}`,
		);
	for (const name of ['deepl', 'claude'] as const)
		if (translation[name] && !translation[name].key)
			throw new Error(`translation.${name}.key is missing; read it from an environment variable`);
	if (translation.openai) {
		if (!translation.openai.model) throw new Error('translation.openai.model is missing');
		const { baseUrl } = translation.openai;
		if (baseUrl !== undefined && !/^https?:\/\//.test(baseUrl))
			throw new Error('translation.openai.baseUrl must be a URL');
	}
	if (translation.translate !== undefined && typeof translation.translate !== 'function')
		throw new Error('translation.translate must be a function');
	if (translation.glossary === undefined) return;
	if (!Array.isArray(translation.glossary) || !translation.glossary.every(isPlainObject))
		throw new Error('translation.glossary must be a list of terms');
	// a mistyped language would never match anything, and nobody would be told
	const known = new Set(['keep', ...(localization?.locales ?? []).flatMap((code) => [code, code.split('-')[0]])]);
	for (const entry of translation.glossary)
		for (const [code, term] of Object.entries(entry)) {
			if (!known.has(code)) throw new Error(`translation.glossary: "${code}" is not one of localization.locales`);
			if (typeof term !== 'string' || !term.trim())
				throw new Error(`translation.glossary: the term for "${code}" is empty`);
		}
}

/** The theme goes into a style element, so nothing in it may end a rule or the element. */
function checkTheme({ brandColor, cssVariables }: AdminTheme) {
	if (brandColor !== undefined && !/^#[0-9a-f]{6}$/i.test(brandColor))
		throw new Error('admin.brandColor must be a colour such as #1a7f37');
	for (const variables of [cssVariables?.light, cssVariables?.dark]) {
		for (const [name, value] of Object.entries(variables ?? {})) {
			if (!/^--[a-z0-9-]+$/.test(name))
				throw new Error(`admin.cssVariables: "${name}" is not the name of a CSS variable`);
			if (typeof value !== 'string' || /[;{}<>]/.test(value))
				throw new Error(`admin.cssVariables: the value of ${name} can't have ; { } < or >`);
		}
	}
}

const isText = (value: unknown) => typeof value === 'string' && value.trim() !== '';

function checkLinks(links: AdminLink[], roleNames: Set<string>) {
	if (!Array.isArray(links)) throw new Error('admin.links must be a list');
	links.forEach((link, i) => {
		const where = `admin.links[${i}]`;
		const { label, url, roles, newTab } = link;
		const labels = typeof label === 'object' && label && !Array.isArray(label) ? Object.entries(label) : null;
		if (labels ? !labels.length : !isText(label))
			throw new Error(`${where}: label must be a text, or a text per language such as { en: 'Orders' }`);
		for (const [locale, text] of labels ?? []) {
			if (!localePattern.test(locale)) throw new Error(`${where}: "${locale}" in label is not a language code`);
			if (!isText(text)) throw new Error(`${where}: the label for "${locale}" is empty`);
		}
		if (typeof url !== 'string' || !isLinkAddress(url)) {
			const given = JSON.stringify(url);
			throw new Error(`${where}: url must be a path on the same origin, such as /shop, or an https: URL, not ${given}`);
		}
		if (roles !== undefined) {
			if (!Array.isArray(roles) || !roles.length)
				throw new Error(`${where}: roles must list at least one role; leave it out to show the link to everyone`);
			const unknown = roles.find((role) => !roleNames.has(role));
			if (unknown !== undefined) throw new Error(`${where}: unknown role "${unknown}"`);
		}
		if (newTab !== undefined && typeof newTab !== 'boolean') throw new Error(`${where}: newTab must be true or false`);
	});
}

/** Whether a collection has its own entries in each site. False without `sites`, and for shared collections. */
export const isPerSite = (config: Pick<Config, 'sites'>, collection: Pick<Collection, 'shared'>) =>
	!!config.sites?.length && !collection.shared;

const rtlLanguages = new Set(['ar', 'he', 'fa', 'ur', 'ps', 'sd', 'ug', 'yi', 'dv', 'ckb']);

/** The direction text in a locale runs in: `rtl` for Arabic, Hebrew, Persian and the like. */
export const textDirection = (locale: string): 'ltr' | 'rtl' =>
	rtlLanguages.has(locale.split('-')[0].toLowerCase()) ? 'rtl' : 'ltr';

const slugPattern = /^[a-z][a-z0-9-]*$/;
/** Field types that `index` works for: those that `unique` does, and booleans. */
const indexTypes = new Set<FieldType>([
	'text',
	'number',
	'date',
	'select',
	'relation',
	'upload',
	'slug',
	'email',
	'url',
	'datetime',
	'boolean',
]);
/** Field types whose values can be compared for `unique`. */
const uniqueTypes = new Set<FieldType>([
	'text',
	'number',
	'date',
	'select',
	'relation',
	'upload',
	'slug',
	'email',
	'url',
	'datetime',
]);
const namePattern = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const collectionRules = new Set(['read', 'create', 'update', 'delete', 'publish']);
/** Paths the API (`/api/<slug>`) or the admin (`/<slug>`) use for something else. */
const reservedSlugs = new Set([
	'collections',
	'auth',
	'keys',
	'login',
	'setup',
	'backups',
	'media',
	'uploads',
	'webhooks',
	'schedules',
	'releases',
	'users',
	'invite',
	'audit',
	'locales',
	'sites',
	'account',
	'modules',
	'redirects',
	'trash',
	'views',
	'mcp',
	'builder',
	'forms',
	'automations',
	'dashboard',
	'visitors',
	'configuration',
	'shop',
]);
/** Keys the API adds to every document. */
const reservedNames = new Set(['id', 'createdAt', 'updatedAt', 'publishedAt', 'status', 'createdBy', 'stage']);

export const hookKinds = ['beforeChange', 'afterChange', 'afterDelete'] as const;
export type HookKind = (typeof hookKinds)[number];

/** A hook with its defaults filled in. */
export type HookInfo = {
	name: string;
	kind: HookKind;
	/** The module it belongs to; null for a collection's own. */
	module: string | null;
	collections: string[];
	priority: number;
	timeout: number;
	onError: 'abort' | 'continue';
	handler: (args: never) => unknown;
};

/** Every hook of the config: the collections' own, then the modules'. */
export function listHooks(config: Config): HookInfo[] {
	const infos = (module: string | null, collections: string[], hooks: CollectionHooks | undefined) =>
		hookKinds.flatMap((kind) =>
			(hooks?.[kind] ?? []).map((hook, i) => {
				const { handler, name, priority, timeout, onError } =
					typeof hook === 'function' ? ({ handler: hook } as Exclude<Hook<never>, Function>) : hook;
				return {
					name: name ?? `${module ?? collections[0]}.${kind}[${i}]`,
					kind,
					module,
					collections,
					priority: priority ?? 100,
					timeout: timeout ?? 5000,
					onError: onError ?? 'abort',
					handler,
				};
			}),
		);
	const all = config.collections.map((c) => c.slug);
	return [
		...config.collections.flatMap((c) => infos(null, [c.slug], c.hooks)),
		...(config.modules ?? []).flatMap((m) => infos(m.name, m.collections ?? all, m.hooks)),
	];
}

/** Every endpoint of the config, with the module it belongs to. */
export const listEndpoints = (config: Config): { endpoint: Endpoint; module: string | null }[] => [
	...(config.endpoints ?? []).map((endpoint) => ({ endpoint, module: null })),
	...(config.modules ?? []).flatMap((m) => (m.endpoints ?? []).map((endpoint) => ({ endpoint, module: m.name }))),
];

function checkModules(modules: Module[], slugs: Set<string>) {
	const names = new Set<string>();
	for (const module of modules) {
		const where = `module "${module.name}"`;
		if (!slugPattern.test(module.name)) throw new Error(`${where}: the name must match ${slugPattern}`);
		// a collection's own hooks are named after it
		if (names.has(module.name) || slugs.has(module.name))
			throw new Error(`${where}: the name is used twice, or is a collection`);
		names.add(module.name);
		for (const permission of module.permissions ?? []) {
			if (!permissions.includes(permission))
				throw new Error(`${where}: unknown permission "${permission}"; use ${permissions.join(', ')}`);
		}
		if (!!module.permissions?.includes('network') !== !!module.allowedHosts?.length) {
			throw new Error(`${where}: the network permission and allowedHosts go together`);
		}
		for (const host of module.allowedHosts ?? []) {
			if (!/^(\*\.)?[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(host)) {
				throw new Error(`${where}: "${host}" is not a host such as api.example.com or *.example.com`);
			}
		}
		for (const slug of module.collections ?? []) {
			if (!slugs.has(slug)) throw new Error(`${where}: there is no collection "${slug}"`);
		}
		if (module.hooks) checkHooks(where, module.hooks);
	}
}

function checkHooks(where: string, hooks: object, kinds: readonly string[] = hookKinds) {
	for (const [kind, list] of Object.entries(hooks)) {
		if (!kinds.includes(kind)) throw new Error(`${where}: unknown hook "${kind}"; use ${kinds.join(', ')}`);
		if (!Array.isArray(list)) throw new Error(`${where}: hooks.${kind} must be a list`);
		for (const hook of list as unknown[]) {
			if (typeof hook === 'function') continue;
			const { handler, name, priority, timeout, onError } = (hook ?? {}) as Record<string, unknown>;
			const at = `${where}: hooks.${kind}`;
			if (typeof handler !== 'function') throw new Error(`${at} takes functions, or objects with a handler`);
			if (name !== undefined && (typeof name !== 'string' || !name)) throw new Error(`${at}: name must be a text`);
			if (priority !== undefined && !Number.isFinite(priority)) throw new Error(`${at}: priority must be a number`);
			if (timeout !== undefined && (!Number.isInteger(timeout) || (timeout as number) < 1)) {
				throw new Error(`${at}: timeout must be a whole number of milliseconds, 1 or more`);
			}
			if (onError !== undefined && onError !== 'abort' && onError !== 'continue')
				throw new Error(`${at}: onError must be abort or continue`);
		}
	}
}

const emailAddress = /^[^\s@<>",;]+@[^\s@<>",;]+$/;
/** The field types a submission can't have: they need a login, other entries, a lookup, or are for prices set by staff. */
const notInForms = new Set<FieldType>(['upload', 'relation', 'slug', 'embed', 'money']);

function checkForms({ forms = [], email }: Config) {
	if (email) {
		if (!emailAddress.test(email.from)) throw new Error('email.from must be an email address');
		if (!email.smtp?.host) throw new Error('email.smtp.host is missing');
	}
	const slugs = new Set<string>();
	for (const form of forms) {
		const where = `form "${form.slug}"`;
		if (!slugPattern.test(form.slug)) throw new Error(`${where}: the slug must match ${slugPattern}`);
		if (slugs.has(form.slug)) throw new Error(`${where} is defined twice`);
		slugs.add(form.slug);
		if (!form.fields?.length) throw new Error(`${where} has no fields`);
		checkFields(where, form.fields, true, false);
		eachFieldDeep(form.fields, (field) => {
			if (notInForms.has(field.type)) throw new Error(`${where}: a form can't have a ${field.type} field`);
			if (field.unique || field.access)
				throw new Error(`${where}: field "${field.name}" can't be unique or have access rules`);
		});
		if ((form.notify || form.autoReply) && !email)
			throw new Error(`${where}: notify and autoReply need email in the config`);
		if (form.notify && (!form.notify.to?.length || form.notify.to.some((to) => !emailAddress.test(to)))) {
			throw new Error(`${where}: notify.to must be email addresses`);
		}
		const reply = form.autoReply;
		if (reply) {
			if (form.fields.find((f) => f.name === reply.field)?.type !== 'email') {
				throw new Error(`${where}: autoReply.field must be an email field of the form`);
			}
			if (!reply.subject || !reply.text) throw new Error(`${where}: autoReply needs a subject and a text`);
		}
		const days = form.retentionDays;
		if (days !== undefined && (!Number.isInteger(days) || days < 1))
			throw new Error(`${where}: retentionDays must be a whole number of 1 or more`);
		if (days !== undefined && form.store === false)
			throw new Error(`${where}: retentionDays means nothing with store: false`);
		if (form.rateLimit) {
			const { max, minutes } = form.rateLimit;
			if (!Number.isInteger(max) || max < 1 || !(minutes > 0))
				throw new Error(`${where}: rateLimit needs max and minutes of 1 or more`);
		}
		if (form.captcha && (!['turnstile', 'hcaptcha'].includes(form.captcha.provider) || !form.captcha.secret)) {
			throw new Error(`${where}: captcha needs a provider, turnstile or hcaptcha, and its secret`);
		}
		if (form.redirect !== undefined && !(URL.canParse(form.redirect) && /^https?:/.test(form.redirect))) {
			throw new Error(`${where}: redirect must be an http or https URL`);
		}
		if (form.hooks) checkHooks(where, form.hooks, ['beforeSubmit', 'afterSubmit']);
	}
}

function checkEndpoints(endpoints: Endpoint[], slugs: Set<string>) {
	const taken = new Set<string>();
	for (const endpoint of endpoints) {
		const where = `endpoint ${endpoint.method} ${endpoint.path}`;
		if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(endpoint.method))
			throw new Error(`${where}: unknown method`);
		if (!/^(\/([a-z0-9-]+|:[a-zA-Z_][a-zA-Z0-9_]*))+$/.test(endpoint.path)) {
			throw new Error(`${where}: the path must look like /name or /name/:id`);
		}
		const first = endpoint.path.split('/')[1];
		if (first.startsWith(':') || reservedSlugs.has(first) || slugs.has(first)) {
			throw new Error(`${where}: the path must start with a name that isn't a collection or used by the API`);
		}
		if (taken.has(`${endpoint.method} ${endpoint.path}`)) throw new Error(`${where} is defined twice`);
		taken.add(`${endpoint.method} ${endpoint.path}`);
		if (typeof endpoint.handler !== 'function') throw new Error(`${where}: handler must be a function`);
		if (endpoint.access !== undefined && endpoint.access !== 'public' && typeof endpoint.access !== 'function') {
			throw new Error(`${where}: access must be 'public', a function or left out`);
		}
	}
}

/** Checks the config and returns it unchanged. Throws on the first problem found. */
export function defineConfig(config: Config): Config {
	for (const host of config.embeds?.mastodon ?? []) {
		if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host))
			throw new Error(`embeds.mastodon: "${host}" must be a host name such as mastodon.social`);
	}
	const allowPrivate = config.webhooks?.allowPrivate;
	if (allowPrivate !== undefined && typeof allowPrivate !== 'boolean')
		throw new Error('webhooks.allowPrivate must be true or false');
	if (config.cache?.purge) checkCachePurge(config.cache.purge, allowPrivate === true);
	checkFlags(config);
	checkEnvDeclarations(config);
	checkAi(config);
	const { resolveUser, passwordLogin } = config.auth ?? {};
	if (resolveUser !== undefined && typeof resolveUser !== 'function')
		throw new Error('auth.resolveUser must be a function');
	if (passwordLogin === false && !resolveUser)
		throw new Error('auth.passwordLogin: false needs auth.resolveUser, or nobody could sign in');
	if (config.url !== undefined) {
		let origin: URL | undefined;
		try {
			origin = new URL(config.url);
		} catch {
			// reported below
		}
		if (!origin || !/^https?:$/.test(origin.protocol) || origin.pathname !== '/' || origin.search || origin.hash) {
			throw new Error('url must be an address with no path, such as https://cms.example.com');
		}
	}
	if (config.auth?.magicLinks && !(config.email && config.url))
		throw new Error('auth.magicLinks needs email and url, to send the links');
	const providers = Object.entries(config.auth?.providers ?? {});
	if (providers.length && !config.url)
		throw new Error('auth.providers needs url: the providers send people back to it');
	for (const [name, p] of providers) {
		const where = `auth.providers.${name}`;
		if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error(`${where}: the name must be lowercase letters, digits and -`);
		const need = (keys: string[]) => {
			for (const key of keys)
				if (typeof (p as Record<string, unknown>)[key] !== 'string' || !(p as Record<string, string>)[key])
					throw new Error(`${where}.${key} is required`);
		};
		if (p.type === 'google' || p.type === 'github') need(['clientId', 'clientSecret']);
		else if (p.type === 'microsoft') {
			need(['clientId', 'clientSecret', 'tenant']);
			if (['common', 'organizations', 'consumers'].includes(p.tenant))
				throw new Error(`${where}.tenant must be a tenant id or domain, not "${p.tenant}"`);
		} else if (p.type === 'apple') need(['clientId', 'teamId', 'keyId', 'privateKey']);
		else if (p.type === 'oidc') {
			need(['issuer', 'clientId', 'clientSecret']);
			if (!/^https:\/\//.test(p.issuer)) throw new Error(`${where}.issuer must be an https address`);
		} else throw new Error(`${where}.type must be google, microsoft, github, apple or oidc`);
	}
	if (config.visitors) {
		const { links, fields } = config.visitors;
		if (!config.email) throw new Error('visitors needs email, to send the links');
		for (const [name, template] of Object.entries(links ?? {})) {
			if (!template) continue;
			let u: URL | undefined;
			try {
				u = new URL(template.replace('{token}', 'x'));
			} catch {
				// reported below
			}
			if (!u || !/^https?:$/.test(u.protocol) || !template.includes('{token}'))
				throw new Error(`visitors.links.${name} must be a page of your site containing {token}`);
		}
		if (!links?.verify || !links?.reset) throw new Error('visitors.links needs verify and reset');
		if (fields?.length) checkFields('visitors', fields, true, false);
		for (const name of config.visitors.providers ?? []) {
			if (!config.auth?.providers?.[name]) throw new Error(`visitors.providers: "${name}" is not in auth.providers`);
			if (!config.url) throw new Error('visitors.providers needs url: the providers send people back to it');
		}
	}
	const checkPasskeys = (
		name: string,
		passkeys: { rpId: string; origins: string[] } | undefined,
		where: string,
		example: string,
	) => {
		if (!passkeys) return;
		if (!/^[a-z0-9.-]+$/i.test(passkeys.rpId ?? ''))
			throw new Error(`${name}.rpId must be a domain such as ${example}`);
		if (!Array.isArray(passkeys.origins) || !passkeys.origins.length)
			throw new Error(`${name}.origins must list the addresses ${where}`);
		for (const origin of passkeys.origins) {
			let u: URL | undefined;
			try {
				u = new URL(origin);
			} catch {
				// reported below
			}
			if (!u || u.origin !== origin || !/^https?:$/.test(u.protocol))
				throw new Error(`${name}.origins: "${origin}" must be an origin such as https://${example}`);
		}
	};
	checkPasskeys('auth.passkeys', config.auth?.passkeys, 'the admin is reached at', 'cms.example.com');
	if (config.visitors?.passkeys) {
		checkPasskeys('visitors.passkeys', config.visitors.passkeys, 'the sign-in page of your site is on', 'example.com');
		// a passkey is tied to the domain it was made for, so a page elsewhere could never use it
		const { rpId, origins } = config.visitors.passkeys;
		for (const origin of origins) {
			const host = new URL(origin).hostname;
			if (host !== rpId.toLowerCase() && !host.endsWith(`.${rpId.toLowerCase()}`))
				throw new Error(`visitors.passkeys.origins: "${origin}" is not on ${rpId}`);
		}
	}
	const defaultRole = config.auth?.defaultRole;
	if (defaultRole !== undefined && ![...builtInRoles, ...Object.keys(config.roles ?? {})].includes(defaultRole)) {
		throw new Error(`auth.defaultRole: "${defaultRole}" is not a role`);
	}
	const max = config.versions?.max;
	if (max !== undefined && (!Number.isInteger(max) || max < 1))
		throw new Error('versions.max must be a whole number of 1 or more');
	const keepDays = config.versions?.days;
	if (keepDays !== undefined && (!Number.isInteger(keepDays) || keepDays < 1))
		throw new Error('versions.days must be a whole number of 1 or more');
	const keepPublished = config.versions?.keepPublished;
	if (
		keepPublished !== undefined &&
		keepPublished !== false &&
		(!Number.isInteger(keepPublished) || keepPublished < 1)
	) {
		throw new Error('versions.keepPublished must be a whole number of 1 or more, or false to keep them all');
	}
	const deliveryDays = config.webhooks?.keepDays;
	if (deliveryDays !== undefined && deliveryDays !== false && (!Number.isInteger(deliveryDays) || deliveryDays < 1)) {
		throw new Error('webhooks.keepDays must be a whole number of 1 or more, or false to keep them all');
	}
	for (const origin of config.cors?.origins ?? []) {
		// the browser compares origins as text, so anything but the exact form would never match
		if (!URL.canParse(origin) || new URL(origin).origin !== origin) {
			throw new Error(`cors.origins: "${origin}" is not an origin such as https://www.example.com`);
		}
	}
	const keep = config.trash?.days;
	if (keep !== undefined && (!Number.isInteger(keep) || keep < 1))
		throw new Error('trash.days must be a whole number of 1 or more');
	const backups = config.backups?.keep;
	if (backups !== undefined && backups !== false && (!Number.isInteger(backups) || backups < 1)) {
		throw new Error('backups.keep must be a whole number of 1 or more, or false to keep them all');
	}
	const days = config.audit?.days;
	if (days !== undefined && (!Number.isInteger(days) || days < 1))
		throw new Error('audit.days must be a whole number of 1 or more');
	if (
		config.trustProxy !== undefined &&
		typeof config.trustProxy !== 'boolean' &&
		(!Number.isInteger(config.trustProxy) || config.trustProxy < 1)
	) {
		throw new Error('trustProxy must be a boolean or a whole number of 1 or more');
	}
	const localization = config.localization;
	if (localization) {
		const { locales, defaultLocale } = localization;
		if (!Array.isArray(locales) || locales.length === 0)
			throw new Error('localization.locales needs at least one locale');
		for (const code of locales) {
			if (typeof code !== 'string' || !localePattern.test(code)) {
				throw new Error(`localization: locale "${code}" must match ${localePattern}`);
			}
		}
		if (new Set(locales).size !== locales.length) throw new Error('localization.locales lists a locale twice');
		if (defaultLocale !== undefined && !locales.includes(defaultLocale)) {
			throw new Error(`localization.defaultLocale "${defaultLocale}" is not one of the locales`);
		}
	}
	const siteNames = new Set<string>();
	if (config.sites !== undefined) {
		if (!Array.isArray(config.sites) || config.sites.length === 0) throw new Error('sites needs at least one site');
		const domains = new Set<string>();
		for (const site of config.sites) {
			const where = `site "${site.name}"`;
			if (!slugPattern.test(site.name)) throw new Error(`${where}: the name must match ${slugPattern}`);
			if (siteNames.has(site.name)) throw new Error(`${where} is defined twice`);
			siteNames.add(site.name);
			for (const domain of site.domains ?? []) {
				if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(domain)) {
					throw new Error(`${where}: domain "${domain}" must be a lowercase host name without a port`);
				}
				if (domains.has(domain)) throw new Error(`${where}: domain "${domain}" belongs to more than one site`);
				domains.add(domain);
			}
			if (site.locales !== undefined) {
				if (!localization) throw new Error(`${where}: locales need localization in the config`);
				const unknown = site.locales.find((code) => !localization.locales.includes(code));
				if (unknown !== undefined) throw new Error(`${where}: locale "${unknown}" is not one of localization.locales`);
				const base = localization.defaultLocale ?? localization.locales[0];
				if (!site.locales.includes(base))
					throw new Error(`${where}: locales must include the default locale "${base}"`);
			}
		}
	}
	const slugs = new Set<string>();
	for (const collection of config.collections) {
		const where = `collection "${collection.slug}"`;
		if (collection.shared && !siteNames.size) throw new Error(`${where}: shared needs sites in the config`);
		if (!slugPattern.test(collection.slug)) {
			throw new Error(`${where}: the slug must match ${slugPattern}`);
		}
		if (reservedSlugs.has(collection.slug)) throw new Error(`${where}: the slug is reserved`);
		if (slugs.has(collection.slug)) throw new Error(`${where} is defined twice`);
		slugs.add(collection.slug);

		if (collection.cache) {
			if (collection.access?.read !== 'public') throw new Error(`${where}: cache needs access.read to be 'public'`);
			if (!Number.isInteger(collection.cache.maxAge) || collection.cache.maxAge < 0)
				throw new Error(`${where}: cache.maxAge must be a whole number of seconds`);
		}
		if (collection.single && (collection.orderable || collection.tree))
			throw new Error(`${where}: a single entry can't be orderable or a tree`);
		const has = (name: string) => collection.fields.find((f) => f.name === name);
		// the sort parameter and the key of a document that these two use
		if (collection.orderable && has('order'))
			throw new Error(`${where}: field name "order" is reserved in an orderable collection`);
		if (collection.tree) {
			if (has('path')) throw new Error(`${where}: field name "path" is reserved in a tree`);
			if (!collection.fields.some((f) => f.type === 'slug')) throw new Error(`${where}: a tree needs a slug field`);
			const own = has('parent');
			if (own && !(own.type === 'relation' && own.treeParent))
				throw new Error(`${where}: tree adds the "parent" field, so remove yours`);
			// once, so defining a config twice adds nothing
			if (!own) {
				collection.fields = [
					...collection.fields,
					{ name: 'parent', label: 'Parent', type: 'relation', to: collection.slug, treeParent: true },
				];
			}
		}

		checkFields(where, collection.fields, true, localization !== undefined);
		const names = new Set(collection.fields.map((f) => f.name));
		const localized = new Set(collection.fields.filter((f) => f.localized).map((f) => f.name));
		for (const field of collection.fields) {
			if (field.type !== 'slug') continue;
			const from = slugSource(collection, field);
			if (!from) throw new Error(`${where}: slug field "${field.name}" needs \`from\` or a useAsTitle`);
			if (!names.has(from))
				throw new Error(`${where}: slug field "${field.name}" is made from unknown field "${from}"`);
			if (localized.has(from) !== !!field.localized) {
				throw new Error(
					`${where}: slug field "${field.name}" and the field it is made from, "${from}", must both be localized or both not`,
				);
			}
		}
		if (collection.path !== undefined && typeof collection.path !== 'function')
			throw new Error(`${where}: path must be a function`);
		const read = collection.access?.read;
		if (read !== undefined && read !== 'public' && typeof read !== 'function') {
			throw new Error(`${where}: access.read must be 'public', a function or left out`);
		}
		for (const [key, rule] of Object.entries(collection.access ?? {})) {
			if (!collectionRules.has(key)) throw new Error(`${where}: unknown access rule "${key}"`);
			if (key !== 'read' && typeof rule !== 'function') throw new Error(`${where}: access.${key} must be a function`);
		}
		if (collection.useAsTitle && !names.has(collection.useAsTitle)) {
			throw new Error(`${where}: useAsTitle "${collection.useAsTitle}" is not a field`);
		}
	}
	for (const collection of config.collections) {
		if (collection.hooks) checkHooks(`collection "${collection.slug}"`, collection.hooks);
	}
	checkModules(config.modules ?? [], slugs);
	const hookNames = new Set<string>();
	for (const { name, collections } of listHooks(config)) {
		// one hook may serve several collections, but a collection can't have two of a name
		for (const slug of collections) {
			if (hookNames.has(`${slug} ${name}`))
				throw new Error(`collection "${slug}": the hook name "${name}" is used twice`);
			hookNames.add(`${slug} ${name}`);
		}
	}
	checkEndpoints(
		listEndpoints(config).map((e) => e.endpoint),
		slugs,
	);
	checkForms(config);
	checkShop(config);
	if (config.admin) checkTheme(config.admin);
	const storage = config.media?.storage;
	if (storage) {
		if (storage.type !== 's3') throw new Error('media.storage.type must be "s3"');
		for (const name of ['bucket', 'accessKeyId', 'secretAccessKey'] as const) {
			if (!storage[name]) throw new Error(`media.storage.${name} is missing; read keys from environment variables`);
		}
		if (storage.endpoint !== undefined && !/^https?:\/\//.test(storage.endpoint))
			throw new Error('media.storage.endpoint must be a URL');
	}
	if (config.translation) checkTranslation(config.translation, localization);
	const automationNames = new Set<string>();
	for (const automation of config.automations ?? []) {
		const where = `automation "${automation.name}"`;
		if (automationNames.has(slugify(automation.name))) throw new Error(`${where} is defined twice`);
		automationNames.add(slugify(automation.name));
		const [issue] = checkAutomation(automation, config);
		if (issue) throw new Error(`${where}: ${issue}`);
	}
	for (const collection of config.collections) {
		eachFieldDeep(collection.fields, (field) => {
			if (field.type === 'relation' && collection.shared) {
				const target = config.collections.find((c) => c.slug === field.to);
				if (target && !target.shared) {
					throw new Error(
						`collection "${collection.slug}": relation "${field.name}" points to "${field.to}", which is per site, from a shared collection`,
					);
				}
			}
			if (field.type === 'relation' && !slugs.has(field.to)) {
				throw new Error(
					`collection "${collection.slug}": relation "${field.name}" points to unknown collection "${field.to}"`,
				);
			}
			if (field.type === 'relation' && config.collections.find((c) => c.slug === field.to)?.single) {
				throw new Error(
					`collection "${collection.slug}": relation "${field.name}" points to "${field.to}", which has a single entry`,
				);
			}
		});
	}
	const roleNames = new Set<string>([...builtInRoles, ...Object.keys(config.roles ?? {})]);
	if (config.admin?.links !== undefined) checkLinks(config.admin.links, roleNames);
	for (const collection of config.collections) {
		const workflow = collection.workflow;
		if (!workflow) continue;
		const where = `collection "${collection.slug}", workflow`;
		if (!workflow.stages?.length) throw new Error(`${where}: there must be at least one stage`);
		const names = new Set<string>();
		for (const stage of workflow.stages) {
			if (!slugPattern.test(stage.name)) throw new Error(`${where}: stage "${stage.name}" must match ${slugPattern}`);
			if (names.has(stage.name)) throw new Error(`${where}: stage "${stage.name}" is defined twice`);
			names.add(stage.name);
			const unknown = stage.roles?.find((role) => !roleNames.has(role));
			if (unknown !== undefined) throw new Error(`${where}: stage "${stage.name}" names unknown role "${unknown}"`);
		}
		if (workflow.publishAt !== undefined && !names.has(workflow.publishAt)) {
			throw new Error(`${where}: publishAt "${workflow.publishAt}" is not a stage`);
		}
	}
	for (const [name, role] of Object.entries(config.roles ?? {})) {
		const where = `role "${name}"`;
		if (!slugPattern.test(name)) throw new Error(`${where}: the name must match ${slugPattern}`);
		if ((builtInRoles as readonly string[]).includes(name)) throw new Error(`${where} is built in`);
		for (const site of role.sites ?? []) {
			if (!siteNames.has(site)) throw new Error(`${where}: unknown site "${site}"`);
		}
		for (const [slug, list] of Object.entries(role.collections ?? {})) {
			// the flags collection is added when the server starts, and a role must be able to name it to change flags
			const system = slug === flagsSlug && config.flags !== undefined;
			if (!slugs.has(slug) && !system) throw new Error(`${where}: unknown collection "${slug}"`);
			const bad = list.find((a) => !actions.includes(a));
			if (bad !== undefined)
				throw new Error(`${where}: unknown action "${bad}" for "${slug}"; use ${actions.join(', ')}`);
		}
	}
	return config;
}

/** Checks one level of fields, then the fields inside groups and arrays. */
function checkFields(where: string, fields: Field[], top: boolean, localization: boolean) {
	const names = new Set<string>();
	for (const field of fields) {
		if (!namePattern.test(field.name)) {
			throw new Error(`${where}: field name "${field.name}" must match ${namePattern}`);
		}
		// rows of an array get an id, so it is taken there too
		if (top ? reservedNames.has(field.name) : field.name === 'id') {
			throw new Error(`${where}: field name "${field.name}" is reserved`);
		}
		if (names.has(field.name)) throw new Error(`${where}: field "${field.name}" is defined twice`);
		names.add(field.name);
		const from = field.renamedFrom;
		if (
			from !== undefined &&
			(!top || !namePattern.test(from) || reservedNames.has(from) || fields.some((f) => f.name === from))
		) {
			throw new Error(
				`${where}: field "${field.name}": renamedFrom must be the old name of a top-level field, not one in use`,
			);
		}
		if (field.type === 'select' && field.options.length === 0) {
			throw new Error(`${where}: select field "${field.name}" has no options`);
		}
		if (field.type === 'upload' && field.mimeTypes?.some((t) => !/^[\w.+-]+\/([\w.+-]+|\*)$/.test(t))) {
			throw new Error(`${where}: upload field "${field.name}" has a bad mimeTypes entry`);
		}
		if (field.type === 'upload' && field.private !== undefined && typeof field.private !== 'boolean') {
			throw new Error(`${where}: upload field "${field.name}": private must be true or false`);
		}
		if (field.type === 'number' && (field.min ?? -Infinity) > (field.max ?? Infinity)) {
			throw new Error(`${where}: number field "${field.name}": min is above max`);
		}
		if ((field.type === 'array' || field.type === 'blocks') && (field.minRows ?? 0) > (field.maxRows ?? Infinity)) {
			throw new Error(`${where}: ${field.type} "${field.name}": minRows is above maxRows`);
		}
		if (field.type === 'money') {
			const at = `${where}: money field "${field.name}"`;
			if (field.localized) throw new Error(`${at} can't be localized; a price per language is not supported`);
			if (field.currency !== undefined && !isCurrencyCode(field.currency))
				throw new Error(`${at}: currency must be a code of three capital letters, such as EUR`);
			for (const key of ['min', 'max'] as const) {
				if (field[key] !== undefined && !Number.isSafeInteger(field[key]))
					throw new Error(`${at}: ${key} must be a whole number of the currency's smallest unit, such as cents`);
			}
			if (field.min !== undefined && field.max !== undefined && field.min > field.max)
				throw new Error(`${at}: min is above max`);
		}
		const many = (field.type === 'relation' || field.type === 'upload') && field.many;
		if (field.index && (!top || !indexTypes.has(field.type) || many || field.localized)) {
			throw new Error(`${where}: field "${field.name}" can't be indexed`);
		}
		if (field.unique && (!top || !uniqueTypes.has(field.type) || many)) {
			throw new Error(`${where}: field "${field.name}" can't be unique`);
		}
		if (field.localized) {
			if (!localization)
				throw new Error(`${where}: field "${field.name}" is localized, but the config has no localization`);
			if (!top) throw new Error(`${where}: field "${field.name}" can be localized only at the top level`);
		}
		if (field.type === 'slug' && !top) {
			throw new Error(`${where}: slug field "${field.name}" must be a top-level field`);
		}
		if (field.ai !== undefined && typeof field.ai !== 'boolean')
			throw new Error(`${where}: field "${field.name}": ai must be true or false`);
		if (field.access) {
			if (!top) throw new Error(`${where}: field "${field.name}" can have access rules only at the top level`);
			for (const [key, rule] of Object.entries(field.access)) {
				if (key !== 'read' && key !== 'update')
					throw new Error(`${where}: field "${field.name}" has unknown access rule "${key}"`);
				if (typeof rule !== 'function')
					throw new Error(`${where}: access.${key} of field "${field.name}" must be a function`);
			}
		}
		if (field.type === 'group' || field.type === 'array') {
			if (field.fields.length === 0) throw new Error(`${where}: ${field.type} "${field.name}" has no fields`);
			checkFields(`${where}, ${field.type} "${field.name}"`, field.fields, false, localization);
		}
		if (field.type === 'blocks') {
			if (field.blocks.length === 0) throw new Error(`${where}: blocks "${field.name}" has no block types`);
			const blockSlugs = new Set<string>();
			for (const block of field.blocks) {
				const at = `${where}, block "${block.slug}"`;
				if (!slugPattern.test(block.slug)) throw new Error(`${at}: the slug must match ${slugPattern}`);
				if (blockSlugs.has(block.slug)) throw new Error(`${at} is defined twice`);
				blockSlugs.add(block.slug);
				if (block.fields.some((f) => f.name === 'blockType'))
					throw new Error(`${at}: field name "blockType" is reserved`);
				// a block may have no fields, such as a divider
				checkFields(at, block.fields, false, localization);
			}
		}
	}
	for (const field of fields) {
		const on = field.condition?.field;
		if (on === undefined) continue;
		if (on === field.name || !names.has(on)) {
			throw new Error(`${where}: the condition of field "${field.name}" names "${on}", which isn't a field next to it`);
		}
		if (fields.find((f) => f.name === on)?.localized) {
			throw new Error(`${where}: the condition of field "${field.name}" names "${on}", which is localized`);
		}
	}
}

/** What `cms.schema.json` holds: collections as plain data. The admin's builder writes it. */
export type SchemaFile = { collections: object[] };

/** The code that a collection of `cms.schema.json` can't hold, given to `fromSchema`. */
export type CollectionCode = Pick<Collection, 'access' | 'hooks' | 'preview' | 'path'> & {
	/** By the name of a top-level field. */
	fields?: Record<string, Pick<Field, 'validate' | 'access'>>;
};

/**
 * The collections of `cms.schema.json` with your code added, to put in `defineConfig`:
 * `collections: [...fromSchema(schema, { posts: { hooks } }), users]`.
 */
export function fromSchema(schema: SchemaFile, code: Record<string, CollectionCode> = {}): Collection[] {
	const fail = (message: string): never => {
		throw new Error(`cms.schema.json: ${message}`);
	};
	if (!Array.isArray(schema?.collections)) fail('`collections` must be a list');
	// a copy, since defineConfig adds fields to what it is given
	const collections = structuredClone(schema.collections) as Collection[];
	const noCode = (where: string, value: object, keys: string[]) => {
		const found = keys.find((key) => key in value);
		if (found) fail(`${where}: "${found}" is code; move it to cms.config.ts`);
	};
	const checkData = (where: string, fields: Field[]) => {
		if (!Array.isArray(fields)) fail(`${where}: \`fields\` must be a list`);
		for (const field of fields) {
			const at = `${where}, field "${field.name}"`;
			noCode(at, field, ['validate', 'access']);
			if (field.type === 'group' || field.type === 'array') checkData(at, field.fields);
			if (field.type === 'blocks')
				for (const block of field.blocks ?? []) checkData(`${at}, block "${block.slug}"`, block.fields);
		}
	};
	for (const collection of collections) {
		const where = `collection "${collection.slug}"`;
		noCode(where, collection, ['hooks', 'preview', 'path']);
		const { read, ...rules } = collection.access ?? {};
		if (Object.keys(rules).length || (read !== undefined && read !== 'public')) {
			fail(`${where}: only \`access.read: "public"\` is data; move other rules to cms.config.ts`);
		}
		checkData(where, collection.fields);
	}
	for (const [slug, { fields = {}, access, ...rest }] of Object.entries(code)) {
		const collection =
			collections.find((c) => c.slug === slug) ?? fail(`there is no collection "${slug}" to add code to`);
		Object.assign(collection, rest);
		if (access) collection.access = { ...collection.access, ...access };
		for (const [name, extra] of Object.entries(fields)) {
			const field =
				collection.fields.find((f) => f.name === name) ??
				fail(`collection "${slug}" has no field "${name}" to add code to`);
			Object.assign(field, extra);
		}
	}
	return collections;
}

/**
 * A group for search engines and link previews: title, description, image, canonical URL and
 * `noindex`. A plain group, so `fields` can be added to or filtered.
 */
export function seoFields(options: { name?: string; label?: string } = {}): GroupField {
	return {
		name: options.name ?? 'seo',
		label: options.label ?? 'SEO',
		type: 'group',
		seo: true,
		fields: [
			{ name: 'title', label: 'Title', type: 'text' },
			{ name: 'description', label: 'Description', type: 'textarea' },
			{ name: 'image', label: 'Image', type: 'upload', mimeTypes: ['image/*'] },
			{ name: 'canonical', label: 'Canonical URL', type: 'url' },
			{ name: 'noindex', label: 'Hide from search engines', type: 'boolean' },
		],
	};
}

/** Calls `visit` for every field, including those inside groups and arrays. */
export function eachFieldDeep(fields: Field[], visit: (field: Field) => void) {
	for (const field of fields) {
		visit(field);
		if (field.type === 'group' || field.type === 'array') eachFieldDeep(field.fields, visit);
		if (field.type === 'blocks') for (const block of field.blocks) eachFieldDeep(block.fields, visit);
	}
}

/** Whether a field's condition holds for these sibling values. A field without one always applies. */
export function conditionMet(condition: Condition | undefined, siblings: Record<string, unknown>): boolean {
	if (!condition) return true;
	const value = siblings[condition.field];
	if ('equals' in condition) return value === condition.equals;
	if (condition.in) return condition.in.includes(value);
	return value != null && value !== '' && value !== false && !(Array.isArray(value) && value.length === 0);
}

/** A short random id for an array row. Not for security. */
export const rowId = () => Math.random().toString(36).slice(2, 10).padEnd(8, '0');

/**
 * The fields of one row of an array, or of one block by its `blockType`. Undefined for a block
 * of an unknown type.
 */
export function rowFields(field: ArrayField | BlocksField, row: Record<string, unknown>): Field[] | undefined {
	return field.type === 'array' ? field.fields : field.blocks.find((b) => b.slug === row.blockType)?.fields;
}

/** Gives every array row and block without an `id` one, at any depth. Changes `doc` in place. */
export function fillRowIds(fields: Field[], doc: Record<string, unknown>) {
	for (const field of fields) {
		const value = doc[field.name];
		if (field.type === 'group' && isPlainObject(value)) fillRowIds(field.fields, value);
		if ((field.type === 'array' || field.type === 'blocks') && Array.isArray(value)) {
			for (const row of value) {
				if (!isPlainObject(row)) continue;
				if (typeof row.id !== 'string' || row.id === '') row.id = rowId();
				const fields = rowFields(field, row);
				if (fields) fillRowIds(fields, row);
			}
		}
	}
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const unknownField = coded('Unknown field', { code: 'unknown_field' });
const notObject = coded('Must be an object', { code: 'not_object' });
const required = coded('Required', { code: 'required' });
const notText = coded('Must be text', { code: 'not_text' });

/** The field a slug field is made from. */
export function slugSource(collection: Collection, field: SlugField): string | undefined {
	return field.from ?? collection.useAsTitle;
}

/** Whether a field must be unique: slugs are unless they say otherwise. */
export const isUnique = (field: Field) => field.unique ?? field.type === 'slug';

// Bulgarian Cyrillic to Latin, as in the official streamlined system
const cyrillic: Record<string, string> = {
	а: 'a',
	б: 'b',
	в: 'v',
	г: 'g',
	д: 'd',
	е: 'e',
	ж: 'zh',
	з: 'z',
	и: 'i',
	й: 'y',
	к: 'k',
	л: 'l',
	м: 'm',
	н: 'n',
	о: 'o',
	п: 'p',
	р: 'r',
	с: 's',
	т: 't',
	у: 'u',
	ф: 'f',
	х: 'h',
	ц: 'ts',
	ч: 'ch',
	ш: 'sh',
	щ: 'sht',
	ъ: 'a',
	ь: 'y',
	ю: 'yu',
	я: 'ya',
};

/** What a word of a slug is made of; a mark, such as a vowel sign, only ever follows one of these. */
const slugLetter = '\\p{Ll}\\p{Lm}\\p{Lo}\\p{N}';
// accents go from Latin, Greek and Cyrillic letters; in other scripts a mark is part of the word
const droppedMarks = new RegExp(
	`(?<=[\\p{sc=Latn}\\p{sc=Grek}\\p{sc=Cyrl}])\\p{M}+|(?<![${slugLetter}\\p{M}])\\p{M}+`,
	'gu',
);
const notSlug = new RegExp(`[^${slugLetter}\\p{M}]+`, 'gu');

/**
 * A fixed bug put back on purpose, to measure whether qa-gard's flows notice it (`.qa-gard/measure.yml`).
 * Off unless the server is started with BRACE_SEEDED_BUG set to the bug's id; never set it anywhere else.
 */
export const seededBug = (id: string): boolean =>
	(globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.BRACE_SEEDED_BUG === id;

/**
 * `Hello, World!` → `hello-world`. Accents are dropped and Cyrillic becomes Latin; other
 * letters, such as Arabic or Hindi, are kept with their marks.
 */
export function slugify(text: string): string {
	return (
		text
			.toLowerCase()
			// before NFKD, which would split й into и and a mark
			.replace(/[а-я]/g, (ch) => cyrillic[ch] ?? ch)
			.normalize('NFKD')
			// NFKD makes capitals of its own: ™ becomes TM
			.toLowerCase()
			// an emoji's variation selector is a mark too
			.replace(/\p{Variation_Selector}/gu, '')
			.replace(seededBug('slug-marks-lost') ? /\p{M}+/gu : droppedMarks, '')
			.replace(notSlug, '-')
			.replace(/^-+|-+$/g, '')
			// puts が and 한 back together
			.normalize('NFC')
	);
}

const slugWord = `[${slugLetter}][${slugLetter}\\p{M}]*`;
const slugValue = new RegExp(`^${slugWord}(?:-${slugWord})*$`, 'u');
// the seeded bug: modifier letters such as ー and 々, which slugify keeps, are refused
const narrowWord = `[\\p{Ll}\\p{Lo}\\p{N}][\\p{Ll}\\p{Lo}\\p{N}\\p{M}]*`;
const narrowSlugValue = new RegExp(`^${narrowWord}(?:-${narrowWord})*$`, 'u');
const colorValue = /^#[0-9a-fA-F]{6}$/;

/**
 * Whether the day an ISO date starts with exists: `Date` reads 31 February as 3 March. Text of
 * another shape passes, for the format check to refuse.
 */
function isRealDay(value: string): boolean {
	const [year, month, day] = value.slice(0, 10).split('-').map(Number);
	const last = new Date(0);
	last.setUTCFullYear(year, month, 0);
	return !(day > last.getUTCDate());
}

function isWebUrl(text: string): boolean {
	try {
		const { protocol } = new URL(text);
		return protocol === 'http:' || protocol === 'https:';
	} catch {
		return false;
	}
}

/** A list of ids; an empty one is refused when the field is required. */
const notList = coded('Must be a list', { code: 'not_list' });

function manyIds(id: v.GenericSchema<string>, message: string, mustHaveOne: boolean): v.GenericSchema {
	const list = v.array(id, message);
	return mustHaveOne ? v.pipe(list, v.minLength(1, required)) : list;
}

/**
 * The schema of one value. With `conditional`, `required` is left to the object's check, which
 * knows whether the condition holds.
 */
function fieldSchema(field: Field, conditional = false): v.GenericSchema {
	switch (field.type) {
		case 'group':
			return objectSchema(field.fields);
		case 'array': {
			const actions: v.PipeItem<unknown[], unknown[], v.BaseIssue<unknown>>[] = [];
			const min = Math.max(field.minRows ?? 0, field.required && !conditional ? 1 : 0);
			if (min > 0)
				actions.push(v.minLength(min, min === 1 ? required : coded(`At least ${min} rows`, { code: 'min_rows', min })));
			if (field.maxRows !== undefined)
				actions.push(
					v.maxLength(field.maxRows, coded(`At most ${field.maxRows} rows`, { code: 'max_rows', max: field.maxRows })),
				);
			const row = objectSchema(field.fields, { id: v.optional(v.string()) });
			return v.pipe(v.array(row, notList), ...actions);
		}
		case 'blocks': {
			const actions: v.PipeItem<unknown[], unknown[], v.BaseIssue<unknown>>[] = [];
			const min = Math.max(field.minRows ?? 0, field.required && !conditional ? 1 : 0);
			if (min > 0)
				actions.push(
					v.minLength(min, min === 1 ? required : coded(`At least ${min} blocks`, { code: 'min_blocks', min })),
				);
			if (field.maxRows !== undefined)
				actions.push(
					v.maxLength(
						field.maxRows,
						coded(`At most ${field.maxRows} blocks`, { code: 'max_blocks', max: field.maxRows }),
					),
				);
			const kinds = field.blocks.map((block) =>
				objectSchema(block.fields, { id: v.optional(v.string()), blockType: v.literal(block.slug) }),
			);
			const slugs = field.blocks.map((b) => b.slug).join(', ');
			// variant picks the block's schema by its blockType; objectSchema may wrap an object in a
			// pipe, which variant handles but its types don't
			const block = v.variant(
				'blockType',
				kinds as never,
				coded(`Must be one of these blocks: ${slugs}`, { code: 'invalid_block', blocks: slugs }),
			) as unknown as v.GenericSchema;
			return v.pipe(v.array(block, notList), ...actions);
		}
		case 'text':
		case 'textarea': {
			const actions: v.PipeItem<string, string, v.BaseIssue<unknown>>[] = [];
			if (field.required && !conditional) actions.push(v.check((value) => !isMissing(field, value), required));
			if (field.type === 'text' && field.maxLength !== undefined) {
				actions.push(
					v.maxLength(
						field.maxLength,
						coded(`At most ${field.maxLength} characters`, { code: 'max_length', max: field.maxLength }),
					),
				);
			}
			return v.pipe(v.string(notText), ...actions);
		}
		case 'number': {
			const actions: v.PipeItem<number, number, v.BaseIssue<unknown>>[] = [];
			if (field.min !== undefined)
				actions.push(
					v.minValue(field.min, coded(`Must be at least ${field.min}`, { code: 'min_value', min: field.min })),
				);
			if (field.max !== undefined)
				actions.push(
					v.maxValue(field.max, coded(`Must be at most ${field.max}`, { code: 'max_value', max: field.max })),
				);
			// JSON turns 1e400 into Infinity, which would be stored as null
			return v.pipe(
				v.number(coded('Must be a number', { code: 'not_number' })),
				v.finite(coded('Must be a number', { code: 'not_number' })),
				...actions,
			);
		}
		case 'boolean':
			return v.boolean(coded('Must be true or false', { code: 'not_boolean' }));
		case 'money': {
			type Amount = { amount: number; currency: string };
			const notAmount = coded('Must be a whole number of the currency’s smallest unit, such as cents', {
				code: 'not_money_amount',
			});
			const notCurrency = coded('Must be a currency code of three capital letters, such as EUR', {
				code: 'invalid_currency',
			});
			const fixed = field.currency;
			const currency = fixed
				? v.literal(fixed, coded(`Must be ${fixed}`, { code: 'wrong_currency', currency: fixed }))
				: v.pipe(v.string(notCurrency), v.regex(currencyShape, notCurrency));
			const object = v.strictObject({
				amount: v.pipe(v.number(notAmount), v.safeInteger(notAmount)),
				currency,
			});
			// the limits are checked once the amount and the currency are both valid, and say the amount as money
			const limits = (['min', 'max'] as const).flatMap((kind) => {
				const limit = field[kind];
				if (limit === undefined) return [];
				const message = (issue: v.CheckIssue<Amount>) =>
					coded(
						`Must be at ${kind === 'min' ? 'least' : 'most'} ${formatMoney({ amount: limit, currency: issue.input.currency })}`,
						{
							code: `money_${kind}`,
							[kind]: limit,
							currency: issue.input.currency,
						},
					);
				const check = v.check(
					(value: Amount) => (kind === 'min' ? value.amount >= limit : value.amount <= limit),
					message,
				);
				return [v.forward(check, ['amount']) as unknown as v.PipeItem<Amount, Amount, v.BaseIssue<unknown>>];
			});
			return limits.length ? v.pipe(object, ...limits) : object;
		}
		case 'date': {
			const invalid = coded('Must be a date (YYYY-MM-DD)', { code: 'invalid_date' });
			return v.pipe(
				v.string(coded('Must be a date', { code: 'not_date' })),
				v.isoDate(invalid),
				v.check(isRealDay, invalid),
			);
		}
		case 'select': {
			const values = field.options.map((option) => option.value);
			return v.picklist(
				values,
				coded(`Must be one of: ${values.join(', ')}`, { code: 'invalid_option', options: values.join(', ') }),
			);
		}
		case 'relation':
			return field.many
				? manyIds(
						v.string(coded('Must be an entry id', { code: 'not_entry_id' })),
						coded('Must be a list of entry ids', { code: 'not_entry_ids' }),
						!!field.required && !conditional,
					)
				: v.string(coded('Must be an entry id', { code: 'not_entry_id' }));
		case 'richText': {
			const doc = v.pipe(
				v.unknown(),
				v.rawTransform(({ dataset, addIssue, NEVER }) => {
					const result = cleanRichText(dataset.value);
					if (result.ok) return result.value;
					addIssue({ message: coded(result.message, { code: 'invalid_rich_text', reason: result.message }) });
					return NEVER;
				}),
			);
			return field.required && !conditional
				? v.pipe(
						doc,
						v.check((value: RichTextNode) => !isMissing(field, value), required),
					)
				: doc;
		}
		case 'tags': {
			const max = field.maxLength ?? 100;
			const clean = (tags: string[]) => [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))];
			const list = v.pipe(
				v.array(
					v.pipe(v.string(notText), v.maxLength(max, coded(`At most ${max} characters`, { code: 'max_length', max }))),
					coded('Must be a list of tags', { code: 'not_tag_list' }),
				),
				v.transform(clean),
				v.maxLength(
					field.maxTags ?? 1000,
					coded(`At most ${field.maxTags ?? 1000} tags`, { code: 'max_tags', max: field.maxTags ?? 1000 }),
				),
			);
			return field.required && !conditional ? v.pipe(list, v.minLength(1, required)) : list;
		}
		case 'embed':
			// the API turns a link into this before validating
			return v.pipe(
				v.unknown(),
				v.rawTransform(({ dataset, addIssue, NEVER }) => {
					const embed = cleanEmbed(dataset.value);
					if (embed) return embed;
					addIssue({ message: coded('Must be an embed', { code: 'not_embed' }) });
					return NEVER;
				}),
			);
		case 'upload':
			return field.many
				? manyIds(
						v.string(coded('Must be a media id', { code: 'not_media_id' })),
						coded('Must be a list of media ids', { code: 'not_media_ids' }),
						!!field.required && !conditional,
					)
				: v.string(coded('Must be a media id', { code: 'not_media_id' }));
		case 'slug':
			return v.pipe(
				v.string(notText),
				v.regex(
					seededBug('slug-japanese-refused') ? narrowSlugValue : slugValue,
					coded('Only lowercase letters, digits and single dashes', { code: 'invalid_slug' }),
				),
			);
		case 'email':
			return v.pipe(v.string(notText), v.trim(), v.email(coded('Must be an email address', { code: 'invalid_email' })));
		case 'url':
			return v.pipe(
				v.string(notText),
				v.trim(),
				v.check(isWebUrl, coded('Must be a URL starting with http:// or https://', { code: 'invalid_url' })),
			);
		case 'json':
			// optional() lets an undefined key through, so a required value must be checked here
			return v.custom((value) => value !== undefined && value !== null, required);
		case 'color':
			return v.pipe(
				v.string(notText),
				v.regex(colorValue, coded('Must be a colour like #1a2b3c', { code: 'invalid_color' })),
				v.toLowerCase(),
			);
		case 'datetime': {
			const invalid = coded('Must be an ISO 8601 date and time', { code: 'invalid_datetime' });
			return v.pipe(
				v.string(coded('Must be a date and time', { code: 'not_datetime' })),
				v.isoTimestamp(invalid),
				v.check(isRealDay, invalid),
				v.transform((value) => new Date(value).toISOString()),
			);
		}
	}
}

/**
 * Runs the fields' own `validate` functions on a document that passed `validate()`, including
 * those inside groups and arrays. Each gets its value and the whole document.
 */
export async function validateCustom(collection: Collection, doc: Record<string, unknown>): Promise<Issues> {
	const issues: Issues = {};
	// the fields inside a group, array or blocks value
	const inside = async (field: Field, value: unknown, path: string) => {
		if (field.type === 'group' && isPlainObject(value)) await visit(field.fields, value, `${path}.`);
		if ((field.type === 'array' || field.type === 'blocks') && Array.isArray(value)) {
			for (const [i, row] of value.entries()) {
				const fields = isPlainObject(row) ? rowFields(field, row) : undefined;
				if (fields) await visit(fields, row, `${path}.${i}.`);
			}
		}
	};
	const visit = async (fields: Field[], values: Record<string, unknown>, prefix: string) => {
		for (const field of fields) {
			// a field that is hidden by its condition isn't validated, nor is what is inside it
			if (!conditionMet(field.condition, values)) continue;
			const value = values[field.name];
			const path = prefix + field.name;
			if (field.validate && field.localized && isPlainObject(value)) {
				// once per locale that has a value, with the issue on that locale's value
				for (const [code, localeValue] of Object.entries(value)) {
					if (isEmpty(localeValue)) continue;
					const result = await field.validate(localeValue, doc);
					if (typeof result === 'string') (issues[`${path}.${code}`] ??= []).push(result);
				}
			} else if (field.validate) {
				const result = await field.validate(value, doc);
				if (typeof result === 'string') (issues[path] ??= []).push(result);
			}
			// a localized group, array or blocks field holds a whole value per locale
			if (field.localized && isPlainObject(value)) {
				for (const [code, localeValue] of Object.entries(value)) await inside(field, localeValue, `${path}.${code}`);
			} else await inside(field, value, path);
		}
	};
	await visit(collection.fields, doc, '');
	return issues;
}

/** Empty for `required`: missing, null, an empty string, an empty list or a document without text. */
export const isEmpty = (value: unknown) =>
	value === undefined ||
	value === null ||
	value === '' ||
	(Array.isArray(value) && value.length === 0) ||
	(isPlainObject(value) && value.type === 'doc' && isRichTextEmpty(value as RichTextNode));

/**
 * Whether a required field lacks a value: as `isEmpty`, and a text of nothing but spaces. A value that has
 * more than spaces is stored as typed.
 */
function isMissing(field: Field, value: unknown): boolean {
	if ((field.type === 'text' || field.type === 'textarea') && typeof value === 'string') return value.trim() === '';
	if (field.type === 'richText' && isPlainObject(value) && value.type === 'doc')
		return isRichTextEmpty(value as RichTextNode, true);
	return isEmpty(value);
}

export type LocaleInfo = { locales: string[]; defaultLocale: string };

/** A localized field's value in the default locale; any other field's value as it is. */
const valueIn = (field: Field, value: unknown, locales: LocaleInfo | null) =>
	field.localized && locales ? (isPlainObject(value) ? value[locales.defaultLocale] : undefined) : value;

/**
 * The schema of a localized field: an object with a value per known locale. The values are not
 * required one by one; `required` means the default locale has one.
 */
function localizedSchema(field: Field, { locales, defaultLocale }: LocaleInfo, partial: boolean): v.GenericSchema {
	const inner = fieldSchema(field, true);
	const map = v.strictObject(Object.fromEntries(locales.map((code) => [code, v.optional(v.nullable(inner))])));
	if (partial || field.condition || !field.required) return v.optional(v.nullable(map));
	return v.pipe(
		map,
		v.forward(
			v.check((value: Record<string, unknown>) => !isMissing(field, value[defaultLocale]), required),
			[defaultLocale],
		) as unknown as v.PipeItem<Record<string, unknown>, Record<string, unknown>, v.BaseIssue<unknown>>,
	);
}

/**
 * The schema of an object of fields: unknown keys are rejected, null clears an optional field,
 * and a required field with a condition is checked once the other values are known.
 */
function objectSchema(
	fields: Field[],
	extra: Record<string, v.GenericSchema> = {},
	{ partial = false, locales = null as LocaleInfo | null } = {},
): v.GenericSchema {
	const entries: Record<string, v.GenericSchema> = { ...extra };
	for (const field of fields) {
		const conditional = field.condition !== undefined;
		if (field.localized && locales) {
			entries[field.name] = localizedSchema(field, locales, partial);
			continue;
		}
		const schema = fieldSchema(field, conditional);
		// a conditional group or array is settled below, once the condition can be judged
		if (partial || conditional) entries[field.name] = v.optional(v.nullable(schema));
		// a missing group or array is an empty one, so its own required fields still count
		else if (field.type === 'group') entries[field.name] = v.optional(schema, {});
		else if (field.type === 'array' || field.type === 'blocks') entries[field.name] = v.optional(schema, []);
		else entries[field.name] = field.required ? schema : v.optional(v.nullable(schema));
	}
	const checks = partial ? [] : fields.filter((f) => f.required && f.condition);
	const lists = partial
		? []
		: fields.filter((f) => f.condition && (f.type === 'group' || f.type === 'array' || f.type === 'blocks'));
	const strict = v.strictObject(entries);
	const object: v.GenericSchema = checks.length ? withChecks(strict, checks, locales) : strict;
	if (!lists.length) return object;
	// the schema keeps its entries, which `variant` reads to find the block
	const settled: v.GenericSchema = {
		...object,
		'~run': (dataset, config) => {
			dataset.value = settleConditional(lists, dataset.value, !!locales);
			return object['~run'](dataset, config);
		},
		'~standard': {
			...object['~standard'],
			validate: ((value: unknown) => settled['~run']({ value }, v.getGlobalConfig())) as never,
		},
	};
	return settled;
}

/**
 * Before the object is checked, a group, array or blocks field with a condition that holds gets
 * the empty value it would get without one, so its own required fields and `minRows` count. One
 * whose condition fails is left out when it is empty, so they don't.
 */
function settleConditional(lists: Field[], values: unknown, localized: boolean): unknown {
	if (!isPlainObject(values)) return values;
	let out = values;
	const set = (name: string, value: unknown) => {
		out = { ...out };
		if (value === undefined) delete out[name];
		else out[name] = value;
	};
	const blank = (value: unknown) =>
		(Array.isArray(value) && value.length === 0) || (isPlainObject(value) && Object.keys(value).length === 0);
	for (const field of lists) {
		const value = values[field.name];
		const perLocale = localized && field.localized && isPlainObject(value);
		if (conditionMet(field.condition, values)) {
			if (value == null && !(localized && field.localized)) set(field.name, field.type === 'group' ? {} : []);
		} else if (perLocale) {
			const kept = Object.entries(value).filter(([, each]) => !blank(each));
			set(field.name, kept.length === Object.keys(value).length ? value : Object.fromEntries(kept));
		} else if (blank(value)) set(field.name, undefined);
	}
	return out;
}

function withChecks(
	strict: v.StrictObjectSchema<v.ObjectEntries, undefined>,
	checks: Field[],
	locales: LocaleInfo | null,
): v.GenericSchema {
	return v.pipe(
		strict,
		// partialCheck runs once the two fields it reads are valid, even if others aren't, so these
		// errors come in the same round as the rest
		...checks.map(
			(field) =>
				// the paths are only known at runtime, which valibot's types can't follow
				v.forward(
					v.partialCheck(
						[[field.condition!.field], [field.name]],
						(values: Record<string, unknown>) =>
							!conditionMet(field.condition, values) || !isMissing(field, valueIn(field, values[field.name], locales)),
						required,
					),
					[field.name],
				) as unknown as v.PipeItem<Record<string, unknown>, Record<string, unknown>, v.BaseIssue<unknown>>,
		),
	);
}

/**
 * The schema of a whole document. With `partial`, every top-level field is optional, for
 * updates that send only the changed fields; a group or array that is sent is replaced whole.
 */
export function documentSchema(collection: Collection, { partial = false, locales = null as LocaleInfo | null } = {}) {
	return objectSchema(collection.fields, {}, { partial, locales });
}

export type Issues = Record<string, string[]>;

/** The code and parameters of each message of `Issues`, in the same order; null where the message has none. */
export type IssueDetails = Record<string, (IssueDetail | null)[]>;

/** The details of issues, or undefined when none of the messages has a code. */
export function detailsOf(issues: Issues): IssueDetails | undefined {
	// no prototype: a path comes from the request, and `constructor` or `__proto__` must be keys like any other
	const out: IssueDetails = Object.create(null);
	let any = false;
	for (const [path, messages] of Object.entries(issues)) {
		out[path] = messages.map((message) => issueDetail(message) ?? null);
		if (out[path].some(Boolean)) any = true;
	}
	return any ? out : undefined;
}

/** Validates a document and returns either the output or the messages per field. */
export function validate(
	collection: Collection,
	input: unknown,
	options?: { partial?: boolean; locales?: LocaleInfo | null },
): { ok: true; data: Record<string, unknown> } | { ok: false; issues: Issues } {
	const result = v.safeParse(documentSchema(collection, options), input);
	if (result.success) return { ok: true, data: result.output as Record<string, unknown> };
	const issues: Issues = Object.create(null);
	for (const issue of result.issues) {
		const key = v.getDotPath(issue) ?? '';
		let message = issue.message;
		// strictObject reports a missing key, an unknown key (expected "never") and a value that
		// isn't an object
		if (issue.type === 'strict_object') {
			message = issue.expected === 'never' ? unknownField : issue.input == null ? required : notObject;
		}
		// a type error on a missing value, like null for a required text, means it's required
		else if (issue.kind === 'schema' && issue.input == null) message = required;
		(issues[key] ??= []).push(message);
	}
	return { ok: false, issues };
}

/**
 * A document with each localized field flattened to one locale's value: the requested locale's,
 * or `fallback`'s when that is empty, or null. Other fields are kept as they are.
 */
export function localize(
	collection: Pick<Collection, 'fields'>,
	doc: Record<string, unknown>,
	locale: string,
	fallback: string | null,
): Record<string, unknown> {
	const out = { ...doc };
	for (const field of collection.fields) {
		if (!field.localized || !(field.name in doc)) continue;
		const value = doc[field.name];
		if (!isPlainObject(value)) continue;
		const own = value[locale];
		out[field.name] = !isEmpty(own) ? own : fallback !== null && !isEmpty(value[fallback]) ? value[fallback] : null;
	}
	return out;
}

/** The field's label, or its name as words: `publishedOn` → "Published on". */
export function fieldLabel(field: Field): string {
	if (field.label) return field.label;
	const words = field.name
		.replace(/_/g, ' ')
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.toLowerCase();
	return words.charAt(0).toUpperCase() + words.slice(1);
}

export function collectionLabel(collection: Collection, plural = true): string {
	const labels = collection.labels;
	return (plural ? labels?.plural : labels?.singular) ?? collection.slug;
}
