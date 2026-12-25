import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { MediaStorage } from '@brace-cms/schema';
import type { Media } from '@brace-cms/schema/client';
import { Controller, createToken, Delete, Get, inject, Patch, Post, Public, UseGuards } from 'hinojs';
import type { Context, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import * as v from 'valibot';
import { note } from './audit.ts';
import { allow, allowBy, chain, handles } from './engine.ts';
import { pageOf } from './limits.ts';
import { createStorage, StorageFailed } from './storage.ts';
import { ImageTooLarge, loadSharp, makeVariant, maxInputPixels, parseVariant, resizable } from './variants.ts';

type MediaRow = {
	id: string;
	filename: string;
	mime_type: string;
	size: number;
	width: number | null;
	height: number | null;
	alt: string | null;
	focal_x: number | null;
	focal_y: number | null;
	created_at: string;
	site: string | null;
	folder: string | null;
	tags: string | null;
	private: number;
};

export const defaultMaxSize = 20 * 1024 * 1024;

/** The longest side of the copy of an image the AI model is sent. */
export const aiImageSide = 1024;
/** The largest stored image sent as it is, when it can't be scaled down first. */
export const maxAiImageBytes = 2 * 1024 * 1024;
/** The image types the AI providers take. */
const aiImageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

const toMedia = (row: MediaRow): Media => ({
	id: row.id,
	filename: row.filename,
	mimeType: row.mime_type,
	size: row.size,
	width: row.width,
	height: row.height,
	alt: row.alt,
	focalX: row.focal_x,
	focalY: row.focal_y,
	url: `/uploads/${row.id}/${encodeURIComponent(row.filename)}`,
	createdAt: row.created_at,
	site: row.site,
	folder: row.folder,
	tags: row.tags ? (JSON.parse(row.tags) as string[]) : [],
	private: row.private === 1,
});

/** Types a browser may show in place. Everything else is sent as a download. */
const inlineTypes = /^(image\/(png|jpeg|gif|webp|avif|svg\+xml)|video\/(mp4|webm|ogg)|audio\/(mpeg|ogg|wav|webm))$/;

/** A filename safe on any disk and in a URL: letters, digits, `.`, `_` and `-`. */
export function safeFilename(name: string): string {
	const base = name.split(/[\\/]/).pop() ?? '';
	const clean = base
		.normalize('NFC')
		.replace(/\s+/g, '-')
		.replace(/[^\p{L}\p{N}._-]/gu, '')
		.replace(/^[.-]+/, '')
		.slice(-100);
	return clean || 'file';
}

/**
 * The real type and size of an image, read from its first bytes: PNG, GIF, JPEG, WebP, or SVG
 * (type only). Undefined when the bytes aren't one of those.
 */
export function imageInfo(
	bytes: Buffer,
): { mimeType: string; width: number | null; height: number | null } | undefined {
	if (bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47 && bytes.toString('ascii', 12, 16) === 'IHDR') {
		return { mimeType: 'image/png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
	}
	if (bytes.length >= 10 && bytes.toString('ascii', 0, 4) === 'GIF8') {
		return { mimeType: 'image/gif', width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
	}
	if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
		// walk the segments to a start-of-frame marker, skipping 0xFF fill bytes and standalone markers
		let at = 2;
		while (at < bytes.length) {
			while (at < bytes.length && bytes[at] === 0xff) at++;
			if (at >= bytes.length) break;
			const marker = bytes[at++];
			if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
			if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // standalone markers
			if (at + 2 > bytes.length) break;
			const segLen = bytes.readUInt16BE(at);
			if (segLen < 2 || at + segLen > bytes.length) break;
			if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
				if (segLen < 7) break;
				return { mimeType: 'image/jpeg', height: bytes.readUInt16BE(at + 3), width: bytes.readUInt16BE(at + 5) };
			}
			at += segLen;
		}
		return { mimeType: 'image/jpeg', width: null, height: null };
	}
	if (bytes.length >= 30 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
		const chunk = bytes.toString('ascii', 12, 16);
		if (chunk === 'VP8 ') {
			return {
				mimeType: 'image/webp',
				width: bytes.readUInt16LE(26) & 0x3fff,
				height: bytes.readUInt16LE(28) & 0x3fff,
			};
		}
		if (chunk === 'VP8L') {
			const bits = bytes.readUInt32LE(21);
			return { mimeType: 'image/webp', width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
		}
		if (chunk === 'VP8X') {
			return { mimeType: 'image/webp', width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
		}
		return { mimeType: 'image/webp', width: null, height: null };
	}
	const head = bytes.subarray(0, 1024).toString('utf8').trimStart();
	// one comment group, not `*`: `[\s\S]*?` runs over a `-->`, so one group takes a row of comments as well, and a
	// repeated one tried every way to divide the row (2^n) when no `<svg` followed
	if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)?(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head)) {
		return { mimeType: 'image/svg+xml', width: null, height: null };
	}
	return undefined;
}

/** Whether a type matches one of the patterns: `image/png`, or `image/*` for a whole family. */
export const typeAllowed = (mimeType: string, patterns: string[] | undefined) =>
	!patterns || patterns.some((p) => (p.endsWith('/*') ? mimeType.startsWith(p.slice(0, -1)) : mimeType === p));

/** One path of names, as `blog/2026`; slashes at the ends are dropped, and an empty text means no folder. */
const folder = v.pipe(
	v.string('Must be text'),
	v.transform((text) =>
		text
			.split('/')
			.map((part) => part.trim())
			.filter(Boolean)
			.join('/'),
	),
	v.regex(/^[\p{L}\p{N} _/-]{0,200}$/u, 'Letters, digits, spaces, "_", "-" and "/" between folders'),
);
const tags = v.pipe(
	v.array(v.pipe(v.string('Must be text'), v.trim(), v.maxLength(50, 'At most 50 characters')), 'Must be a list'),
	v.transform((list) => [...new Set(list.filter(Boolean))]),
	v.maxLength(20, 'At most 20 tags'),
);

const changes = v.strictObject({
	folder: v.optional(v.nullable(folder)),
	tags: v.optional(tags),
	alt: v.optional(v.nullable(v.pipe(v.string('Must be text'), v.trim(), v.maxLength(500, 'At most 500 characters')))),
	focalX: v.optional(v.nullable(v.pipe(v.number('Must be a number'), v.minValue(0), v.maxValue(1)))),
	focalY: v.optional(v.nullable(v.pipe(v.number('Must be a number'), v.minValue(0), v.maxValue(1)))),
	/** true shares the file with all sites; false makes a file of this site that was shared its own is refused. */
	shared: v.optional(v.boolean('Must be true or false')),
	/** true takes the file off its public address: it is then served only through signed links. */
	private: v.optional(v.boolean('Must be true or false')),
});

/**
 * Uploads: rows in the `media` table and files in `<uploadsDir>/<id>/<filename>`. The caller
 * checks who may read and write before these routes run.
 */
export function createMedia(
	db: DatabaseSync,
	{
		uploadsDir,
		maxSize = defaultMaxSize,
		siteOf,
		storage: storageConfig,
		storageFetch,
		usedBy,
		mayManage,
		now = Date.now,
		grant,
	}: {
		uploadsDir?: string;
		maxSize?: number;
		siteOf: (c: Context) => string | null;
		storage?: MediaStorage;
		storageFetch?: typeof fetch;
		/** The entries that hold the file, as far as the caller may see them, and how many hold it in all. A file in use isn't deleted. */
		usedBy?: (c: Context, id: string) => Promise<{ docs: unknown[]; total: number }>;
		/** Whether the caller may change media. Only they see private files in the library. */
		mayManage: (c: Context) => boolean;
		now?: () => number;
		/**
		 * Whether a link made for an order still opens the file: `gone` when the order doesn't give it (any more),
		 * `used_up` past the limit. `count` is false for a request that sends no file. Without it no such link works.
		 */
		grant?: (order: string, mediaId: string, count: boolean) => 'ok' | 'gone' | 'used_up';
	},
) {
	const dir = uploadsDir ?? (db.location() ? join(dirname(db.location()!), 'uploads') : undefined);
	const storage = createStorage(storageConfig, dir, storageFetch);
	// resizing needs a file on disk: from a bucket the original is fetched once, and variants are kept here
	const cacheDir = storage.remote
		? db.location()
			? join(dirname(db.location()!), 'cache')
			: join(tmpdir(), 'brace-cms-cache')
		: dir;
	const keyOf = (media: { id: string; filename: string }) => `${media.id}/${media.filename}`;
	const getRow = db.prepare('SELECT * FROM media WHERE id = ?');
	const insertRow = db.prepare(
		'INSERT INTO media (id, filename, mime_type, size, width, height, alt, created_at, site, folder, private) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
	);
	const deleteRow = db.prepare('DELETE FROM media WHERE id = ?');

	const find = (id: string) => {
		const row = getRow.get(id) as MediaRow | undefined;
		return row ? toMedia(row) : undefined;
	};

	/** The files with these ids, by id, a chunk of ids at a time to stay below SQLite's limit on variables. */
	const findMany = (ids: Iterable<string>) => {
		const all = [...new Set(ids)];
		const found = new Map<string, Media>();
		for (let at = 0; at < all.length; at += 500) {
			const chunk = all.slice(at, at + 500);
			const rows = db
				.prepare(`SELECT * FROM media WHERE id IN (${chunk.map(() => '?').join(', ')})`)
				.all(...chunk) as MediaRow[];
			for (const row of rows) found.set(row.id, toMedia(row));
		}
		return found;
	};

	// one secret per database, made on first use: it signs the links of private files, and without its row no link
	// made before works
	db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('media_secret', ?)").run(
		randomBytes(32).toString('base64url'),
	);
	const secret = (db.prepare("SELECT value FROM settings WHERE key = 'media_secret'").get() as { value: string }).value;
	const signature = (id: string, expires: number | string, order = '') =>
		createHmac('sha256', secret).update(`${id}\n${expires}\n${order}`).digest('base64url');

	/**
	 * The address a file opens at. A public file's own; for a private file a signed one for that file alone, which
	 * stops working at `expires` (seconds): by default between one and two hours from now, the same link for an hour.
	 * With `order`, the link also asks `grant` each time, so the order can take the file back.
	 */
	const link = (media: Media, { order, expires }: { order?: string; expires?: number } = {}) => {
		if (!media.private) return media.url;
		const until = expires ?? (Math.floor(now() / 3_600_000) + 2) * 3600;
		const forOrder = order ? `&order=${encodeURIComponent(order)}` : '';
		return `${media.url}?expires=${until}&sig=${signature(media.id, until, order)}${forOrder}`;
	};
	/** The file as those who may change media get it: a private one with an address that opens. */
	const withLink = (media: Media): Media => (media.private ? { ...media, url: link(media) } : media);

	/** The file, if the request's site may see it: its own files and the shared ones. */
	const visible = (c: Context, id: string) => {
		const media = find(id);
		return media && (media.site === null || media.site === siteOf(c)) ? media : undefined;
	};

	/** A database in memory has no folder for files. */
	const available: MiddlewareHandler = async (c, next) => {
		if (!dir) return c.json({ error: 'not_available', message: 'The database is in memory' }, 404);
		await next();
	};

	const getRoot = handles('/', (c) => {
		const limit = Math.min(Math.max(Number(c.req.query('limit')) || 40, 1), 100);
		const page = pageOf(c.req.query('page'));
		// the site's own files and the shared ones
		const where: string[] = ['(site IS NULL OR site = ?)'];
		const params: SQLInputValue[] = [siteOf(c)];
		const q = c.req.query('q')?.trim();
		if (q) {
			where.push(
				`(filename LIKE ? ESCAPE '\\' OR alt LIKE ? ESCAPE '\\' OR folder LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\')`,
			);
			const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
			params.push(like, like, like, like);
		}
		// `folder=blog` is that folder alone, `folder=blog/` with what is under it, `folder=` the files in none
		const inFolder = c.req.query('folder');
		if (inFolder === '') where.push('folder IS NULL');
		else if (inFolder?.endsWith('/')) {
			where.push('(folder = ? OR substr(folder, 1, ?) = ?)');
			params.push(inFolder.slice(0, -1), inFolder.length, inFolder);
		} else if (inFolder !== undefined) {
			where.push('folder = ?');
			params.push(inFolder);
		}
		const tag = c.req.query('tag');
		if (tag) {
			where.push('EXISTS (SELECT 1 FROM json_each(media.tags) WHERE value = ?)');
			params.push(tag);
		}
		const ids = c.req.query('ids')?.split(',').filter(Boolean).slice(0, 100);
		if (ids?.length) {
			where.push(`id IN (${ids.map(() => '?').join(', ')})`);
			params.push(...ids);
		}
		// a private file is in the library only for those who may change media; they may ask for one kind alone
		const privacy = c.req.query('private');
		if (!mayManage(c)) where.push('private = 0');
		else if (privacy === '1' || privacy === '0') where.push(`private = ${privacy}`);
		const type = c.req.query('type');
		if (type) {
			// image/* or image/png
			where.push(type.endsWith('/*') ? 'mime_type LIKE ?' : 'mime_type = ?');
			params.push(type.endsWith('/*') ? `${type.slice(0, -1)}%` : type);
		}
		const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
		const { total } = db.prepare(`SELECT count(*) AS total FROM media ${whereSql}`).get(...params) as { total: number };
		const rows = db
			.prepare(`SELECT * FROM media ${whereSql} ORDER BY created_at DESC, id LIMIT ? OFFSET ?`)
			.all(...params, limit, (page - 1) * limit) as unknown as MediaRow[];
		return c.json({ docs: rows.map((row) => withLink(toMedia(row))), total, page, limit });
	});

	/** The folders and the tags in use, with how many of the site's files have each. */
	const getFolders = handles('/folders', (c) =>
		c.json(
			db
				.prepare(
					`SELECT folder AS name, count(*) AS count FROM media
					 WHERE folder IS NOT NULL AND (site IS NULL OR site = ?) AND private <= ? GROUP BY folder ORDER BY folder`,
				)
				.all(siteOf(c), mayManage(c) ? 1 : 0),
		),
	);
	const getTags = handles('/tags', (c) =>
		c.json(
			db
				.prepare(
					`SELECT tag.value AS name, count(*) AS count FROM media, json_each(media.tags) AS tag
					 WHERE (site IS NULL OR site = ?) AND private <= ? GROUP BY tag.value ORDER BY tag.value`,
				)
				.all(siteOf(c), mayManage(c) ? 1 : 0),
		),
	);

	const getId = handles('/:id', (c) => {
		const media = visible(c, c.req.param('id'));
		if (!media || (media.private && !mayManage(c))) return c.json({ error: 'not_found' }, 404);
		return c.json(withLink(media));
	});

	const postRoot = chain(
		bodyLimit({
			// room for the multipart framing around the file
			maxSize: maxSize + 64 * 1024,
			onError: (c) => c.json({ error: 'too_large', maxSize }, 413),
		}),
		handles('/', async (c) => {
			const body = await c.req.parseBody();
			const file = body.file;
			if (!(file instanceof File)) return c.json({ error: 'invalid', issues: { file: ['Required'] } }, 400);
			if (file.size > maxSize) return c.json({ error: 'too_large', maxSize }, 413);
			const bytes = Buffer.from(await file.arrayBuffer());

			// the bytes decide what an image is, not the name or the browser's guess
			const image = imageInfo(bytes);
			const claimed = /^[\w.+-]+\/[\w.+-]+$/.test(file.type) ? file.type.toLowerCase() : 'application/octet-stream';
			if (!image && claimed.startsWith('image/')) {
				return c.json({ error: 'invalid', issues: { file: ['Not an image this server can read'] } }, 400);
			}
			if (image && image.mimeType !== 'image/svg+xml') {
				if (image.width === null || image.height === null || image.width <= 0 || image.height <= 0) {
					return c.json({ error: 'invalid', issues: { file: ['Not an image this server can read'] } }, 400);
				}
				if (image.width * image.height > maxInputPixels) {
					return c.json({ error: 'too_large', maxPixels: maxInputPixels }, 413);
				}
			}
			const alt = typeof body.alt === 'string' && body.alt.trim() ? body.alt.trim().slice(0, 500) : null;

			const into = v.safeParse(folder, typeof body.folder === 'string' ? body.folder : '');
			if (!into.success) return c.json({ error: 'invalid', issues: { folder: [into.issues[0].message] } }, 400);

			const id = randomUUID();
			const filename = safeFilename(file.name);
			try {
				await storage.put(`${id}/${filename}`, bytes, image?.mimeType ?? claimed);
			} catch (e) {
				if (e instanceof StorageFailed) return c.json({ error: 'storage_failed', message: e.message }, 502);
				throw e;
			}
			insertRow.run(
				id,
				filename,
				image?.mimeType ?? claimed,
				bytes.length,
				image?.width ?? null,
				image?.height ?? null,
				alt,
				new Date().toISOString(),
				// a file belongs to the site it is uploaded in, unless it is shared
				body.shared === '1' || body.shared === 'true' ? null : siteOf(c),
				into.output || null,
				body.private === '1' || body.private === 'true' ? 1 : 0,
			);
			note(c, { action: 'media.upload', collection: 'media', entryId: id, details: { filename } });
			return c.json(withLink(find(id)!), 201);
		}),
	);

	const patchId = handles('/:id', async (c) => {
		const media = visible(c, c.req.param('id'));
		if (!media) return c.json({ error: 'not_found' }, 404);
		const parsed = v.safeParse(changes, await c.req.json());
		if (!parsed.success) return c.json({ error: 'invalid', issues: v.flatten(parsed.issues).nested }, 400);
		// other sites may already use a shared file, so it can't be taken into one site
		if (parsed.output.shared === false && media.site === null && siteOf(c) !== null) {
			return c.json({ error: 'invalid', issues: { shared: ['Other sites may use a shared file'] } }, 400);
		}
		const { shared, ...rest } = parsed.output;
		const next = { ...media, ...rest };
		db.prepare(
			'UPDATE media SET alt = ?, focal_x = ?, focal_y = ?, site = ?, folder = ?, tags = ?, private = ? WHERE id = ?',
		).run(
			next.alt || null,
			next.focalX ?? null,
			next.focalY ?? null,
			shared === true ? null : media.site,
			next.folder || null,
			next.tags.length ? JSON.stringify(next.tags) : null,
			next.private ? 1 : 0,
			media.id,
		);
		if (cacheDir && (next.focalX !== media.focalX || next.focalY !== media.focalY))
			rmSync(join(cacheDir, media.id, 'variants'), { recursive: true, force: true });
		note(c, {
			action: 'media.update',
			collection: 'media',
			entryId: media.id,
			details: { filename: media.filename, fields: Object.keys(parsed.output) },
		});
		return c.json(withLink(find(media.id)!));
	});

	const deleteId = handles('/:id', async (c) => {
		const id = c.req.param('id');
		if (!visible(c, id)) return c.json({ error: 'not_found' }, 404);
		const used = await usedBy?.(c, id);
		if (used?.total) {
			return c.json(
				{
					error: 'referenced',
					message: `The file is used by ${used.total} ${used.total === 1 ? 'entry' : 'entries'}. Remove it from them first.`,
					...used,
				},
				409,
			);
		}
		const filename = find(id)?.filename;
		// the files first: when the bucket refuses, the file is still listed and can be deleted again
		try {
			await storage.remove(id);
		} catch (e) {
			if (e instanceof StorageFailed) return c.json({ error: 'storage_failed', message: e.message }, 502);
			throw e;
		}
		if (storage.remote && cacheDir) rmSync(join(cacheDir, id), { recursive: true, force: true });
		const { changes: removed } = deleteRow.run(id);
		if (!removed) return c.json({ error: 'not_found' }, 404);
		note(c, { action: 'media.delete', collection: 'media', entryId: id, details: { filename } });
		return c.body(null, 204);
	});

	const handlers = { getRoot, getFolders, getTags, getId, postRoot, patchId, deleteId };

	/** The original as a file on this machine, for resizing; null when there is none. */
	const localFile = async (media: { id: string; filename: string }) => {
		if (!storage.remote) {
			const file = join(dir!, media.id, media.filename);
			return existsSync(file) ? file : null;
		}
		const file = join(cacheDir!, media.id, 'original');
		if (existsSync(file)) return file;
		const body = await storage.get(keyOf(media));
		if (!body) return null;
		mkdirSync(dirname(file), { recursive: true });
		// written aside and renamed, so a request never reads half a file
		const partial = `${file}.${randomUUID()}.tmp`;
		try {
			await pipeline(Readable.fromWeb(body as never), createWriteStream(partial));
			renameSync(partial, file);
		} finally {
			rmSync(partial, { force: true });
		}
		return file;
	};

	/**
	 * A small copy of an image the request's site may see, for the AI model: at most `aiImageSide` pixels a side, as
	 * WebP, made like any variant (with its pixel limit and cache). Without sharp, or for a GIF, the stored file itself
	 * when the providers take its type and it is at most `maxAiImageBytes`. Never an SVG, which is a document.
	 */
	const imageForAi = async (
		c: Context,
		id: string,
	): Promise<
		| { media: Media; mimeType: string; bytes: Uint8Array }
		| {
				error: 'not_found' | 'ai_image_unsupported' | 'too_large' | 'storage_failed' | 'private_file';
				message?: string;
		  }
	> => {
		const media = (dir || storage.remote) && visible(c, id);
		if (!media) return { error: 'not_found' };
		// a private file stays on this server
		if (media.private) return { error: 'private_file', message: 'A private file is not sent to the AI provider' };
		const unsupported = (message: string) => ({ error: 'ai_image_unsupported' as const, message });
		if (!aiImageTypes.has(media.mimeType) && !resizable.has(media.mimeType))
			return unsupported('Only PNG, JPEG, GIF, WebP and AVIF images can be described');
		try {
			const sharp = resizable.has(media.mimeType) ? await loadSharp() : undefined;
			if (sharp) {
				const file = await localFile(media);
				if (!file) return { error: 'not_found' };
				const spec = { width: aiImageSide, height: aiImageSide, fit: 'inside', format: 'webp' } as const;
				let variant: Awaited<ReturnType<typeof makeVariant>>;
				try {
					variant = await makeVariant(sharp, { path: file, ...media }, spec, join(cacheDir!, media.id, 'variants'));
				} catch (e) {
					if (e instanceof ImageTooLarge || (e instanceof Error && /pixel limit/i.test(e.message)))
						return { error: 'too_large', message: `The image has more than ${maxInputPixels} pixels` };
					return unsupported('The image could not be read');
				}
				return {
					media,
					mimeType: 'image/webp',
					bytes: 'bytes' in variant ? variant.bytes : readFileSync(variant.path),
				};
			}
			if (!aiImageTypes.has(media.mimeType) || media.size > maxAiImageBytes)
				return unsupported(
					`Without sharp installed, only PNG, JPEG, GIF and WebP images of at most ${maxAiImageBytes / 1024 / 1024} MB can be described`,
				);
			const body = await storage.get(keyOf(media));
			if (!body) return { error: 'not_found' };
			const bytes = new Uint8Array(await new Response(body).arrayBuffer());
			// the bytes decide, as on upload, not the stored type or size
			if (bytes.length > maxAiImageBytes || imageInfo(Buffer.from(bytes))?.mimeType !== media.mimeType)
				return unsupported('The stored file is not the image it should be');
			return { media, mimeType: media.mimeType, bytes };
		} catch (e) {
			if (e instanceof StorageFailed) return { error: 'storage_failed', message: e.message };
			throw e;
		}
	};

	/**
	 * Serves a file at `/uploads/:id/:filename`: a public one to anyone, a private one to a request with the
	 * `expires` and `sig` of a link made for it (and `order`, when the link was made for one).
	 */
	const getIdFilename = handles('/:id/:filename', async (c) => {
		const media = find(c.req.param('id'));
		if ((!dir && !storage.remote) || !media || media.filename !== c.req.param('filename'))
			return c.json({ error: 'not_found' }, 404);
		if (media.private) {
			// before anything is read or resized: a variant needs the signature as much as the file does
			const expires = c.req.query('expires') ?? '';
			const sig = Buffer.from(c.req.query('sig')?.slice(0, 64) ?? '');
			const order = c.req.query('order');
			const wanted = Buffer.from(signature(media.id, expires, order));
			const signed =
				/^\d{1,12}$/.test(expires) &&
				Number(expires) * 1000 > now() &&
				(order === undefined || (order.length > 0 && order.length <= 100)) &&
				sig.length === wanted.length &&
				timingSafeEqual(sig, wanted);
			if (!signed) return c.json({ error: 'not_found' }, 404);
			if (order !== undefined) {
				// a HEAD sends no file, so it uses up nothing
				const granted = grant ? grant(order, media.id, c.req.method === 'GET') : 'gone';
				if (granted === 'used_up') return c.json({ error: 'used_up' }, 410);
				if (granted !== 'ok') return c.json({ error: 'not_found' }, 404);
			}
		}
		// an SVG is a document that can hold scripts: inline only for an <img> (or CSS) asking for it,
		// a download when it is opened on its own
		const svg = media.mimeType === 'image/svg+xml';
		const inline = inlineTypes.test(media.mimeType) && (!svg || c.req.header('sec-fetch-dest') === 'image');
		// a cover variant follows the focal point, which can be moved while its address stays
		const { w, h, fit } = c.req.query();
		const cover = !!w && !!h && fit !== 'inside';
		const lasting = cover ? 'public, max-age=86400' : 'public, max-age=31536000, immutable';
		const headers = (type: string, disposition = inline ? 'inline' : 'attachment') => ({
			...(svg ? { vary: 'Sec-Fetch-Dest' } : {}),
			'content-type': type,
			'content-disposition': `${disposition}; filename="${media.filename}"`,
			'x-content-type-options': 'nosniff',
			// an SVG opened on its own can't run scripts on this origin
			'content-security-policy':
				"default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self'; sandbox",
			...(media.private
				? // a private file is kept by no cache or search engine (and every answer is `referrer-policy: same-origin`)
					{ 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex' }
				: // a file and its other variants never change under their id and query
					{ 'cache-control': lasting }),
		});

		// ?w=&h=&fit=&format= on an image sharp can work with, when sharp is installed
		const spec = parseVariant(c.req.query());
		if (typeof spec === 'string') return c.json({ error: 'invalid', message: spec }, 400);
		const sharp = spec && resizable.has(media.mimeType) ? await loadSharp() : undefined;
		try {
			if (spec && sharp) {
				const file = await localFile(media);
				if (!file) return c.json({ error: 'not_found' }, 404);
				let variant: Awaited<ReturnType<typeof makeVariant>>;
				try {
					variant = await makeVariant(sharp, { path: file, ...media }, spec, join(cacheDir!, media.id, 'variants'));
				} catch (e) {
					if (e instanceof ImageTooLarge || (e instanceof Error && /pixel limit/i.test(e.message))) {
						return c.json({ error: 'too_large', maxPixels: maxInputPixels }, 413);
					}
					return c.json({ error: 'invalid_image' }, 422);
				}
				const type = `image/${spec.format ?? media.mimeType.split('/')[1]}`;
				if ('bytes' in variant) return c.body(new Uint8Array(variant.bytes), 200, headers(type, 'inline'));
				return c.body(Readable.toWeb(createReadStream(variant.path)) as ReadableStream, 200, headers(type, 'inline'));
			}

			const body = await storage.get(keyOf(media));
			if (!body) return c.json({ error: 'not_found' }, 404);
			return c.body(body, 200, {
				...headers(inline || svg ? media.mimeType : 'application/octet-stream'),
				'content-length': String(media.size),
			});
		} catch (e) {
			if (e instanceof StorageFailed) return c.json({ error: 'storage_failed', message: e.message }, 502);
			throw e;
		}
	});

	const serveHandlers = { getIdFilename };

	return { handlers, available, serveHandlers, find, findMany, imageForAi, link };
}

export const MEDIA = createToken<ReturnType<typeof createMedia>>('media');

@Controller('api/media')
@UseGuards(
	allow('mediaUsers'),
	allowBy(MEDIA, (media) => media.available),
)
export class MediaController {
	private handlers = inject(MEDIA).handlers;

	@Get()
	getRoot(_: unknown, c: Context) {
		return this.handlers.getRoot(c);
	}

	@Get('folders')
	getFolders(_: unknown, c: Context) {
		return this.handlers.getFolders(c);
	}

	@Get('tags')
	getTags(_: unknown, c: Context) {
		return this.handlers.getTags(c);
	}

	@Get(':id')
	getId(_: unknown, c: Context) {
		return this.handlers.getId(c);
	}

	@Post()
	postRoot(_: unknown, c: Context) {
		return this.handlers.postRoot(c);
	}

	@Patch(':id')
	patchId(_: unknown, c: Context) {
		return this.handlers.patchId(c);
	}

	@Delete(':id')
	deleteId(_: unknown, c: Context) {
		return this.handlers.deleteId(c);
	}
}

@Controller('uploads')
@Public()
export class UploadsController {
	private handlers = inject(MEDIA).serveHandlers;

	@Get(':id/:filename')
	getIdFilename(_: unknown, c: Context) {
		return this.handlers.getIdFilename(c);
	}
}
