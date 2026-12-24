// The content-type builder: reads and writes cms.schema.json, which cms.config.ts imports. Only
// mounted under `brace-cms dev`, which restarts the server after the file changes.
import { allow, handles } from './engine.ts';
import { Controller, createToken, inject, UseGuards, Get, Post, Put } from 'hinojs';
import { createHash } from 'node:crypto';
import {
	accessSync,
	constants,
	existsSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Context } from 'hono';
import {
	defineConfig,
	fromSchema,
	localeInfo,
	validate,
	withSystemCollections,
	type Collection,
	type CollectionCode,
	type Config,
	type Field,
	type FieldType,
} from '@brace-cms/schema';
import { note } from './audit.ts';
import { backup } from './backup.ts';
import { openDb, syncLocalizedFields, syncSites, syncUniqueIndexes } from './db.ts';
import { syncOrder } from './order.ts';
import { applyRenames } from './renames.ts';

/** A collection as the file has it: plain data. */
type FileCollection = { slug: string; fields: Field[] } & Record<string, unknown>;
type SchemaText = { collections: FileCollection[] } & Record<string, unknown>;
/** `{ [collection]: { [new name]: old name } }` */
type Renames = Record<string, Record<string, string>>;
/** A field whose stored values go: `path` leads to it through groups, arrays and blocks. */
type Removal = { collection: string; path: { name: string; block?: string }[] };

// a record, so that a new field type can't be forgotten here
const fieldTypes: Record<FieldType, true> = {
	text: true,
	textarea: true,
	number: true,
	boolean: true,
	money: true,
	date: true,
	datetime: true,
	select: true,
	relation: true,
	slug: true,
	email: true,
	url: true,
	json: true,
	color: true,
	upload: true,
	tags: true,
	embed: true,
	richText: true,
	group: true,
	array: true,
	blocks: true,
};

class Refused extends Error {
	constructor(
		readonly status: 400 | 409,
		readonly code: string,
		message: string,
		readonly details: object = {},
	) {
		super(message);
	}
}

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
const invalid = (message: string) => new Refused(400, 'invalid', message, { issues: { collections: [message] } });

/** What defineConfig takes for granted, since a TypeScript config is type checked. */
function checkShape(collections: unknown): asserts collections is FileCollection[] {
	const fields = (where: string, list: unknown) => {
		if (!Array.isArray(list)) throw invalid(`${where}: fields must be a list`);
		for (const field of list) {
			if (!isObject(field) || typeof field.name !== 'string') throw invalid(`${where}: every field needs a name`);
			const at = `${where}, field "${field.name}"`;
			if (typeof field.type !== 'string' || !Object.hasOwn(fieldTypes, field.type))
				throw invalid(`${at}: unknown type`);
			if (field.type === 'relation' && typeof field.to !== 'string')
				throw invalid(`${at}: a relation needs a collection`);
			if (
				field.type === 'select' &&
				!(Array.isArray(field.options) && field.options.every((o) => isObject(o) && typeof o.value === 'string'))
			) {
				throw invalid(`${at}: a select needs options`);
			}
			if (field.type === 'group' || field.type === 'array') fields(at, field.fields);
			if (field.type === 'blocks') {
				if (!Array.isArray(field.blocks)) throw invalid(`${at}: blocks needs block types`);
				for (const block of field.blocks) {
					if (!isObject(block) || typeof block.slug !== 'string') throw invalid(`${at}: every block type needs a slug`);
					fields(`${at}, block "${block.slug}"`, block.fields);
				}
			}
		}
	};
	if (!Array.isArray(collections)) throw invalid('collections must be a list');
	for (const collection of collections) {
		if (!isObject(collection) || typeof collection.slug !== 'string') throw invalid('every collection needs a slug');
		fields(`collection "${collection.slug}"`, collection.fields);
	}
}

/** The code the running config adds to a collection of the file. */
function codeOf(collection: Collection): CollectionCode {
	const code: CollectionCode = {};
	if (collection.hooks) code.hooks = collection.hooks;
	if (typeof collection.preview === 'function') code.preview = collection.preview;
	if (collection.path) code.path = collection.path;
	const access = Object.entries(collection.access ?? {}).filter(([, rule]) => typeof rule === 'function');
	if (access.length) code.access = Object.fromEntries(access);
	const fields = collection.fields
		.filter((f) => f.validate || f.access)
		.map(
			(f) => [f.name, { ...(f.validate && { validate: f.validate }), ...(f.access && { access: f.access }) }] as const,
		);
	if (fields.length) code.fields = Object.fromEntries(fields);
	return code;
}

/** The fields at any depth that were there and are not now. Renamed top-level fields are still there. */
function removedFields(
	collection: string,
	before: Field[],
	after: Field[],
	renames: Record<string, string>,
	path: Removal['path'],
): Removal[] {
	return before.flatMap((old): Removal[] => {
		const name = Object.keys(renames).find((to) => renames[to] === old.name) ?? old.name;
		const now = after.find((f) => f.name === name);
		const at = [...path, { name: old.name }];
		if (!now) return [{ collection, path: at }];
		if ((old.type === 'group' && now.type === 'group') || (old.type === 'array' && now.type === 'array')) {
			return removedFields(collection, old.fields, now.fields, {}, at);
		}
		if (old.type === 'blocks' && now.type === 'blocks') {
			return old.blocks.flatMap((block) => {
				const into = [...path, { name: old.name, block: block.slug }];
				const kept = now.blocks.find((b) => b.slug === block.slug);
				// a block type that goes takes its rows with it
				return kept ? removedFields(collection, block.fields, kept.fields, {}, into) : [{ collection, path: into }];
			});
		}
		return [];
	});
}

/** Takes the value at `path` out of a document; true when there was one. */
function strip(doc: unknown, path: Removal['path']): boolean {
	if (!isObject(doc)) return false;
	const [{ name, block }, ...rest] = path;
	if (!(name in doc)) return false;
	if (!rest.length && block === undefined) {
		delete doc[name];
		return true;
	}
	const value = doc[name];
	if (!Array.isArray(value)) return strip(value, rest);
	if (block !== undefined && !rest.length) {
		const kept = value.filter((row) => !(isObject(row) && row.blockType === block));
		doc[name] = kept;
		return kept.length !== value.length;
	}
	// every row is visited, so no short-circuiting `some`
	return value
		.map((row) => (block === undefined || (isObject(row) && row.blockType === block) ? strip(row, rest) : false))
		.includes(true);
}

/**
 * Removes the values of removed fields from entries and the trash, drafts and published copies;
 * versions keep them. Returns how many entries had some, per removal. Without `write`, only counts.
 */
function removeValues(db: DatabaseSync, removals: Removal[], localized: Set<string>, write: boolean): number[] {
	return removals.map(({ collection, path }) => {
		let entries = 0;
		// a localized value is a map of locales with a whole value each
		const perLocale =
			path.length > 1 || path[0].block !== undefined ? localized.has(`${collection} ${path[0].name}`) : false;
		const change = (doc: Record<string, unknown>) => {
			if (!perLocale) return strip(doc, path);
			const map = doc[path[0].name];
			if (!isObject(map)) return false;
			const results = Object.keys(map).map((locale) => {
				const one = { [path[0].name]: map[locale] };
				const found = strip(one, path);
				map[locale] = one[path[0].name];
				return found;
			});
			return results.includes(true);
		};
		for (const table of ['entries', 'trash']) {
			const rows = db
				.prepare(`SELECT id, data, published, locale_changes FROM ${table} WHERE collection = ?`)
				.all(collection) as {
				id: string;
				data: string;
				published: string | null;
				locale_changes: string | null;
			}[];
			const update = db.prepare(
				`UPDATE ${table} SET data = ?, published = ?, locale_changes = ?, revision = revision + 1 WHERE id = ?`,
			);
			for (const row of rows) {
				const data = JSON.parse(row.data) as Record<string, unknown>;
				const published = row.published === null ? null : (JSON.parse(row.published) as Record<string, unknown>);
				const inData = change(data);
				const inPublished = published !== null && change(published);
				if (!inData && !inPublished) continue;
				entries++;
				if (!write) continue;
				let changes = row.locale_changes;
				if (changes !== null && path.length === 1 && path[0].block === undefined) {
					const times = JSON.parse(changes) as Record<string, unknown>;
					delete times[path[0].name];
					changes = JSON.stringify(times);
				}
				update.run(JSON.stringify(data), published === null ? null : JSON.stringify(published), changes, row.id);
			}
		}
		return entries;
	});
}

/** How many entries of each collection fit the old config and not the new one. */
function newlyInvalid(db: DatabaseSync, before: Config, after: Config, renames: Renames, removals: Removal[]) {
	const localized = localizedFields(before);
	return after.collections.flatMap((collection) => {
		const old = before.collections.find((c) => c.slug === collection.slug);
		if (!old) return [];
		const rows = db.prepare('SELECT data FROM entries WHERE collection = ?').all(collection.slug) as { data: string }[];
		const moved = renames[collection.slug] ?? {};
		let entries = 0;
		for (const row of rows) {
			const doc = JSON.parse(row.data) as Record<string, unknown>;
			if (!validate(old, doc, { locales: localeInfo(before) }).ok) continue;
			for (const [to, from] of Object.entries(moved)) {
				if (from in doc) {
					doc[to] = doc[from];
					delete doc[from];
				}
			}
			for (const { path, collection: slug } of removals) {
				if (slug !== collection.slug) continue;
				const top = path[0].name;
				if (path.length > 1 && localized.has(`${slug} ${top}`) && isObject(doc[top])) {
					for (const value of Object.values(doc[top])) strip({ [top]: value }, path);
				} else strip(doc, path);
			}
			if (!validate(collection, doc, { locales: localeInfo(after) }).ok) entries++;
		}
		return entries ? [{ collection: collection.slug, entries }] : [];
	});
}

const localizedFields = (config: Config) =>
	new Set(config.collections.flatMap((c) => c.fields.filter((f) => f.localized).map((f) => `${c.slug} ${f.name}`)));

/** Moves and removes values, as the new config needs them. */
function applyChanges(db: DatabaseSync, renaming: Config, removals: Removal[], localized: Set<string>) {
	applyRenames(db, renaming);
	db.exec('BEGIN');
	try {
		removeValues(db, removals, localized, true);
		db.exec('COMMIT');
	} catch (e) {
		db.exec('ROLLBACK');
		throw e;
	}
}

/** Does everything on a copy of the database first, as the restarted server will, so that a change it would refuse is never written. */
function tryOnCopy(db: DatabaseSync, renaming: Config, removals: Removal[], localized: Set<string>) {
	const dir = mkdtempSync(join(tmpdir(), 'brace-schema-'));
	try {
		const file = join(dir, 'trial.db');
		backup(db, file);
		const copy = openDb(file);
		try {
			applyChanges(copy, renaming, removals, localized);
			syncSites(copy, renaming);
			syncLocalizedFields(copy, renaming);
			syncUniqueIndexes(copy, renaming);
			syncOrder(copy, renaming);
		} finally {
			copy.close();
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/**
 * The caller mounts these for admins only. `config` is the config as written, without the system collections the
 * server adds (the feature flags), which are never in the file.
 */
export function createBuilder({ config, db, schemaFile }: { config: Config; db: DatabaseSync; schemaFile: string }) {
	const text = () => (existsSync(schemaFile) ? readFileSync(schemaFile, 'utf8') : '');
	const hash = (value: string) => createHash('sha256').update(value).digest('hex');
	const parse = (value: string): SchemaText => {
		if (!value.trim()) return { collections: [] };
		try {
			const parsed = JSON.parse(value) as SchemaText;
			checkShape(parsed?.collections);
			return parsed;
		} catch (e) {
			throw invalid(`${basename(schemaFile)}: ${(e as Error).message}`);
		}
	};
	/** The file as the running config was made from it. */
	const loaded = hash(text());
	const running = (slug: string) => config.collections.find((c) => c.slug === slug);

	/** Which collections of the file have code in cms.config.ts, and what. */
	const codeNames = (file: SchemaText) =>
		Object.fromEntries(
			file.collections.flatMap(({ slug }) => {
				const collection = running(slug);
				if (!collection) return [];
				const { fields = {}, access = {}, ...rest } = codeOf(collection);
				const names = [...Object.keys(rest), ...Object.keys(access).map((key) => `access.${key}`)];
				return names.length || Object.keys(fields).length
					? [[slug, { collection: names, fields: Object.keys(fields) }]]
					: [];
			}),
		);

	/** Checks a change against the config and the database; throws `Refused` for one that can't be made. */
	function plan(body: unknown) {
		if (!isObject(body)) throw invalid('the body must be an object');
		const before = text();
		if (body.base !== hash(before))
			throw new Refused(409, 'conflict', `${basename(schemaFile)} changed since you opened it; reload and try again`);
		// the running config must be the file's, or the checks below would be about another one
		if (hash(before) !== loaded)
			throw new Refused(409, 'restart_pending', 'the server has not restarted since the last change');
		const old = parse(before);
		const collections = body.collections;
		checkShape(collections);
		const renames = (body.renames ?? {}) as Renames;
		if (
			!isObject(renames) ||
			!Object.values(renames).every((r) => isObject(r) && Object.values(r).every((from) => typeof from === 'string'))
		) {
			throw invalid('renames must name the old field of each renamed one');
		}
		const code = codeNames(old);
		const removals: Removal[] = [];
		const removedCollections: string[] = [];
		for (const previous of old.collections) {
			const { slug } = previous;
			const next = collections.find((c) => c.slug === slug);
			const has = code[slug];
			if (!next) {
				if (has) throw new Refused(409, 'has_code', `"${slug}" has code in cms.config.ts; remove that first`);
				const { n } = db
					.prepare(
						'SELECT (SELECT count(*) FROM entries WHERE collection = ?1) + (SELECT count(*) FROM trash WHERE collection = ?1) AS n',
					)
					.get(slug) as { n: number };
				if (n)
					throw new Refused(409, 'has_entries', `"${slug}" has ${n} entries, counting the trash; delete them first`, {
						entries: n,
					});
				removedCollections.push(slug);
				continue;
			}
			const moved = renames[slug] ?? {};
			for (const [to, from] of Object.entries(moved)) {
				if (!previous.fields.some((f) => f.name === from) || !next.fields.some((f) => f.name === to)) {
					throw invalid(`collection "${slug}": can't rename "${from}" to "${to}"`);
				}
			}
			const gone = removedFields(slug, previous.fields, next.fields, moved, []);
			const coded = has?.fields.find(
				(name) =>
					Object.values(moved).includes(name) || gone.some((r) => r.path.length === 1 && r.path[0].name === name),
			);
			if (coded)
				throw new Refused(
					409,
					'has_code',
					`field "${coded}" of "${slug}" has code in cms.config.ts; remove that first`,
				);
			removals.push(...gone);
		}
		const unknown = Object.keys(renames).find(
			(slug) => !old.collections.some((c) => c.slug === slug) || !collections.some((c) => c.slug === slug),
		);
		if (unknown !== undefined) throw invalid(`renames: there is no collection "${unknown}"`);

		/**
		 * The collections as they will be written. A renamed field keeps `renamedFrom`, so that another
		 * database, such as production, won't start until `brace-cms rename` has moved its values there.
		 */
		const written = collections.map((collection) => ({
			...collection,
			fields: collection.fields.map((field) => {
				const from = renames[collection.slug]?.[field.name];
				if (from !== undefined) return { ...field, renamedFrom: from } as Field;
				const { renamedFrom, ...rest } = field;
				// an older rename whose old name is taken again can't stay
				return renamedFrom !== undefined && collection.fields.some((f) => f.name === renamedFrom)
					? (rest as Field)
					: field;
			}),
		}));
		/** The config the server will have after the change. */
		const next = (): Config => {
			const code = Object.fromEntries(
				old.collections.flatMap(({ slug }) => {
					const collection = running(slug);
					return collection && collections.some((c) => c.slug === slug) ? [[slug, codeOf(collection)]] : [];
				}),
			);
			// collections written in TypeScript stay as they are
			const own = config.collections.filter((c) => !old.collections.some((o) => o.slug === c.slug));
			const clash = collections.find((c) => own.some((o) => o.slug === c.slug));
			if (clash) throw new Error(`collection "${clash.slug}" is already defined in cms.config.ts`);
			// tried as the restarted server will have it, with the system collections it adds itself
			return withSystemCollections(
				defineConfig({ ...config, collections: [...fromSchema({ collections: written }, code), ...own] }),
			);
		};
		let renaming: Config;
		try {
			renaming = next();
		} catch (e) {
			throw invalid((e as Error).message);
		}

		return { old, written, renames, removals, removedCollections, renaming };
	}

	/** What a change that is refused answers; any other error is not the builder's. */
	const mapError = (e: unknown, c: Context): Response | undefined =>
		e instanceof Refused ? c.json({ error: e.code, message: e.message, ...e.details }, e.status) : undefined;

	const getRoot = handles('/', (c) => {
		const value = text();
		const file = parse(value);
		return c.json({
			file: basename(schemaFile),
			collections: file.collections,
			loaded,
			current: hash(value),
			imported: file.collections.map((f) => f.slug).filter((slug) => running(slug)),
			code: codeNames(file),
		});
	});

	const postPreview = handles('/preview', async (c) => {
		const { renames, removals, renaming } = plan(await c.req.json().catch(() => null));
		const localized = localizedFields(config);
		tryRefusal(() => tryOnCopy(db, renaming, removals, localized));
		const counts = removeValues(db, removals, localized, false);
		const count = (slug: string, field: string) =>
			(
				db
					.prepare(`SELECT count(*) AS n FROM entries WHERE collection = ? AND json_type(data, '$.' || ?) IS NOT NULL`)
					.get(slug, field) as { n: number }
			).n;
		return c.json({
			renamed: Object.entries(renames).flatMap(([collection, moved]) =>
				Object.entries(moved).map(([to, from]) => ({ collection, from, to, entries: count(collection, from) })),
			),
			removed: removals.map(({ collection, path }, i) => ({
				collection,
				field: path.map((p) => (p.block === undefined ? p.name : `${p.name}.${p.block}`)).join('.'),
				entries: counts[i],
			})),
			invalid: newlyInvalid(db, config, renaming, renames, removals),
		});
	});

	/** The database's reasons, such as duplicates in a field made unique, are the caller's to fix. */
	function tryRefusal(fn: () => void) {
		try {
			fn();
		} catch (e) {
			throw invalid((e as Error).message);
		}
	}

	const putRoot = handles('/', async (c) => {
		const body = await c.req.json().catch(() => null);
		// no await from here on, so nothing else changes the file or the database in between
		const { old, written, renames, removals, removedCollections, renaming } = plan(body);
		const localized = localizedFields(config);
		tryRefusal(() => tryOnCopy(db, renaming, removals, localized));
		const value = `${JSON.stringify({ ...old, collections: written }, null, '\t')}\n`;
		// the new file is made before the database changes, so that a file that can't be written leaves both as they were
		if (existsSync(schemaFile)) accessSync(schemaFile, constants.W_OK);
		const temporary = `${schemaFile}.tmp`;
		writeFileSync(temporary, value);
		try {
			applyChanges(db, renaming, removals, localized);
		} catch (e) {
			rmSync(temporary, { force: true });
			throw e;
		}
		renameSync(temporary, schemaFile);
		note(c, {
			action: 'schema.update',
			collection: 'schema',
			details: {
				renamed: renames,
				removed: removals.map((r) => `${r.collection}.${r.path.map((p) => p.name).join('.')}`),
				removedCollections,
			},
		});
		return c.json({ current: hash(value) });
	});

	const handlers = { getRoot, postPreview, putRoot };

	return { handlers, mapError };
}

export const BUILDER = createToken<ReturnType<typeof createBuilder>>('builder');

@Controller('api/builder')
@UseGuards(allow('admins'))
export class BuilderController {
	private handlers = inject(BUILDER).handlers;

	@Get()
	getRoot(_: unknown, c: Context) {
		return this.handlers.getRoot(c);
	}

	@Post('preview')
	postPreview(_: unknown, c: Context) {
		return this.handlers.postPreview(c);
	}

	@Put()
	putRoot(_: unknown, c: Context) {
		return this.handlers.putRoot(c);
	}
}
