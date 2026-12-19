// The typed client, published as @brace-cms/cms/client. It runs in browsers and on servers, so it
// imports nothing at runtime.
import type { Embed } from './embed.ts';
import type { IssueDetail } from './issue-detail.ts';
import type { RichTextNode } from './richtext.ts';

export type { Embed, RichTextNode };

/** A file from the media library, as an upload is filled in with `depth`. `url` is relative to the server. */
export type Media = {
	id: string;
	filename: string;
	mimeType: string;
	size: number;
	width: number | null;
	height: number | null;
	alt: string | null;
	/** Where the subject of an image is, from 0 to 1 across and down; null for the centre. */
	focalX: number | null;
	focalY: number | null;
	url: string;
	createdAt: string;
	/** The site the file belongs to; null when it is shared by all sites, and without `sites`. */
	site: string | null;
	/** A label such as `blog/2026`, which doesn't change the file's URL; null for none. */
	folder: string | null;
	tags: string[];
	/**
	 * A private file is not served at its plain address: `url` then carries a signature that stops working after an
	 * hour or two, and only signed-in callers are given one.
	 */
	private: boolean;
};

export type Depth = 0 | 1 | 2 | 3;
/** One level less, for the entries that a filled-in relation relates to. */
export type Less<D extends Depth> = [0, 0, 1, 2][D];
/** A relation: the id, or with `depth` the entry. It stays an id when you can't read the collection. */
export type Relation<T, D extends Depth> = D extends 0 ? string : T | string | null;
/** An upload: the id, or with `depth` the file. */
export type Upload<D extends Depth> = D extends 0 ? string : Media | null;

// the conditions each kind of field takes, as the API allows them
type Equality<T> = { eq?: T; ne?: T; in?: readonly T[]; nin?: readonly T[]; exists?: boolean };
type Ordered<T> = Equality<T> & { lt?: T; lte?: T; gt?: T; gte?: T };
export type TextFilter = Equality<string> & { contains?: string };
export type SelectFilter<T extends string> = Equality<T>;
export type NumberFilter = Ordered<number>;
export type DateFilter = Ordered<string>;
export type DatetimeFilter = Ordered<string | Date>;
export type BooleanFilter = { eq?: boolean; ne?: boolean; exists?: boolean };
export type IdFilter = Equality<string>;
export type IdsFilter = { contains?: string; in?: readonly string[]; nin?: readonly string[]; exists?: boolean };
export type ExistsFilter = { exists?: boolean };

/** What `brace-cms types` writes as `Schema`. */
export type SchemaShape = {
	locale: string;
	site: string;
	collections: Record<
		string,
		{ single: boolean; doc: Record<Depth, object>; stage: string; sort: string; where: object }
	>;
	/** The config's feature flags and the type of each one's value; written by `brace-cms types` when the config has `flags`. */
	flags?: Record<string, unknown>;
};

type Slug<S extends SchemaShape> = keyof S['collections'] & string;
type Of<S extends SchemaShape, K extends Slug<S>> = S['collections'][K];
/** What a draft has besides the published keys; `stage` only with a workflow. */
type DraftKeys<Stage> = {
	status: 'draft' | 'published' | 'changed';
	publishedAt: string | null;
	createdBy: string | null;
} & ([Stage] extends [never] ? unknown : { stage: Stage });
/** An entry as the API returns it. */
export type Entry<
	S extends SchemaShape,
	K extends Slug<S>,
	D extends Depth = 0,
	Draft extends boolean = false,
> = Draft extends true ? Omit<Of<S, K>['doc'][D], 'publishedAt'> & DraftKeys<Of<S, K>['stage']> : Of<S, K>['doc'][D];

/** The keys `select` can name. */
type Keys<S extends SchemaShape, K extends Slug<S>, D extends Depth, Draft extends boolean> = readonly (keyof Entry<
	S,
	K,
	D,
	Draft
> &
	string)[];
type Picked<T, Sel extends readonly string[]> = Sel extends readonly []
	? T
	: Pick<T, Extract<'id' | Sel[number], keyof T>>;

export type ReadOptions<S extends SchemaShape, D extends Depth, Draft extends boolean, Sel> = {
	/** How deep relations and uploads are filled in. */
	depth?: D;
	/** Read drafts, which takes a token that may. */
	draft?: Draft;
	/** Only these fields, and the id. */
	select?: Sel;
	locale?: S['locale'];
	site?: S['site'];
};

export type ListOptions<
	S extends SchemaShape,
	K extends Slug<S>,
	D extends Depth,
	Draft extends boolean,
	Sel,
> = ReadOptions<S, D, Draft, Sel> & {
	where?: Of<S, K>['where'];
	/** A field name, with `-` in front for descending. */
	sort?: Of<S, K>['sort'] | `-${Of<S, K>['sort']}`;
	limit?: number;
	page?: number;
	/** Continues after the `next` of an earlier list: the same sort and filters, but page 5,000 costs what page 1 does. Not with `page`. */
	after?: string;
	/** `false` leaves out the count of all matches, which reads every one of them: `total` is then null. */
	total?: boolean;
	/** Part of the title. */
	q?: string;
	/**
	 * Full-text search: every word of three or more characters, in text, textarea and rich text.
	 * Best matches first unless `sort` is given.
	 */
	search?: string;
};

export type ListResult<T> = {
	docs: T[];
	/** Null when the list was asked for with `total: false`. */
	total: number | null;
	page: number;
	limit: number;
	/** Pass it as `after` for the next entries; null at the end. */
	next: string | null;
};

export interface CollectionClient<S extends SchemaShape, K extends Slug<S>> {
	list<D extends Depth = 0, Draft extends boolean = false, const Sel extends Keys<S, K, D, Draft> = []>(
		options?: ListOptions<S, K, D, Draft, Sel>,
	): Promise<ListResult<Picked<Entry<S, K, D, Draft>, Sel>>>;
	/** The entry, or null when there is none to read. */
	get<D extends Depth = 0, Draft extends boolean = false, const Sel extends Keys<S, K, D, Draft> = []>(
		id: string,
		options?: ReadOptions<S, D, Draft, Sel>,
	): Promise<Picked<Entry<S, K, D, Draft>, Sel> | null>;
}

export interface SingleClient<S extends SchemaShape, K extends Slug<S>> {
	/** The singleton's entry, or null before it has one to read. */
	get<D extends Depth = 0, Draft extends boolean = false, const Sel extends Keys<S, K, D, Draft> = []>(
		options?: ReadOptions<S, D, Draft, Sel>,
	): Promise<Picked<Entry<S, K, D, Draft>, Sel> | null>;
}

/**
 * What `GET /api/flags` returns, by flag. A flag the caller may not read, or that has no value, is missing, so
 * each key of the shape is optional; a key the shape doesn't name is `unknown`.
 */
export type FlagValues<S extends SchemaShape> = {
	[K in keyof NonNullable<S['flags']>]?: NonNullable<S['flags']>[K];
} & {
	[key: string]: unknown;
};

export type FlagsOptions<S extends SchemaShape> = {
	site?: S['site'];
	locale?: S['locale'];
	signal?: AbortSignal;
	/** More request headers; the client's own `authorization` wins. */
	headers?: Record<string, string>;
};

export type Client<S extends SchemaShape> = {
	[K in Slug<S>]: Of<S, K>['single'] extends true ? SingleClient<S, K> : CollectionClient<S, K>;
} & {
	/** The feature flags, from `GET /api/flags`. A collection can't be called `readFlags`. */
	readFlags(options?: FlagsOptions<S>): Promise<FlagValues<S>>;
};

export type ClientOptions<S extends SchemaShape> = {
	/** Where the CMS is, such as `https://cms.example.com`. */
	url: string;
	/** An API key or preview token; without one, only public collections can be read. */
	token?: string;
	/** The site and language to read, unless a call names its own. */
	site?: S['site'];
	locale?: S['locale'];
	/** Used instead of the global `fetch`, such as SvelteKit's in a `load`. */
	fetch?: (url: string, init?: RequestInit) => Promise<Response>;
};

/** An answer from the API that wasn't the data asked for. */
export class CmsError extends Error {
	status: number;
	/** Such as `unauthorized`, `forbidden` or `invalid`. */
	error: string;
	issues: Record<string, string[]> | null;
	/** For each message of `issues`, in the same order: its code and parameters, or null when it has none. */
	details: Record<string, (IssueDetail | null)[]> | null;

	constructor(
		status: number,
		body: {
			error?: unknown;
			issues?: Record<string, string[]>;
			details?: Record<string, (IssueDetail | null)[]>;
		} | null,
	) {
		const error = typeof body?.error === 'string' ? body.error : 'http_error';
		super(`brace-cms: ${status} ${error}${body?.issues ? ` ${JSON.stringify(body.issues)}` : ''}`);
		this.name = 'CmsError';
		this.status = status;
		this.error = error;
		this.issues = body?.issues ?? null;
		this.details = body?.details ?? null;
	}
}

type Options = {
	depth?: number;
	draft?: boolean;
	select?: readonly string[];
	locale?: string;
	site?: string;
	where?: object;
	sort?: string;
	limit?: number;
	page?: number;
	after?: string;
	total?: boolean;
	q?: string;
	search?: string;
};

/**
 * A client for the content API, typed by the `Schema` that `brace-cms types` writes.
 *
 * ```ts
 * import { createClient } from '@brace-cms/cms/client';
 * import type { Schema } from './cms-types';
 * const cms = createClient<Schema>({ url: 'https://cms.example.com' });
 * const { docs } = await cms.posts.list({ where: { category: { eq: 'news' } }, depth: 1 });
 * ```
 */
export function createClient<S extends SchemaShape>(options: ClientOptions<S>): Client<S> {
	const base = options.url.replace(/\/+$/, '');

	const queryOf = (o: Options) => {
		const query = new URLSearchParams();
		const set = (key: string, value: unknown) => {
			if (value !== undefined) query.set(key, String(value));
		};
		const text = (value: unknown) => (value instanceof Date ? value.toISOString() : String(value));
		for (const [field, conditions] of Object.entries(o.where ?? {})) {
			for (const [op, value] of Object.entries((conditions ?? {}) as Record<string, unknown>)) {
				if (value === undefined) continue;
				const list = Array.isArray(value) ? value.map(text) : undefined;
				// the API splits a list at its commas
				if (list?.some((item) => item.includes(',')))
					throw new Error(`brace-cms: a value of where.${field}.${op} has a comma`);
				set(`where[${field}][${op}]`, list ? list.join(',') : text(value));
			}
		}
		set('depth', o.depth);
		set('select', o.select?.length ? o.select.join(',') : undefined);
		set('draft', o.draft ? 1 : undefined);
		set('locale', o.locale ?? options.locale);
		set('site', o.site ?? options.site);
		set('sort', o.sort);
		set('limit', o.limit);
		set('page', o.page);
		set('after', o.after);
		if (o.total === false) set('total', 0);
		set('q', o.q);
		set('search', o.search);
		return query.toString();
	};

	/** With `single`, a missing entry is null rather than an error. */
	const read = async (slug: string, id: string | undefined, o: Options, single: boolean) => {
		const path = `${base}/api/${encodeURIComponent(slug)}${id === undefined ? '' : `/${encodeURIComponent(id)}`}`;
		const query = queryOf(o);
		// not `options.fetch(...)`: the browser's own fetch refuses to run as a method of another object
		const send = options.fetch ?? fetch;
		const res = await send(query ? `${path}?${query}` : path, {
			headers: options.token ? { authorization: `Bearer ${options.token}` } : {},
		});
		const body = await res.json().catch(() => null);
		if (res.ok) return body;
		if (single && res.status === 404 && body?.error === 'not_found') return null;
		throw new CmsError(res.status, body);
	};

	const readFlags = async (o: FlagsOptions<SchemaShape> = {}) => {
		const query = new URLSearchParams();
		const locale = o.locale ?? options.locale;
		const site = o.site ?? options.site;
		if (locale !== undefined) query.set('locale', locale);
		if (site !== undefined) query.set('site', site);
		const send = options.fetch ?? fetch;
		const res = await send(`${base}/api/flags${query.size ? `?${query}` : ''}`, {
			headers: { ...o.headers, ...(options.token ? { authorization: `Bearer ${options.token}` } : {}) },
			...(o.signal ? { signal: o.signal } : {}),
		});
		const body = await res.json().catch(() => null);
		if (res.ok && body && typeof body.flags === 'object' && body.flags !== null) return body.flags;
		throw new CmsError(res.status, body);
	};

	return new Proxy({} as Client<S>, {
		get: (_, slug) => {
			// `then`, so that awaiting the client itself doesn't call it
			if (typeof slug !== 'string' || slug === 'then') return undefined;
			if (slug === 'readFlags') return readFlags;
			return {
				list: async (o: Options = {}) => read(slug, undefined, o, false),
				// a collection's get takes an id first, a singleton's only options
				get: async (first?: string | Options, o: Options = {}) =>
					typeof first === 'string' ? read(slug, first, o, true) : read(slug, undefined, first ?? {}, true),
			};
		},
	});
}
