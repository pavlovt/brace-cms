// `brace-cms import --from wordpress`: a WordPress export (WXR) turned into the file `importData`
// takes, with the images downloaded. A mapping file names the collections and fields to use.
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
	embedProvider,
	localeInfo,
	richTextToText,
	slugify,
	type Collection,
	type Config,
	type Field,
	type RichTextNode,
} from '@brace-cms/schema';
import { createEmbeds } from './embeds.ts';
import { defaultMaxSize, imageInfo, safeFilename } from './media.ts';
import { diskStorage, type Storage } from './storage.ts';
import { safeFetch, type SafeInit } from './safe-fetch.ts';
import { importData, type ExportedEntry, type ImportResult } from './transfer.ts';
import { decodeEntities, htmlToRichText } from './wordpress-html.ts';

type Item = {
	id: string;
	type: string;
	title: string;
	slug: string;
	content: string;
	excerpt: string;
	status: string;
	date: string | null;
	author: string;
	parent: string;
	url: string;
	categories: string[];
	tags: string[];
	meta: Record<string, string>;
};
type Term = { slug: string; name: string; parent: string; description: string };
type Author = { login: string; name: string; email: string };
export type Wxr = { items: Item[]; categories: Term[]; tags: Term[]; authors: Author[] };

export function readWxr(xml: string): Wxr {
	if (!/<rss[\s>]/.test(xml) || !xml.includes('wordpress.org/export'))
		throw new Error('this is not a WordPress export (WXR) file');
	// CDATA first, so that markup inside it isn't taken for the export's own
	const kept: string[] = [];
	const text = xml.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, data: string) => `\u0000${kept.push(data) - 1}\u0000`);
	const value = (raw: string) =>
		raw
			.split('\u0000')
			.map((part, i) => (i % 2 ? kept[Number(part)] : decodeEntities(part)))
			.join('');
	const blocks = (source: string, tag: string) =>
		[...source.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => m[1]);
	const get = (source: string, tag: string) => value(blocks(source, tag)[0]?.trim() ?? '');
	const items = blocks(text, 'item').map((item): Item => {
		const terms = [...item.matchAll(/<category ([^>]*)>/g)].map(([, attrs]) => ({
			domain: attrs.match(/domain="([^"]*)"/)?.[1],
			slug: value(attrs.match(/nicename="([^"]*)"/)?.[1] ?? ''),
		}));
		const date = get(item, 'wp:post_date_gmt');
		const local = get(item, 'wp:post_date');
		// drafts have a zero date in GMT
		const when = new Date(`${(date && !date.startsWith('0000') ? date : local).replace(' ', 'T')}Z`);
		return {
			id: get(item, 'wp:post_id'),
			type: get(item, 'wp:post_type'),
			title: get(item, 'title'),
			slug: get(item, 'wp:post_name'),
			content: get(item, 'content:encoded'),
			excerpt: get(item, 'excerpt:encoded'),
			status: get(item, 'wp:status'),
			date: Number.isNaN(when.getTime()) ? null : when.toISOString(),
			author: get(item, 'dc:creator'),
			parent: get(item, 'wp:post_parent'),
			url: get(item, 'wp:attachment_url'),
			categories: terms.filter((t) => t.domain === 'category').map((t) => t.slug),
			tags: terms.filter((t) => t.domain === 'post_tag').map((t) => t.slug),
			meta: Object.fromEntries(
				blocks(item, 'wp:postmeta').map((m) => [get(m, 'wp:meta_key'), get(m, 'wp:meta_value')]),
			),
		};
	});
	const term = (source: string, slug: string, name: string): Term => ({
		slug: get(source, slug),
		name: get(source, name),
		parent: get(source, 'wp:category_parent'),
		description: get(source, 'wp:category_description') || get(source, 'wp:tag_description'),
	});
	return {
		items,
		categories: blocks(text, 'wp:category').map((c) => term(c, 'wp:category_nicename', 'wp:cat_name')),
		tags: blocks(text, 'wp:tag').map((t) => term(t, 'wp:tag_slug', 'wp:tag_name')),
		authors: blocks(text, 'wp:author').map((a) => ({
			login: get(a, 'wp:author_login'),
			name: get(a, 'wp:author_display_name'),
			email: get(a, 'wp:author_email'),
		})),
	};
}

/** What each part of the export goes into: a collection, and which field gets which value. */
export type WordpressMapping = Partial<
	Record<'posts' | 'pages' | 'categories' | 'tags' | 'authors', { collection: string; fields: Record<string, string> }>
>;

const sources = {
	posts: ['title', 'slug', 'content', 'excerpt', 'date', 'author', 'categories', 'tags', 'image', 'parent'],
	pages: ['title', 'slug', 'content', 'excerpt', 'date', 'author', 'image', 'parent'],
	categories: ['name', 'slug', 'description', 'parent'],
	tags: ['name', 'slug', 'description'],
	authors: ['name', 'login', 'email'],
};

export type WordpressResult = ImportResult & {
	/** What couldn't be converted as it was, and where. */
	notes: string[];
	images: number;
};

export async function importWordpress(
	db: DatabaseSync,
	config: Config,
	xml: string,
	mapping: WordpressMapping,
	{
		uploadsDir,
		storage = diskStorage(uploadsDir),
		dryRun = false,
		fetchFn,
	}: {
		uploadsDir: string /** Where files go instead of `uploadsDir`. */;
		storage?: Storage;
		dryRun?: boolean;
		fetchFn?: typeof fetch;
	},
): Promise<WordpressResult> {
	const empty = { created: 0, updated: 0, notes: [] as string[], images: 0 };
	const bySlug = new Map(config.collections.map((c) => [c.slug, c]));
	const wrong: string[] = [];
	for (const [part, to] of Object.entries(mapping ?? {})) {
		const known = sources[part as keyof typeof sources];
		const collection = bySlug.get(to?.collection);
		if (!known) wrong.push(`mapping: unknown part "${part}"; use ${Object.keys(sources).join(', ')}`);
		else if (!collection || collection.single)
			wrong.push(`mapping ${part}: "${to?.collection}" is not a collection with entries`);
		else {
			for (const [source, field] of Object.entries(to.fields ?? {})) {
				if (!known.includes(source)) wrong.push(`mapping ${part}: unknown value "${source}"; use ${known.join(', ')}`);
				if (!collection.fields.some((f) => f.name === field))
					wrong.push(`mapping ${part}: "${to.collection}" has no field "${field}"`);
			}
		}
	}
	if (wrong.length) return { ...empty, problems: wrong };

	const wxr = readWxr(xml);
	const notes: string[] = [];
	const locale = localeInfo(config)?.defaultLocale;
	const mastodon = config.embeds?.mastodon ?? ['mastodon.social'];
	const allowPrivate = config.webhooks?.allowPrivate ?? false;
	const resolveEmbed = createEmbeds({ mastodon, fetchFn, allowPrivate });
	const maxSize = config.media?.maxSize ?? defaultMaxSize;
	// the file's image addresses are called like a webhook's: public ones only, unless allowPrivate
	const download =
		fetchFn ?? ((url: string, init: SafeInit) => safeFetch(url, { ...init, allowPrivate, maxBytes: maxSize }));
	const attachments = new Map(wxr.items.filter((i) => i.type === 'attachment').map((i) => [i.id, i]));
	/** Ids come from WordPress's, so running the import again updates instead of adding copies. */
	const idOf = (part: string, key: string) =>
		`wp-${part}-${/^\d+$/.test(key) ? key : createHash('sha256').update(key).digest('hex').slice(0, 12)}`;

	const media = new Map<string, { row: Record<string, unknown>; bytes: Buffer } | null>();
	/** Downloads an image once; the id of its media row, or null when it can't be had. */
	const image = async (src: string, alt: string, where: string): Promise<string | null> => {
		const id = idOf('media', src);
		if (!media.has(src)) {
			media.set(src, null);
			try {
				if (!/^https?:\/\//.test(src)) throw new Error('not a web address');
				const res = await download(src, { signal: AbortSignal.timeout(30_000) });
				if (!res.ok) {
					await res.body?.cancel(); // or the socket stays open until the timeout
					throw new Error(`the server answered ${res.status}`);
				}
				const bytes = Buffer.from(await res.arrayBuffer());
				if (bytes.length > maxSize) throw new Error('it is larger than media.maxSize');
				const info = imageInfo(bytes);
				if (!info) throw new Error('it is not an image');
				const filename = safeFilename(decodeURIComponent(new URL(src).pathname));
				const row = {
					id,
					filename,
					mime_type: info.mimeType,
					size: bytes.length,
					width: info.width,
					height: info.height,
					alt: alt.slice(0, 500) || null,
				};
				media.set(src, { row, bytes });
			} catch (e) {
				notes.push(`${where}: the image ${src} was not downloaded (${(e as Error).message})`);
			}
		}
		return media.get(src) ? id : null;
	};

	const embeds = new Map<string, Record<string, unknown> | null>();
	/** Fills in the embed nodes; one the provider won't describe becomes a link. */
	const lookUp = async (node: RichTextNode, where: string): Promise<RichTextNode> => {
		if (node.type === 'embed') {
			const url = String(node.attrs!.url);
			if (!embeds.has(url)) {
				const data: Record<string, unknown> = { embed: url };
				const issues = await resolveEmbed(
					{ slug: '', fields: [{ name: 'embed', type: 'embed' }] } as Collection,
					data,
					null,
				);
				embeds.set(url, Object.keys(issues).length ? null : (data.embed as Record<string, unknown>));
			}
			const found = embeds.get(url);
			if (found) return { type: 'embed', attrs: found };
			notes.push(`${where}: ${url} could not be looked up, so it is a link`);
			return {
				type: 'paragraph',
				content: [{ type: 'text', text: url, marks: [{ type: 'link', attrs: { href: url } }] }],
			};
		}
		if (!node.content) return node;
		const content = [];
		for (const child of node.content) content.push(await lookUp(child, where));
		return { ...node, content };
	};

	const richText = async (html: string, where: string) => {
		const { doc, images, problems } = htmlToRichText(html, (link) => embedProvider(link, mastodon) !== null);
		for (const problem of problems) notes.push(`${where}: ${problem}`);
		for (const { src, alt } of images) await image(src, alt, where);
		return lookUp(doc, where);
	};

	/** A value as the field takes it; undefined leaves the field out. */
	const convert = async (field: Field, source: string, value: unknown, where: string): Promise<unknown> => {
		if (value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length))
			return undefined;
		if (source === 'content' || source === 'excerpt' || source === 'description') {
			const doc = await richText(String(value), where);
			if (field.type === 'richText') return doc;
			return richTextToText(doc) || undefined;
		}
		if (field.type === 'date') return String(value).slice(0, 10);
		if (field.type === 'slug') return slugify(String(value)) || undefined;
		if ((field.type === 'relation' || field.type === 'upload') && Array.isArray(value)) {
			if (field.many) return value;
			if (value.length > 1)
				notes.push(`${where}: ${field.name} takes one, so only the first of ${value.length} is kept`);
			return value[0];
		}
		if (field.type === 'relation' || field.type === 'upload') return field.many ? [value] : value;
		if (field.type === 'tags') return Array.isArray(value) ? value : [value];
		return Array.isArray(value) ? value.join(', ') : value;
	};

	const entries: Partial<ExportedEntry>[] = [];
	const add = async (
		part: keyof typeof sources,
		id: string,
		values: Record<string, unknown>,
		where: string,
		extra: Partial<ExportedEntry> = {},
	) => {
		const to = mapping[part]!;
		const collection = bySlug.get(to.collection)!;
		const data: Record<string, unknown> = {};
		for (const [source, name] of Object.entries(to.fields)) {
			const field = collection.fields.find((f) => f.name === name)!;
			let value = values[source];
			// what a relation points to is an entry of this import; other fields take the names
			if (source === 'categories' || source === 'tags' || source === 'author') {
				const target = source === 'author' ? 'authors' : source;
				const keys = (Array.isArray(value) ? value : value ? [value] : []) as string[];
				if (field.type === 'relation') {
					if (mapping[target]?.collection !== field.to) {
						notes.push(`${where}: map ${target} to "${field.to}" to keep ${name}`);
						continue;
					}
					value = keys.map((key) => idOf(target, key));
				} else {
					const names = new Map(
						target === 'authors'
							? wxr.authors.map((a) => [a.login, a.name])
							: wxr[target as 'tags'].map((t) => [t.slug, t.name]),
					);
					value = keys.map((key) => names.get(key) ?? key);
				}
			}
			if (source === 'parent' && value) value = idOf(part, String(value));
			if (source === 'image' && value) {
				const attachment = attachments.get(String(value));
				const found =
					attachment &&
					(await image(attachment.url, attachment.meta._wp_attachment_image_alt || attachment.title, where));
				value = found || undefined;
			}
			const converted = await convert(field, source, value, where);
			if (converted !== undefined) data[name] = field.localized ? { [locale!]: converted } : converted;
		}
		entries.push({ collection: to.collection, id, data, ...extra });
	};

	const decoded = (slug: string) => {
		try {
			return decodeURIComponent(slug);
		} catch {
			return slug;
		}
	};
	if (mapping.authors) {
		for (const a of wxr.authors)
			await add('authors', idOf('authors', a.login), { ...a }, `author ${a.login}`, { published: true as never });
	}
	for (const part of ['categories', 'tags'] as const) {
		if (!mapping[part]) continue;
		const known = new Set(wxr[part].map((t) => t.slug));
		for (const t of wxr[part]) {
			const values = { ...t, slug: decoded(t.slug), parent: known.has(t.parent) ? t.parent : '' };
			await add(part, idOf(part, t.slug), values, `${part} ${t.slug}`, { published: true as never });
		}
	}
	for (const [part, type] of [
		['posts', 'post'],
		['pages', 'page'],
	] as const) {
		if (!mapping[part]) continue;
		const wanted = wxr.items.filter((i) => i.type === type && !['trash', 'auto-draft', 'inherit'].includes(i.status));
		const ids = new Set(wanted.map((i) => i.id));
		for (const item of wanted) {
			const where = `${type} ${item.id} "${item.title}"`;
			const values = {
				...item,
				slug: decoded(item.slug),
				image: item.meta._thumbnail_id,
				parent: ids.has(item.parent) ? item.parent : '',
			};
			// private, pending and scheduled posts come in as drafts
			if (item.status !== 'publish' && item.status !== 'draft')
				notes.push(`${where}: its status "${item.status}" became draft`);
			await add(part, idOf(part, item.id), values, where, {
				...(item.status === 'publish' ? { published: true as never, publishedAt: item.date } : {}),
				...(item.date ? { createdAt: item.date, updatedAt: item.date } : {}),
			});
		}
	}
	const skipped = new Map<string, number>();
	for (const item of wxr.items) {
		if (!['post', 'page', 'attachment'].includes(item.type)) skipped.set(item.type, (skipped.get(item.type) ?? 0) + 1);
	}
	for (const [type, count] of skipped) notes.push(`${count} items of the type "${type}" are not imported`);

	const images = [...media.values()].filter((m) => m !== null);
	const file = { format: 'brace-cms', version: 1, entries, media: images.map((m) => m.row) };
	// check everything first, so no file is written for an import that is refused
	const checked = importData(db, config, file, { dryRun: true });
	if (dryRun || checked.problems.length) return { ...checked, notes, images: images.length };
	for (const { row, bytes } of images) {
		await storage.put(`${row.id}/${row.filename}`, bytes, String(row.mime_type ?? 'application/octet-stream'));
	}
	return { ...importData(db, config, file), notes, images: images.length };
}
