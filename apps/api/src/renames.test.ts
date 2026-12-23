import { describe, expect, it } from 'vitest';
import { defineConfig, type Field } from '@brace-cms/schema';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { applyRenames, pendingRenames } from './renames.ts';
import { importData } from './transfer.ts';

const withFields = (...fields: Field[]) =>
	defineConfig({ localization: { locales: ['en', 'bg'] }, collections: [{ slug: 'pages', fields }] });
const before = withFields({ name: 'title', type: 'text', localized: true }, { name: 'note', type: 'text' });
const after = withFields(
	{ name: 'heading', type: 'text', localized: true, renamedFrom: 'title' },
	{ name: 'note', type: 'text' },
);

const seeded = async () => {
	const db = openDb(':memory:');
	await createApp({ config: before, db });
	const result = importData(db, before, {
		entries: [
			{ collection: 'pages', id: 'p', data: { title: { en: 'Home', bg: 'Начало' }, note: 'n' }, published: true },
		],
	});
	expect(result.problems).toEqual([]);
	return db;
};
const stored = (db: ReturnType<typeof openDb>) => {
	const row = db.prepare('SELECT data, published FROM entries').get() as { data: string; published: string };
	const versions = (db.prepare('SELECT data FROM versions').all() as { data: string }[]).map((v) => JSON.parse(v.data));
	return [JSON.parse(row.data), JSON.parse(row.published), ...versions];
};

describe('field renames', () => {
	it('keeps the server from starting until the values are moved', async () => {
		const db = await seeded();
		await expect(() => createApp({ config: after, db })).rejects.toThrow(/brace-cms rename/);
		expect(pendingRenames(db, after)).toEqual([
			{ collection: 'pages', from: 'title', to: 'heading', entries: 1, versions: 2 },
		]);
	});

	it('moves drafts, published copies and versions, localized values included', async () => {
		const db = await seeded();
		applyRenames(db, after);
		for (const doc of stored(db)) expect(doc).toEqual({ heading: { en: 'Home', bg: 'Начало' }, note: 'n' });
		await expect(createApp({ config: after, db })).resolves.toBeDefined();
		for (const doc of stored(db)) expect(doc.heading).toEqual({ en: 'Home', bg: 'Начало' });
		expect(pendingRenames(db, after)).toEqual([]);
	});

	it('raises the revision of the entries it writes, and leaves the others', async () => {
		const db = await seeded();
		importData(db, before, { entries: [{ collection: 'pages', id: 'q', data: { note: 'only' } }] });
		const revisions = () => db.prepare('SELECT id, revision FROM entries ORDER BY id').all();
		const was = revisions();
		applyRenames(db, after);
		expect(revisions()).toEqual([
			{ id: 'p', revision: (was[0] as { revision: number }).revision + 1 },
			{ id: 'q', revision: (was[1] as { revision: number }).revision },
		]);
	});

	it('moves nothing when an entry has both names', async () => {
		const db = await seeded();
		db.exec(`UPDATE entries SET data = json_set(data, '$.heading', 'x')`);
		expect(() => applyRenames(db, after)).toThrow(/both/);
		expect(stored(db)[1]).toHaveProperty('title');
	});

	it('is checked in the config', () => {
		const clash = () => withFields({ name: 'a', type: 'text' }, { name: 'b', type: 'text', renamedFrom: 'a' });
		expect(clash).toThrow(/renamedFrom/);
		expect(() => withFields({ name: 'b', type: 'text', renamedFrom: "a'b" })).toThrow(/renamedFrom/);
	});
});
